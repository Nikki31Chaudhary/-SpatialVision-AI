"""SpatialVision AI backend: photo + click -> real-world area of that surface.
Run: uvicorn main:app --reload --port 8000
"""
from contextlib import closing
import gc
import base64, hashlib, json, os, secrets, sqlite3
import cv2, numpy as np
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from pydantic import BaseModel
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(title="SpatialVision AI")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

A4_W, A4_H = 210.0, 297.0  # mm
_sam = None


def load(data):
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(400, "Invalid image file.")
    s = 1280 / max(img.shape[:2])
    return cv2.resize(img, None, fx=s, fy=s) if s < 1 else img


def order(p):  # TL, TR, BR, BL
    s, d = p.sum(1), np.diff(p, axis=1).ravel()
    return np.float32([p[s.argmin()], p[d.argmin()], p[s.argmax()], p[d.argmax()]])


def find_a4(img):
    """Find the A4 sheet: white-paper mask + Canny edges -> 4-corner contour with A4-like ratio."""
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    gray = cv2.GaussianBlur(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (5, 5), 0)
    masks = [cv2.inRange(hsv, (0, 0, 150), (180, 70, 255)), cv2.Canny(gray, 50, 150)]
    total, best = img.shape[0] * img.shape[1], None
    for m in masks:
        m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
        for c in cv2.findContours(m, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)[0]:
            if not 0.003 * total < cv2.contourArea(c) < 0.4 * total:
                continue
            ap = cv2.approxPolyDP(c, 0.03 * cv2.arcLength(c, True), True)
            if len(ap) != 4 or not cv2.isContourConvex(ap):
                continue
            q = order(ap.reshape(4, 2).astype(np.float32))
            w = (np.linalg.norm(q[1] - q[0]) + np.linalg.norm(q[2] - q[3])) / 2
            h = (np.linalg.norm(q[3] - q[0]) + np.linalg.norm(q[2] - q[1])) / 2
            ar = max(w, h) / max(min(w, h), 1)
            if 1.15 < ar < 1.75 and (best is None or abs(ar - 1.414) < best[0]):
                best = (abs(ar - 1.414), q)
    if best is None:
        return None
    q = best[1].reshape(-1, 1, 2)
    cv2.cornerSubPix(gray, q, (7, 7), (-1, -1), (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 40, 0.01))
    return q.reshape(4, 2)


def segment(img, x, y, quad, tol):
    """Select the clicked surface. Optional MobileSAM (USE_SAM=1), else colour region-growing."""
    global _sam
    if os.getenv("USE_SAM") == "1":
        try:
            from ultralytics import SAM
            _sam = _sam or SAM("mobile_sam.pt")
            m = _sam(img, points=[[x, y]], labels=[1])[0].masks.data[0].cpu().numpy()
            return cv2.resize((m * 255).astype(np.uint8), (img.shape[1], img.shape[0]), interpolation=cv2.INTER_NEAREST)
        except Exception as e:
            print("SAM failed, using fallback:", e)
    h, w = img.shape[:2]
    lab = cv2.GaussianBlur(cv2.cvtColor(img, cv2.COLOR_BGR2LAB), (9, 9), 0)
    gray = cv2.GaussianBlur(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (9, 9), 0)
    edges = cv2.dilate(cv2.Canny(gray, 40, 120), np.ones((3, 3), np.uint8))  # barrier: selection cannot cross edges
    edges[max(y - 5, 0):y + 6, max(x - 5, 0):x + 6] = 0  # keep the click point free
    t = tol
    for _ in range(6):
        m = np.zeros((h + 2, w + 2), np.uint8)
        m[1:-1, 1:-1] = (edges > 0).astype(np.uint8)
        cv2.floodFill(lab.copy(), m, (x, y), 0, (2 * t, t, t), (2 * t, t, t), 4 | cv2.FLOODFILL_MASK_ONLY | cv2.FLOODFILL_FIXED_RANGE | (255 << 8))
        mask = (m[1:-1, 1:-1] == 255).astype(np.uint8) * 255
        if mask.sum() / 255 < 0.6 * h * w:  # leaked into the whole image -> tighten and retry
            break
        t = max(1, int(t * 0.6))
    if quad is not None:
        cv2.fillPoly(mask, [quad.astype(np.int32)], 255)  # paper sheet is part of the surface
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    _, cc = cv2.connectedComponents(mask)
    return ((cc == cc[y, x]) & (cc > 0)).astype(np.uint8) * 255


