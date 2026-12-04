import { useEffect, useRef, useState } from "react";
import { Room, Photo, WallClick, Result } from "./Art.jsx";

const API_BASE = (import.meta.env.VITE_API_URL || "https://spatialvision-backend.onrender.com").replace(/\/$/, "");
const SQFT = 10.7639;
const REFS = {
  a4: { name: "A4 sheet (21 × 29.7 cm)", w: 0.21, h: 0.297 },
  card: { name: "Credit / ATM card (8.56 × 5.40 cm)", w: 0.0856, h: 0.05398 },
  custom: { name: "Custom size" },
};
const TYPES = ["Wall", "Floor", "Ceiling", "Sphere", "Other"];
const steps = [
  ["Capture a photo", "Take a photo of the wall, floor or surface with your phone or camera, or upload an existing one.", <Photo />],
  ["Select the surface", "Click the surface, or outline its corners for full control.", <WallClick />],
  ["AI computes the area", "A depth model reconstructs the 3D geometry, fits the surface plane and returns true area, dimensions and perimeter.", <Result />],
];
const uses = [
  ["Painting and decorating", "Calculate wall and ceiling area and estimate paint quantity before you buy."],
  ["Flooring and tiling", "Measure floors accurately and include a wastage allowance for tiles or planks."],
  ["Interior design", "Size tables, shelves, panels and other flat surfaces without a tape measure."],
  ["Property and facilities", "Document room sizes quickly for listings, inspections and maintenance."],
];
const faq = [
  ["Do I need an A4 sheet?", "No. The AI depth model estimates scale on its own. If an A4 sheet is visible in the photo, on the same surface, the system detects it and calibrates the depth result for higher accuracy."],
  ["How does the AI estimate size?", "A depth model (Depth Anything V2) predicts the distance of every pixel. We convert pixels to 3D points, fit the surface plane and add up the true area covered by each pixel."],
  ["How accurate is it?", "It depends on the mode and the photo. Enter a tape-measured area in the project table and the Measurement accuracy card calculates the real mean error of your own measurements."],
  ["What are the limits?", "The surface should be flat and clearly visible. Depth mode assumes a typical phone camera field of view; curved surfaces, strong shadows and very steep angles reduce accuracy."],
  ["How are windows and doors handled?", "In auto-select mode, openings inside the selected surface are detected and deducted, giving net area for painting or cladding."],
];