def get_ref(img, ref_pts="", ref_w=0.0, ref_h=0.0):
    """Reference rectangle (mm): corners clicked by the user + real size in metres, else an auto-detected A4 sheet."""
    h, w = img.shape[:2]
    if ref_pts:
        if ref_w <= 0 or ref_h <= 0:
            raise HTTPException(422, "Enter the size of the reference object.")
        q, rw, rh = order(np.float32(json.loads(ref_pts)) * np.float32([w, h])), ref_w * 1000, ref_h * 1000
    else:
        q, rw, rh = find_a4(img), A4_W, A4_H
    if q is not None and (np.linalg.norm(q[1] - q[0]) > np.linalg.norm(q[3] - q[0])) != (rw > rh):
        rw, rh = rh, rw  # the object lies sideways in the photo
    return q, rw, rh


def ref_note(quad, w, h):
    return "The reference object is small in the photo, so accuracy may be lower. Move closer or use a bigger reference." if cv2.contourArea(quad.astype(np.float32)) < 0.004 * w * h else ""


@app.post("/api/measure")
async def measure(image: UploadFile = File(...), x: float = Form(...), y: float = Form(...), tol: int = Form(10), ref_pts: str = Form(""), ref_w: float = Form(0), ref_h: float = Form(0)):
    img = load(await image.read())
    h, w = img.shape[:2]
    quad, rw_mm, rh_mm = get_ref(img, ref_pts, ref_w, ref_h)
    if quad is None:
        raise HTTPException(422, "Reference not found. Place a full A4 sheet flat on the surface (all 4 corners visible), or click the corners of any reference object of known size.")
    px, py = min(int(x * w), w - 1), min(int(y * h), h - 1)
    mask = segment(img, px, py, quad, tol)
    cs, hi = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    if not cs:
        raise HTTPException(422, "Could not select a surface here. Click inside the surface.")
    outer = [k for k in range(len(cs)) if hi[0][k][3] == -1]
    i = max(outer, key=lambda k: cv2.contourArea(cs[k]))
    c = cs[i]

    # homography: image plane -> real plane in mm (A4 = known size)
    H = cv2.getPerspectiveTransform(quad.astype(np.float32), np.float32([[0, 0], [rw_mm, 0], [rw_mm, rh_mm], [0, rh_mm]]))
    mm = lambda k: cv2.perspectiveTransform(k.reshape(-1, 1, 2).astype(np.float32), H)
    pts = mm(c)
    gross = cv2.contourArea(pts) / 1e6
    holes_c = [k for j, k in enumerate(cs) if hi[0][j][3] == i and cv2.contourArea(k) > 0.001 * h * w]
    holes = sum(cv2.contourArea(mm(k)) for k in holes_c) / 1e6  # windows, doors, objects inside the surface
    area_m2 = max(gross - holes, 0)
    (_, _), (rw, rh), _ = cv2.minAreaRect(pts)

    ov = img.copy()
    ov[mask > 0] = (0.55 * ov[mask > 0] + 0.45 * np.array([154, 46, 255])).astype(np.uint8)
    cv2.drawContours(ov, [c], -1, (154, 46, 255), 3)
    cv2.drawContours(ov, holes_c, -1, (246, 130, 59), 2)
    cv2.polylines(ov, [quad.astype(np.int32)], True, (246, 130, 59), 3)
    cv2.circle(ov, (px, py), 8, (0, 0, 255), -1)
    b64 = base64.b64encode(cv2.imencode(".jpg", ov, [cv2.IMWRITE_JPEG_QUALITY, 85])[1]).decode()
    return {
        "area_m2": round(area_m2, 3),
        "gross_m2": round(gross, 3),
        "openings_m2": round(holes, 3),
        "area_sqft": round(area_m2 * 10.7639, 2),
        "perimeter_m": round(cv2.arcLength(pts, True) / 1000, 2),
        "width_m": round(max(rw, rh) / 1000, 2),
        "height_m": round(min(rw, rh) / 1000, 2),
        "note": ref_note(quad, w, h),
        "overlay": "data:image/jpeg;base64," + b64,
    }


@app.post("/api/measure_polygon")
async def measure_polygon(image: UploadFile = File(...), points: str = Form(...), ref_pts: str = Form(""), ref_w: float = Form(0), ref_h: float = Form(0)):
    """Manual outline: user clicks the surface corners; area comes straight from the A4 scale."""
    img = load(await image.read())
    h, w = img.shape[:2]
    quad, rw_mm, rh_mm = get_ref(img, ref_pts, ref_w, ref_h)
    if quad is None:
        raise HTTPException(422, "Reference not found. Place a full A4 sheet flat on the surface (all 4 corners visible), or click the corners of any reference object of known size.")
    p = np.float32(json.loads(points)) * np.float32([w, h])
    if len(p) < 3:
        raise HTTPException(422, "Click at least 3 corner points.")
    H = cv2.getPerspectiveTransform(quad.astype(np.float32), np.float32([[0, 0], [rw_mm, 0], [rw_mm, rh_mm], [0, rh_mm]]))
    pts = cv2.perspectiveTransform(p.reshape(-1, 1, 2), H)
    area_m2 = cv2.contourArea(pts) / 1e6
    (_, _), (rw, rh), _ = cv2.minAreaRect(pts)
    poly = p.astype(np.int32)
    layer = img.copy()
    cv2.fillPoly(layer, [poly], (154, 46, 255))
    ov = cv2.addWeighted(layer, 0.45, img, 0.55, 0)
    cv2.polylines(ov, [poly], True, (154, 46, 255), 3)
    cv2.polylines(ov, [quad.astype(np.int32)], True, (246, 130, 59), 3)
    b64 = base64.b64encode(cv2.imencode(".jpg", ov, [cv2.IMWRITE_JPEG_QUALITY, 85])[1]).decode()
    return {
        "area_m2": round(area_m2, 3), "gross_m2": round(area_m2, 3), "openings_m2": 0,
        "area_sqft": round(area_m2 * 10.7639, 2),
        "perimeter_m": round(cv2.arcLength(pts, True) / 1000, 2),
        "width_m": round(max(rw, rh) / 1000, 2), "height_m": round(min(rw, rh) / 1000, 2),
        "note": ref_note(quad, w, h),
        "overlay": "data:image/jpeg;base64," + b64,
    }


# ================= AI depth mode (no reference object) =================
_depth = None


def depth_map(img):
    """Metric monocular depth (metres) with Depth Anything V2 (indoor) optimized for 512 MB RAM."""
    global _depth, _seg
    import torch
    from PIL import Image
    from transformers import AutoImageProcessor, AutoModelForDepthEstimation

    if _seg is not None:
        _seg = None
        gc.collect()

    if _depth is None:
        model_id = os.getenv("DEPTH_MODEL", "depth-anything/Depth-Anything-V2-Metric-Indoor-Small-hf")
        proc = AutoImageProcessor.from_pretrained(model_id)
        mod = AutoModelForDepthEstimation.from_pretrained(model_id, low_cpu_mem_usage=True).eval()
        _depth = (proc, mod)
        gc.collect()

    proc, mod = _depth
    s = min(1.0, 512 / max(img.shape[:2]))
    small = cv2.resize(img, None, fx=s, fy=s) if s < 1 else img
    inputs = proc(images=Image.fromarray(cv2.cvtColor(small, cv2.COLOR_BGR2RGB)), return_tensors="pt")
    with torch.no_grad():
        out = mod(**inputs).predicted_depth
    d = out.squeeze().cpu().numpy()
    del inputs, out
    gc.collect()
    return cv2.resize(d.astype(np.float32), (img.shape[1], img.shape[0]))