export default function App() {
  const [file, setFile] = useState(null);
  const [src, setSrc] = useState(null);
  const [overlay, setOverlay] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [tol, setTol] = useState(10);
  const [unit, setUnit] = useState("m2");
  const [net, setNet] = useState(true);
  const [rows, setRows] = useState([]);
  const [cam, setCam] = useState(false);
  const [mode, setMode] = useState("auto");
  const [ref, setRef] = useState("depth");
  const [user, setUser] = useState(() => { try { return JSON.parse(localStorage.getItem("sv_user") || "null"); } catch { return null; } });
  const [authOpen, setAuthOpen] = useState(false);
  const [cred, setCred] = useState({ email: "", password: "" });
  const [authErr, setAuthErr] = useState("");
  const [saved, setSaved] = useState([]);
  const [bench, setBench] = useState(null);
  const [cpts, setCpts] = useState([]);
  const [shape, setShape] = useState("flat");
  const [distCm, setDistCm] = useState("");
  const [rpts, setRpts] = useState([]);
  const [rect, setRect] = useState(null);
  const [rKind, setRKind] = useState("a4");
  const [cw, setCw] = useState("");
  const [ch, setCh] = useState("");
  const [calib, setCalib] = useState(null);
  const [calLen, setCalLen] = useState("");
  const [pts, setPts] = useState([]);
  const video = useRef();

  const area = (r) => (net ? r.area_m2 : r.gross_m2);
  const fmt = (m2) => (unit === "m2" ? `${m2.toFixed(2)} m²` : `${(m2 * SQFT).toFixed(1)} ft²`);
  const sumBy = (t) => rows.filter((r) => r.type === t).reduce((s, r) => s + area(r), 0);
  const total = rows.reduce((s, r) => s + area(r), 0);
  const paint = ((sumBy("Wall") + sumBy("Ceiling")) * 2) / 10; // 2 coats, ~10 m² per litre
  const flooring = sumBy("Floor") * 1.1; // +10% wastage
  const last = rows[0];
  const tested = rows.filter((r) => r.truth > 0);
  const mae = tested.length ? tested.reduce((s, r) => s + (Math.abs(area(r) - r.truth) / r.truth) * 100, 0) / tested.length : null;

  const parseJson = async (res) => {
    const raw = await res.text();
    if (!raw) throw new Error("Server is waking up or ran out of memory. Please wait 20 seconds and try again.");
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error("Unexpected server response. Please try again in a moment.");
    }
  };

  const pick = (f) => { setFile(f); setSrc(URL.createObjectURL(f)); setOverlay(null); setErr(""); setCalib(null); setCpts([]); setPts([]); setRect(null); setRpts([]); };
  const addCal = (fd) => {
    if (rect) { fd.append("ref_pts", JSON.stringify(rect.pts)); fd.append("ref_w", rect.w); fd.append("ref_h", rect.h); }
    else if (ref === "depth") { fd.append("shape", shape); if (parseFloat(distCm) > 0) fd.append("dist", parseFloat(distCm) / 100); if (calib) fd.append("calib", JSON.stringify(calib)); }
  };
  const dims = () => (rKind === "custom" ? [parseFloat(cw) / 100, parseFloat(ch) / 100] : [REFS[rKind].w, REFS[rKind].h]);
  const applyRect = () => { const [a, b] = dims(); setRect({ pts: rpts, w: a, h: b, name: rKind === "custom" ? `custom ${cw} × ${ch} cm` : REFS[rKind].name }); setMode("manual"); setErr(""); };
  const startCam = async () => {
    setCam(true);
    try { video.current.srcObject = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } }); }
    catch { setCam(false); setErr("Camera access is blocked. Allow camera permission in your browser, or upload a photo instead."); }
  };
  const snap = () => {
    const v = video.current, c = document.createElement("canvas");
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext("2d").drawImage(v, 0, 0);
    v.srcObject.getTracks().forEach((t) => t.stop());
    setCam(false);
    c.toBlob((b) => pick(new File([b], "camera.jpg", { type: "image/jpeg" })), "image/jpeg", 0.92);
  };
  const measure = async (e) => {
    if (!file || busy) return;
    const r = e.currentTarget.getBoundingClientRect();
    const fd = new FormData();
    fd.append("image", file);
    fd.append("x", (e.clientX - r.left) / r.width);
    fd.append("y", (e.clientY - r.top) / r.height);
    fd.append("tol", tol);
    addCal(fd);
    setBusy(true); setErr("");
    try {
      const res = await fetch(`${API_BASE}${ref === "a4" || rect ? "/api/measure" : "/api/measure_depth"}`, { method: "POST", body: fd });
      const d = await parseJson(res);
      if (!res.ok) throw new Error(d.detail || "Measurement failed.");
      const { overlay: o, ...rest } = d;
      setOverlay(o);
      setRows((p) => [{ id: p.length + 1, type: rest.kind === "sphere" ? "Sphere" : "Wall", ...rest }, ...p]);
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  const outline = async () => {
    const fd = new FormData();
    fd.append("image", file); fd.append("points", JSON.stringify(pts)); addCal(fd);
    setBusy(true); setErr("");
    try {
      const res = await fetch(`${API_BASE}${ref === "a4" || rect ? "/api/measure_polygon" : "/api/measure_depth"}`, { method: "POST", body: fd });
      const d = await parseJson(res);
      if (!res.ok) throw new Error(d.detail || "Measurement failed.");
      const { overlay: o, ...rest } = d;
      setOverlay(o); setPts([]);
      setRows((p) => [{ id: p.length + 1, type: rest.kind === "sphere" ? "Sphere" : "Wall", ...rest }, ...p]);
    } catch (x) { setErr(x.message); }
    setBusy(false);
  };
  const onImg = (e) => {
    if (mode === "auto") return measure(e);
    if (!file || busy) return;
    const r = e.currentTarget.getBoundingClientRect();
    const pt = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
    if (mode === "rect") setRpts((p) => (p.length >= 4 ? [pt] : [...p, pt]));
    else if (mode === "calib") setCpts((p) => (p.length >= 2 ? [pt] : [...p, pt]));
    else setPts((p) => [...p, pt]);
  };
  const api = (path, body, method = "POST") => fetch(`${API_BASE}${path}`, { method, headers: { "Content-Type": "application/json", ...(user ? { Authorization: `Bearer ${user.token}` } : {}) }, body: body ? JSON.stringify(body) : undefined })
    .then(async (r) => { const d = await parseJson(r); if (!r.ok) throw new Error(d.detail || "Request failed."); return d; });
  const auth = async (kind) => {
    try { const d = await api(`/api/${kind}`, cred); setUser(d); localStorage.setItem("sv_user", JSON.stringify(d)); setAuthOpen(false); setAuthErr(""); }
    catch (x) { setAuthErr(x.message); }
  };
  const logout = () => { setUser(null); setSaved([]); localStorage.removeItem("sv_user"); };
  const loadSaved = () => api("/api/projects", null, "GET").then(setSaved).catch(() => logout());
  useEffect(() => { if (user) loadSaved(); }, [user]);
  useEffect(() => { fetch(`${API_BASE}/api/selftest`).then((r) => r.json()).then(setBench).catch(() => {}); }, []);
  const save = async () => {
    try { await api("/api/projects", { name: `Project ${new Date().toLocaleString()}`, rows }); await loadSaved(); } catch (x) { setErr(x.message); }
  };
  const setTruth = (id, v) => setRows((p) => p.map((r) => (r.id === id ? { ...r, truth: Number.isNaN(v) ? undefined : v } : r)));
  const setType = (id, type) => setRows((p) => p.map((r) => (r.id === id ? { ...r, type } : r)));
  const exportCsv = () => {
    const t = "id,type,net_area_m2,gross_area_m2,openings_m2,width_m,height_m,perimeter_m,tape_area_m2\n" +
      rows.map((r) => [r.id, r.type, r.area_m2, r.gross_m2, r.openings_m2, r.width_m, r.height_m, r.perimeter_m, r.truth ?? ""].join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([t], { type: "text/csv" }));
    a.download = "spatialvision-measurements.csv"; a.click();
  };

  const card = "card rounded-2xl border border-blue-900 bg-blue-950/40 p-5 shadow-[0_0_24px_rgba(59,130,246,0.08)]";
  const btn = "rounded-lg border border-blue-700 px-3 py-1.5 text-sm hover:border-pink-500 hover:text-pink-400";
  const on = "border-pink-500 text-pink-400";
  const note = "mt-2 text-xs leading-relaxed text-zinc-400";

  return (
    <div>
      <nav className="no-print sticky top-0 z-20 border-b border-blue-900/60 bg-[#04050d]/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-3">
          <a href="#top" className="text-lg font-semibold">SpatialVision <span className="text-pink-500">AI</span></a>
          <div className="flex gap-5 text-sm text-zinc-300">
            <a href="#how" className="hover:text-pink-400">How it works</a>
            <a href="#measure" className="hover:text-pink-400">Measure</a>
            <a href="#uses" className="hover:text-pink-400">Use cases</a>
            <a href="#faq" className="hover:text-pink-400">Accuracy</a>
            {user