def area_from_depth(depth, mask, fov=65.0, f=None):
    """Back-project masked pixels to 3D, fit a plane, sum true pixel footprints: area_i = Z^2 / (f^2 * |n.d|)."""
    h, w = mask.shape
    f = f or (w / 2) / np.tan(np.radians(fov) / 2)
    ys, xs = np.nonzero(mask)
    if len(xs) < 500:
        raise HTTPException(422, "Selected region is too small.")
    step = max(1, len(xs) // 20000)
    ys, xs = ys[::step], xs[::step]
    d = np.stack([(xs - w / 2) / f, (ys - h / 2) / f, np.ones(len(xs))], 1)  # rays with z = 1
    P = d * depth[ys, xs][:, None]
    c = P.mean(0)
    vt = np.linalg.svd(P - c, full_matrices=False)[2]
    n = vt[2]
    nd = np.maximum(np.abs(d @ n), 0.05)
    Z = np.abs(n @ c) / nd  # depth where each ray meets the fitted plane
    area = float(np.sum(Z ** 2 / (f ** 2 * nd)) * step)
    xy = ((d * Z[:, None]) - c) @ vt[:2].T
    (_, _), (rw, rh), _ = cv2.minAreaRect(xy.astype(np.float32))
    hull = cv2.convexHull(xy.astype(np.float32))
    return {"area_m2": round(area, 3), "gross_m2": round(area, 3), "openings_m2": 0, "area_sqft": round(area * 10.7639, 2),
            "perimeter_m": round(float(cv2.arcLength(hull, True)), 2), "width_m": round(max(rw, rh), 2), "height_m": round(min(rw, rh), 2)}


def _dims(depth, mask, f):
    """Width / height / perimeter of a masked 3D region, measured in its own best-fit plane."""
    P = _cloud(depth, mask, f)
    c = P.mean(0)
    vt = np.linalg.svd(P - c, full_matrices=False)[2]
    xy = ((P - c) @ vt[:2].T).astype(np.float32)
    (_, _), (rw, rh), _ = cv2.minAreaRect(xy)
    return {"perimeter_m": round(float(cv2.arcLength(cv2.convexHull(xy), True)), 2), "width_m": round(max(rw, rh), 2), "height_m": round(min(rw, rh), 2)}


def uneven_from_depth(depth, mask, f, size=256):
    """Uneven / curved surface: true 3D surface area = sum of the triangles of the depth mesh (no flat-plane assumption)."""
    h, w = mask.shape
    s = min(1.0, size / max(h, w))
    mask = mask.astype(np.uint8)
    if s < 1:
        depth = cv2.resize(depth, (int(w * s), int(h * s)), interpolation=cv2.INTER_AREA)
        mask = cv2.resize(mask, (depth.shape[1], depth.shape[0]), interpolation=cv2.INTER_NEAREST)
        f = f * s
    if mask.sum() < 100:
        raise HTTPException(422, "Selected region is too small.")
    depth, mask = cv2.GaussianBlur(depth, (5, 5), 0), mask > 0
    V, U = np.mgrid[0:depth.shape[0], 0:depth.shape[1]]
    P = np.stack([(U - depth.shape[1] / 2) / f * depth, (V - depth.shape[0] / 2) / f * depth, depth], -1)
    a, b, c, d = P[:-1, :-1], P[:-1, 1:], P[1:, :-1], P[1:, 1:]
    tri = 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=-1) + 0.5 * np.linalg.norm(np.cross(b - d, c - d), axis=-1)
    area = float(tri[mask[:-1, :-1] & mask[:-1, 1:] & mask[1:, :-1] & mask[1:, 1:]].sum())
    return {"area_m2": round(area, 3), "gross_m2": round(area, 3), "openings_m2": 0, "area_sqft": round(area * 10.7639, 2), **_dims(cv2.resize(depth, (w, h)) if s < 1 else depth, cv2.resize(mask.astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST) > 0 if s < 1 else mask, f / s if s < 1 else f)}


def disc_from_depth(depth, mask, f):
    """Round, flat-ish object facing the camera (plate, coin, dial): diameter = 2 * pixel radius * depth / focal length."""
    n = int(mask.sum())
    if n < 300:
        raise HTTPException(422, "Selected region is too small.")
    r = float(np.sqrt(n / np.pi) * np.median(depth[mask]) / f)
    area = np.pi * r * r
    return {"area_m2": round(area, 4), "gross_m2": round(area, 4), "openings_m2": 0, "area_sqft": round(area * 10.7639, 3),
            "perimeter_m": round(2 * np.pi * r, 3), "width_m": round(2 * r, 3), "height_m": round(2 * r, 3), "diameter_m": round(2 * r, 3), "kind": "disc"}


def sphere_from_depth(depth, mask, f):
    """Ball / sphere: radius from the silhouette's angular size and the depth of the visible cap.
    r = z*sin(a) / (1 - 0.71*sin(a)), a = angular radius of the silhouette, z = median depth of the cap."""
    n = int(mask.sum())
    if n < 300:
        raise HTTPException(422, "Selected region is too small.")
    sin_a = np.sin(np.arctan(np.sqrt(n / np.pi) / f))
    r = float(np.median(depth[mask])) * sin_a / (1 - 0.71 * sin_a)
    area = 4 * np.pi * r * r
    return {"area_m2": round(area, 4), "gross_m2": round(area, 4), "openings_m2": 0, "area_sqft": round(area * 10.7639, 3),
            "perimeter_m": round(2 * np.pi * r, 3), "width_m": round(2 * r, 3), "height_m": round(2 * r, 3), "diameter_m": round(2 * r, 3), "kind": "sphere"}


USE_A4_IN_DEPTH = os.getenv("USE_A4_IN_DEPTH", "0") == "1"  # depth mode is reference-free by default
DOOR_H = float(os.getenv("DOOR_H", 2.10))  # standard interior door height (m)
CAM_H = float(os.getenv("CAM_H", 1.45))    # typical hand-held camera height (m)
_seg = None


def segment_scene(img):
    """SegFormer-B0 semantic map: finds floor, door, wall ... Frees depth model first to stay under 512 MB RAM."""
    global _seg, _depth
    import torch
    from PIL import Image
    from transformers import SegformerForSemanticSegmentation, SegformerImageProcessor

    if _depth is not None:
        _depth = None
        gc.collect()

    if _seg is None:
        name = os.getenv("SEG_MODEL", "nvidia/segformer-b0-finetuned-ade-512-512")
        proc = SegformerImageProcessor.from_pretrained(name)
        mod = SegformerForSemanticSegmentation.from_pretrained(name, low_cpu_mem_usage=True).eval()
        _seg = (proc, mod)
        gc.collect()

    proc, model = _seg
    s = min(1.0, 512 / max(img.shape[:2]))
    small = cv2.resize(img, None, fx=s, fy=s) if s < 1 else img
    with torch.no_grad():
        logits = model(**proc(images=Image.fromarray(cv2.cvtColor(small, cv2.COLOR_BGR2RGB)), return_tensors="pt")).logits
        logits = torch.nn.functional.interpolate(logits, size=img.shape[:2], mode="bilinear", align_corners=False)
    res = logits.argmax(1)[0].numpy(), {int(k): v for k, v in model.config.id2label.items()}
    del logits
    gc.collect()
    return res


def _cloud(depth, mask, f):
    h, w = mask.shape
    ys, xs = np.nonzero(mask)
    step = max(1, len(xs) // 20000)
    ys, xs = ys[::step], xs[::step]
    d = np.stack([(xs - w / 2) / f, (ys - h / 2) / f, np.ones(len(xs))], 1)
    return d * depth[ys, xs][:, None]


def scale_from_priors(depth, seg, labels, f):
    """Metric scale without any reference object: 1) standard door height, 2) camera height above the floor."""
    ids = lambda ok: [i for i, n in labels.items() if ok(n.lower().strip())]
    door = np.isin(seg, ids(lambda n: n.startswith("door")))
    if door.sum() > 2000 and not door[0].any() and not door[-1].any():  # skip doors cut off by the frame
        P = _cloud(depth, door, f)
        c = P.mean(0)
        vt = np.linalg.svd(P - c, full_matrices=False)[2]
        (_, _), (rw, rh), _ = cv2.minAreaRect(((P - c) @ vt[:2].T).astype(np.float32))
        if max(rw, rh) > 0.1:
            return DOOR_H / max(rw, rh), "standard door height (%.2f m)" % DOOR_H
    floor = np.isin(seg, ids(lambda n: n == "floor"))
    if floor.sum() > 3000:
        P = _cloud(depth, floor, f)
        c = P.mean(0)
        hcam = abs(np.linalg.svd(P - c, full_matrices=False)[2][2] @ c)
        if hcam > 0.1 and 0.5 < CAM_H / hcam < 2.0:
            return CAM_H / hcam, "camera height above the floor (%.2f m)" % CAM_H
    return None, None


def focus_dist(raw):
    """Autofocus distance (m) stored in the photo's EXIF by many cameras, else 0."""
    try:
        import io
        from PIL import Image
        v = (Image.open(io.BytesIO(raw)).getexif().get_ifd(0x8769) or {}).get(37382)
        return float(v) if v else 0.0
    except Exception:
        return 0.0


def focal_px(raw, w, h):
    """Focal length in pixels from EXIF (35 mm equivalent) or a typical phone main camera (26 mm); diagonal based, so portrait/landscape are the same."""
    f35 = float(os.getenv("F35", 26))
    try:
        import io
        from PIL import Image
        v = (Image.open(io.BytesIO(raw)).getexif().get_ifd(0x8769) or {}).get(41989)
        if v:
            f35 = float(v)
    except Exception:
        pass
    return f35 / 43.27 * (w * w + h * h) ** 0.5


@app.post("/api/measure_depth")
async def measure_depth(image: UploadFile = File(...), x: float = Form(0.5), y: float = Form(0.5), tol: int = Form(10), points: str = Form(""), calib: str = Form(""), shape: str = Form("flat"), dist: float = Form(0)):
    raw = await image.read()
    img = load(raw)
    h, w = img.shape[:2]
    if points:
        mask = np.zeros((h, w), np.uint8)
        cv2.fillPoly(mask, [(np.float32(json.loads(points)) * np.float32([w, h])).astype(np.int32)], 255)
    else:
        mask = segment(img, min(int(x * w), w - 1), min(int(y * h), h - 1), None, tol)
    try:
        depth = depth_map(img)
    except ImportError:
        raise HTTPException(501, "AI depth needs a one-time setup: in the backend folder run  pip install -r requirements.txt  and restart the backend. Meanwhile, use the A4 reference mode.")
    except Exception as e:
        raise HTTPException(500, f"Depth model failed: {e}")
    fov = float(os.getenv("FOV", 65))
    f = focal_px(raw, w, h)
    if shape == "sphere":
        res = sphere_from_depth(depth, mask > 0, f)
    elif shape == "disc":
        res = disc_from_depth(depth, mask > 0, f)
    elif shape == "uneven":
        res = uneven_from_depth(depth, mask > 0, f)
    else:
        res = area_from_depth(depth, mask > 0, fov, f)
    m8 = (mask > 0).astype(np.uint8)  # gross = same surface with holes (doors, windows) filled in
    filled = np.zeros_like(m8)
    cv2.drawContours(filled, cv2.findContours(m8, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0], -1, 1, -1)
    if shape == "flat" and filled.sum() > m8.sum():
        res["gross_m2"] = area_from_depth(depth, filled > 0, fov, f)["area_m2"]
        res["openings_m2"] = round(res["gross_m2"] - res["area_m2"], 3)
    scale, calibrated, source = 1.0, False, ""
    if calib:  # user-defined known length: two image points + real distance in metres
        c = json.loads(calib)
        P3 = []
        for u, v in c["p"]:
            px_, py_ = int(u * w), int(v * h)
            Z = float(np.median(depth[max(py_ - 3, 0):py_ + 4, max(px_ - 3, 0):px_ + 4]))
            P3.append(np.array([(px_ - w / 2) / f * Z, (py_ - h / 2) / f * Z, Z]))
        dist = float(np.linalg.norm(P3[0] - P3[1]))
        if dist > 1e-3 and c["length"] > 0:
            scale, calibrated, source = c["length"] / dist, True, "your known length"
    d0 = dist if dist > 0 else focus_dist(raw)  # typed camera distance, else EXIF autofocus distance
    if not calibrated and 0.05 < d0 < 8:
        zm = float(np.median(depth[mask > 0]))
        if zm > 1e-3:
            scale, calibrated, source = d0 / zm, True, "the camera distance you entered" if dist > 0 else "the camera's focus distance (EXIF)"
    quad = find_a4(img)  # if an A4 sheet is visible, use it to correct the depth scale
    if USE_A4_IN_DEPTH and quad is not None and not calibrated:
        am = np.zeros((h, w), np.uint8)
        cv2.fillPoly(am, [quad.astype(np.int32)], 255)
        try:
            est = area_from_depth(depth, am > 0, fov, f)["area_m2"]
            if est > 0:
                sc = (A4_W * A4_H / 1e6 / est) ** 0.5
                if 0.25 < sc < 4:
                    scale, calibrated, source = sc, True, "the A4 sheet"
        except HTTPException:
            pass
    if not calibrated and shape == "flat":  # scene cues (door, floor) are only meaningful for room-scale flat surfaces
        try:
            sc, src = scale_from_priors(depth, *segment_scene(img), f)
            if sc and 0.25 < sc < 4:
                scale, calibrated, source = sc, True, src
        except Exception as e:
            print("Auto-scale unavailable:", e)
    if calibrated:
        for k in ("area_m2", "gross_m2", "openings_m2", "area_sqft"):
            res[k] = round(res[k] * scale ** 2, 3)
        for k in ("perimeter_m", "width_m", "height_m", "diameter_m"):
            if k in res:
                res[k] = round(res[k] * scale, 3)
    ov = img.copy()
    ov[mask > 0] = (0.55 * ov[mask > 0] + 0.45 * np.array([154, 46, 255])).astype(np.uint8)
    b64 = base64.b64encode(cv2.imencode(".jpg", ov, [cv2.IMWRITE_JPEG_QUALITY, 85])[1]).decode()
    return {**res, "approx": True, "calibrated": calibrated, "scale_source": source, "overlay": "data:image/jpeg;base64," + b64}


# ================= accounts + saved projects (SQLite) =================
DB = os.getenv("DB_PATH", "spatialvision.db")


def db():
    c = sqlite3.connect(DB, timeout=10)
    c.row_factory = sqlite3.Row
    c.executescript("""CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE, salt TEXT, hash TEXT);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER);
    CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, user_id INTEGER, name TEXT, data TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP);""")
    return c


class Cred(BaseModel):
    email: str
    password: str


class Proj(BaseModel):
    name: str
    rows: list


def _hash(pw, salt):
    return hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), 100_000).hex()


def _session(d, uid, email):
    t = secrets.token_hex(24)
    d.execute("INSERT INTO sessions VALUES(?,?)", (t, uid))
    d.commit()
    return {"token": t, "email": email.lower()}


@app.post("/api/register")
def register(c: Cred):
    if "@" not in c.email or len(c.password) < 6:
        raise HTTPException(400, "Enter a valid email and a password of at least 6 characters.")
    salt = secrets.token_hex(8)
    with closing(db()) as d:
        try:
            cur = d.execute("INSERT INTO users(email,salt,hash) VALUES(?,?,?)", (c.email.lower(), salt, _hash(c.password, salt)))
        except sqlite3.IntegrityError:
            raise HTTPException(409, "This email is already registered.")
        return _session(d, cur.lastrowid, c.email)


@app.post("/api/login")
def login(c: Cred):
    with closing(db()) as d:
        u = d.execute("SELECT * FROM users WHERE email=?", (c.email.lower(),)).fetchone()
        if not u or u["hash"] != _hash(c.password, u["salt"]):
            raise HTTPException(401, "Incorrect email or password.")
        return _session(d, u["id"], c.email)


def current_user(authorization: str = Header(None)):
    with closing(db()) as d:
        r = d.execute("SELECT user_id FROM sessions WHERE token=?", ((authorization or "").replace("Bearer ", ""),)).fetchone()
    if not r:
        raise HTTPException(401, "Please sign in.")
    return r[0]


@app.post("/api/projects")
def save_project(p: Proj, user: int = Depends(current_user)):
    with closing(db()) as d:
        d.execute("INSERT INTO projects(user_id,name,data) VALUES(?,?,?)", (user, p.name, json.dumps(p.rows)))
        d.commit()
    return {"ok": True}


@app.get("/api/projects")
def list_projects(user: int = Depends(current_user)):
    with closing(db()) as d:
        rows = d.execute("SELECT * FROM projects WHERE user_id=? ORDER BY id DESC", (user,)).fetchall()
    return [{"id": r["id"], "name": r["name"], "created": r["created"], "rows": json.loads(r["data"])} for r in rows]


# ================= startup + built-in self test =================
@app.on_event("startup")
def startup():
    print("SpatialVision AI server ready (lazy-loading enabled).")


_bench = None


def run_selftest(n=20):
    """Synthetic perspective scenes with a known true area, measured with the A4 geometry pipeline."""
    rs = np.random.RandomState(7)
    base = np.float32([[80, 120], [720, 60], [780, 560], [20, 540]])
    src = np.float32([[0, 0], [1200, 0], [1200, 900], [0, 900]])
    errs = []
    for _ in range(n):
        P = np.full((900, 1200, 3), (90, 110, 130), np.uint8)
        ax, ay = rs.randint(50, 200, 2)
        cv2.rectangle(P, (int(ax), int(ay)), (int(ax) + 210, int(ay) + 297), (245, 245, 245), -1)
        M = cv2.getPerspectiveTransform(src, base + rs.uniform(-25, 25, (4, 2)).astype(np.float32))
        img = cv2.warpPerspective(P, M, (800, 600), borderValue=(20, 20, 20))
        pw, ph, px, py = (int(v) for v in (rs.randint(300, 500), rs.randint(200, 400), rs.randint(450, 650), rs.randint(300, 450)))
        quad = find_a4(img)
        if quad is None:
            continue
        H = cv2.getPerspectiveTransform(quad.astype(np.float32), np.float32([[0, 0], [A4_W, 0], [A4_W, A4_H], [0, A4_H]]))
        poly = np.float32([[px, py], [px + pw, py], [px + pw, py + ph], [px, py + ph]]).reshape(-1, 1, 2)
        est = cv2.contourArea(cv2.perspectiveTransform(cv2.perspectiveTransform(poly, M), H)) / 1e6
        errs.append(abs(est - pw * ph / 1e6) / (pw * ph / 1e6) * 100)
    return {"mean_error_pct": round(float(np.mean(errs)), 1) if errs else None, "n": n, "found": len(errs)}


@app.get("/api/selftest")
def selftest():
    global _bench
    _bench = _bench or run_selftest()
    return _bench
