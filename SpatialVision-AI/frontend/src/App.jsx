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
              ? <><span className="text-xs text-zinc-400">{user.email}</span><button onClick={logout} className={btn}>Sign out</button></>
              : <button onClick={() => setAuthOpen(!authOpen)} className={btn}>Sign in</button>}
          </div>
        </div>
        {authOpen && !user && (
          <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-2 px-5 pb-3 text-sm">
            <input placeholder="Email" value={cred.email} onChange={(e) => setCred({ ...cred, email: e.target.value })} className="rounded-lg border border-blue-700 bg-transparent px-3 py-1.5" />
            <input type="password" placeholder="Password" value={cred.password} onChange={(e) => setCred({ ...cred, password: e.target.value })} className="rounded-lg border border-blue-700 bg-transparent px-3 py-1.5" />
            <button onClick={() => auth("login")} className={btn}>Log in</button>
            <button onClick={() => auth("register")} className={btn}>Create account</button>
            {authErr && <span className="text-pink-400">{authErr}</span>}
          </div>)}
      </nav>

      <header id="top" className="no-print mx-auto grid max-w-6xl items-center gap-8 px-5 py-14 md:grid-cols-2 md:py-20">
        <div>
          <h1 className="text-4xl font-bold leading-tight sm:text-5xl">Measure any surface from <span className="text-pink-500">a single photo.</span></h1>
          <p className="mt-4 max-w-md text-zinc-300">SpatialVision AI turns a photo of a wall, floor or ceiling into accurate area, dimensions and material estimates. Powered by AI depth estimation.</p>
          <a href="#measure" className="mt-7 inline-block rounded-lg bg-pink-500 px-6 py-3 font-semibold text-white hover:bg-pink-400">Start measuring</a>
        </div>
        <Room />
      </header>

      <section id="how" className="no-print mx-auto max-w-6xl px-5 py-12">
        <h2 className="mb-8 text-2xl font-semibold">How it works</h2>
        <div className="grid gap-5 md:grid-cols-3">
          {steps.map(([t, d, art], i) => (
            <div key={t} className={card}>{art}
              <h3 className="mt-4 font-medium"><span className="text-pink-500">{i + 1}.</span> {t}</h3>
              <p className={note}>{d}</p>
            </div>
          ))}
        </div>
      </section>

      <section id="measure" className="mx-auto max-w-6xl scroll-mt-16 px-5 py-12">
        <div className="print-only mb-4"><h1 className="text-2xl font-bold">SpatialVision AI: Measurement Report</h1><p>{new Date().toLocaleDateString()}</p></div>
        <div className="no-print mb-5 flex flex-wrap items-end justify-between gap-3">
          <div><h2 className="text-2xl font-semibold">Measurement workspace</h2>
            <p className="mt-1 text-sm text-zinc-400">Upload a photo and select the surface to measure its area.</p></div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-400">
            Units
            {["m2", "sqft"].map((u) => <button key={u} onClick={() => setUnit(u)} className={`${btn} ${unit === u ? on : ""}`}>{u === "m2" ? "m²" : "ft²"}</button>)}
            <button onClick={() => setNet(!net)} className={`${btn} ${net ? on : ""}`}>{net ? "Doors & windows: deducted" : "Doors & windows: included"}</button>
          </div>
        </div>

        <details className={`${card} no-print mb-5 text-sm text-zinc-300`}>
          <summary className="cursor-pointer font-medium text-pink-400">What do the options do?</summary>
          <ul className="mt-3 space-y-2 text-xs leading-relaxed text-zinc-400">
            <li><b className="text-zinc-200">AI depth:</b> default mode. A depth model estimates real-world scale from the photo itself, so no reference object is needed. If an A4 sheet is visible, it is used automatically to calibrate the result.</li>
            <li><b className="text-zinc-200">A4 reference:</b> geometry-only mode. Needs a full A4 sheet lying flat on the surface and uses it as an exact ruler. Very precise when the photo is clean.</li>
            <li><b className="text-zinc-200">Auto select:</b> click once and the surface is chosen by colour similarity and edges. Works best when the surface contrasts with its surroundings.</li>
            <li><b className="text-zinc-200">Manual outline:</b> click the corners of the surface, then Calculate area. Recommended when surroundings have a similar colour.</li>
            <li><b className="text-zinc-200">Reference object (most accurate):</b> lay any object of known size on the surface (A4 sheet, credit or ATM card, a book), choose Reference object, click its 4 corners and say what it is. Then outline the surface with Manual outline. This uses exact geometry and does not depend on the AI model.</li>
            <li><b className="text-zinc-200">Camera distance (optional):</b> roughly how far the camera was from the object, in cm. It is not a reference object. It only fixes the absolute size, which matters most for close-up photos of small objects, where depth models are least reliable. If the photo's EXIF contains the autofocus distance, it is used automatically.</li>
            <li><b className="text-zinc-200">Set scale:</b> click two points on something of known length (a door's height, a ruler, an A4 edge, a ball's diameter) and enter its real length. This fixes the AI's scale for that photo and is the most reliable way to get accurate results without an A4 sheet.</li>
            <li><b className="text-zinc-200">Shape (AI depth):</b> <i>Flat surface</i> assumes a plane (walls, floors, tables). <i>Uneven surface</i> measures the true 3D surface area of curved or bumpy surfaces from the depth map. <i>Ball / sphere</i> estimates the radius and returns diameter, surface area and volume. <i>Round object</i> (plate, coin, dial) returns its diameter and face area. No reference object is needed in any of these. Outline the object with Manual outline (8–12 points) for the best result.</li>
            <li><b className="text-zinc-200">Selection sensitivity:</b> only affects Auto select. Lower selects a tighter region, higher a wider one.</li>
            <li><b className="text-zinc-200">Units:</b> m² or ft².</li>
            <li><b className="text-zinc-200">Doors &amp; windows:</b> when a door or window sits inside the selected wall, "deducted" removes its area (net area, e.g. for paint); "included" counts the full wall (gross area).</li>
            <li><b className="text-zinc-200">Type and Tape area:</b> label each surface (Wall, Floor, Ceiling) for totals and estimates. Enter the tape-measured area to see the error and the project accuracy.</li>
          </ul>
        </details>
        <div className="no-print grid gap-5 lg:grid-cols-3">
          <div className={`${card} lg:col-span-2`}>
            <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-zinc-400">
              Shape
              {[["flat", "Flat surface"], ["uneven", "Uneven surface"], ["sphere", "Ball / sphere"], ["disc", "Round object (plate/disc)"]].map(([k, n]) => <button key={k} onClick={() => setShape(k)} className={`${btn} ${shape === k ? on : ""}`}>{n}</button>)}
              <span className="text-xs">(used by AI depth)</span>
              <input type="number" min="0" placeholder="Camera distance, cm (optional)" value={distCm} onChange={(e) => setDistCm(e.target.value)} className="w-56 rounded border border-blue-800 bg-transparent px-2 py-1 text-xs" />
            </div>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <label className={`${btn} cursor-pointer`}>Upload photo
                <input type="file" accept="image/*" hidden onChange={(e) => e.target.files[0] && pick(e.target.files[0])} /></label>
              <button onClick={cam ? snap : startCam} className={btn}>{cam ? "Capture" : "Use camera"}</button>
              <button onClick={() => setRef("depth")} className={`${btn} ${ref === "depth" ? on : ""}`}>AI depth</button>
              <button onClick={() => setRef("a4")} className={`${btn} ${ref === "a4" ? on : ""}`}>A4 reference</button>
              <button onClick={() => { setMode("auto"); setPts([]); }} className={`${btn} ${mode === "auto" ? on : ""}`}>Auto select</button>
              <button onClick={() => setMode("manual")} className={`${btn} ${mode === "manual" ? on : ""}`}>Manual outline</button>
              <button onClick={() => setMode("calib")} className={`${btn} ${mode === "calib" ? on : ""}`}>Set scale</button>
              <button onClick={() => setMode("rect")} className={`${btn} ${mode === "rect" ? on : ""}`}>Reference object</button>
              <label className="ml-auto flex items-center gap-2 text-xs text-zinc-300">Selection sensitivity
                <input type="range" min="3" max="30" value={tol} onChange={(e) => setTol(+e.target.value)} /></label>
            </div>
            <video ref={video} autoPlay playsInline muted className={`w-full rounded-lg ${cam ? "" : "hidden"}`} />
            {!cam && !src && (
              <div className="grid h-72 place-items-center rounded-lg border border-dashed border-blue-700 px-4 text-center text-sm text-zinc-400">
                <p>Upload a photo of a wall, floor or table.<br />AI depth estimates the real-world scale automatically.</p></div>)}
            {!cam && src && (
              <div className="relative grid place-items-center overflow-hidden rounded-lg bg-black">
                <div className="relative inline-block">
                  <img src={overlay || src} onClick={onImg} alt="Selected surface" className="block max-h-[65vh] w-auto cursor-crosshair" />
                  <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full">
                    <polyline points={pts.map((q) => q.join(",")).join(" ")} fill="rgba(255,46,154,0.25)" stroke="#ff2e9a" strokeWidth="2" vectorEffect="non-scaling-stroke" />
                    <polyline points={cpts.map((q) => q.join(",")).join(" ")} fill="none" stroke="#60a5fa" strokeWidth="2" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
                  </svg>
                  {rpts.map((q, i) => <span key={"r" + i} className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-300 ring-2 ring-white" style={{ left: `${q[0] * 100}%`, top: `${q[1] * 100}%` }} />)}
                  {cpts.map((q, i) => <span key={"c" + i} className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue-400 ring-2 ring-white" style={{ left: `${q[0] * 100}%`, top: `${q[1] * 100}%` }} />)}
                  {pts.map((q, i) => <span key={i} className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-pink-500 ring-2 ring-white" style={{ left: `${q[0] * 100}%`, top: `${q[1] * 100}%` }} />)}
                </div>
                {busy && <div className="absolute inset-0 grid place-items-center bg-black/60 text-pink-400">{ref === "depth" ? "Analysing with AI depth… (the first run downloads the model)" : "Analysing surface…"}</div>}
              </div>)}
            {mode === "rect" && src && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-zinc-300">
                <span>Click the 4 corners of a reference object lying on the surface ({rpts.length}/4), then say what it is.</span>
                <select value={rKind} onChange={(e) => setRKind(e.target.value)} className="rounded border border-blue-800 bg-transparent px-2 py-1">
                  {Object.entries(REFS).map(([k, v]) => <option key={k} value={k} className="bg-[#04050d]">{v.name}</option>)}
                </select>
                {rKind === "custom" && <>
                  <input type="number" step="0.1" min="0" placeholder="Width (cm)" value={cw} onChange={(e) => setCw(e.target.value)} className="w-28 rounded border border-blue-800 bg-transparent px-2 py-1" />
                  <input type="number" step="0.1" min="0" placeholder="Height (cm)" value={ch} onChange={(e) => setCh(e.target.value)} className="w-28 rounded border border-blue-800 bg-transparent px-2 py-1" /></>}
                <button onClick={applyRect} disabled={rpts.length < 4 || !(dims()[0] > 0 && dims()[1] > 0)} className={`${btn} disabled:opacity-40`}>Apply reference</button>
              </div>)}
            {rect && <p className="mt-3 text-xs text-blue-300">Reference set: {rect.name}. Measurements now use exact geometry. <button onClick={() => { setRect(null); setRpts([]); }} className="underline">Clear</button></p>}
            {mode === "calib" && src && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-zinc-300">
                <span>Click two points on something of known length (door height, ruler, A4 edge), then enter its real length.</span>
                <input type="number" step="0.01" min="0" placeholder="Length (m)" value={calLen} onChange={(e) => setCalLen(e.target.value)} className="w-28 rounded border border-blue-800 bg-transparent px-2 py-1" />
                <button onClick={() => { setCalib({ p: cpts, length: parseFloat(calLen) }); setMode("auto"); setErr(""); }} disabled={cpts.length < 2 || !(parseFloat(calLen) > 0)} className={`${btn} disabled:opacity-40`}>Apply scale</button>
              </div>)}
            {calib && <p className="mt-3 text-xs text-blue-300">Scale reference set: {calib.length} m. <button onClick={() => { setCalib(null); setCpts([]); }} className="underline">Clear</button></p>}
            {mode === "manual" && src && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-zinc-300">
                <span>Click the corners of the surface, then calculate. ({pts.length} points)</span>
                <button onClick={outline} disabled={pts.length < 3 || busy} className={`${btn} disabled:opacity-40`}>Calculate area</button>
                <button onClick={() => setPts((p) => p.slice(0, -1))} disabled={!pts.length} className={`${btn} disabled:opacity-40`}>Undo</button>
                <button onClick={() => setPts([])} disabled={!pts.length} className={`${btn} disabled:opacity-40`}>Clear</button>
              </div>)}
            {err && <p className="mt-3 rounded-lg border border-pink-700 bg-pink-950/40 p-3 text-sm text-pink-300">{err}</p>}
            <p className={note}><b className="text-zinc-300">Selection sensitivity</b> controls how similar in colour the surrounding pixels must be to count as part of the surface. Lower values select a tighter region; higher values select a wider one. Adjust it and click again if the highlight is too small or too large.</p>
          </div>

          <aside className="space-y-5">
            <div className={card}>
              <p className="text-sm text-zinc-400">Last measurement</p>
              <p className="mt-1 text-4xl font-semibold text-pink-400">{last ? (last.approx ? "≈ " : "") + fmt(area(last)) : "—"}</p>
              {last && <div className="mt-2 text-sm text-zinc-300">
                <p>Bounding box: {last.width_m} m × {last.height_m} m · perimeter {last.perimeter_m} m{last.openings_m2 > 0 && ` · doors/windows ${last.openings_m2} m²`}</p>
                {last.note && <p className="mt-1 text-xs text-amber-300">{last.note}</p>}
                {last.approx && <p className="mt-1 text-xs text-pink-300">{last.calibrated ? `AI depth. Scale taken from ${last.scale_source}.` : "AI depth estimate. No scale cue (door, floor, A4) was found in this photo, so the size may be off. Entering the camera distance (cm) makes it much more reliable."}</p>}
                {!last.diameter_m && <p className="mt-1 text-xs text-zinc-400">The selected shape fills {Math.round((last.gross_m2 / (last.width_m * last.height_m)) * 100)}% of its bounding box, so the area is smaller than width × height.</p>}
              </div>}
            </div>
            <div className={card}>
              <p className="text-sm text-zinc-400">Project total ({rows.length} {rows.length === 1 ? "surface" : "surfaces"})</p>
              <p className="mt-1 text-2xl font-semibold text-blue-400">{rows.length ? fmt(total) : "—"}</p>
              <p className={note}>Sum of every surface measured in this project.</p>
            </div>
            <div className={card}>
              <p className="text-sm text-zinc-400">Measurement accuracy</p>
              <p className="mt-1 text-xl font-semibold">{mae !== null ? `${mae.toFixed(1)}% mean error` : bench?.mean_error_pct != null ? `${bench.mean_error_pct}% mean error` : "No tests yet"}</p>
              <p className={note}>{mae !== null ? `Measured on ${tested.length} tape-measured ${tested.length === 1 ? "surface" : "surfaces"} in this project.` : bench?.mean_error_pct != null ? `Algorithm self-test on ${bench.found} synthetic scenes with known areas (A4 geometry mode). Enter tape-measured areas in the project table to measure real-world accuracy.` : "Enter a tape-measured area in the project table to calculate the real accuracy of your measurements."}</p>
            </div>
          </aside>
        </div>

        <div className={`${card} mt-5`}>
          <div className="no-print mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium">Project summary</h3>
            <div className="flex gap-2">
              <button onClick={save} disabled={!rows.length || !user} title={user ? "" : "Sign in to save projects"} className={`${btn} disabled:opacity-40`}>Save project</button>
              {saved.length > 0 && <select onChange={(e) => { const p = saved.find((q) => q.id == e.target.value); if (p) setRows(p.rows); }} defaultValue="" className="rounded-lg border border-blue-700 bg-transparent px-2 text-sm"><option value="" className="bg-[#04050d]">My projects</option>{saved.map((q) => <option key={q.id} value={q.id} className="bg-[#04050d]">{q.name}</option>)}</select>}
              <button onClick={exportCsv} disabled={!rows.length} className={`${btn} disabled:opacity-40`}>Export CSV</button>
              <button onClick={() => window.print()} disabled={!rows.length} className={`${btn} disabled:opacity-40`}>Download PDF report</button>
            </div>
          </div>
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
            {TYPES.map((t) => <div key={t} className="rounded-lg border border-blue-900 p-3"><p className="text-xs text-zinc-400">{t}</p><p className="font-semibold">{fmt(sumBy(t))}</p></div>)}
          </div>
          {rows.length > 0 && (
            <p className="mb-4 text-sm text-zinc-300">Estimated paint: <b>{paint.toFixed(1)} L</b> (2 coats, ~10 m² per litre) · Flooring to order: <b>{fmt(flooring)}</b> (includes 10% wastage)</p>)}
          {rows.filter((r) => r.diameter_m).map((r) => {
            const rad = r.diameter_m ? r.diameter_m / 2 : Math.sqrt(area(r) / Math.PI), A = Math.PI * rad * rad;
            if (r.kind === "disc") return <p key={r.id} className="mb-2 text-sm text-zinc-300">Round object #{r.id}: diameter <b>{(r.diameter_m * 100).toFixed(1)} cm</b> · face area <b>{(r.area_m2 * 10000).toFixed(0)} cm²</b></p>;
            return <p key={r.id} className="mb-2 text-sm text-zinc-300">Ball #{r.id}: diameter <b>{(rad * 200).toFixed(1)} cm</b> · surface area <b>{(A * 4 * 10000).toFixed(0)} cm²</b> · volume <b>{((4 / 3) * Math.PI * rad ** 3 * 1e6).toFixed(0)} cm³</b></p>;
          })}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-zinc-500"><tr><th className="py-1">#</th><th>Type</th><th>Area</th><th>Bounding box</th><th>Perimeter</th><th>Tape area (m²)</th><th>Error</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-t border-blue-900">
                    <td className="py-2">{r.id}</td>
                    <td><select value={r.type} onChange={(e) => setType(r.id, e.target.value)} className="rounded border border-blue-800 bg-transparent px-1 py-0.5">
                      {TYPES.map((t) => <option key={t} className="bg-[#04050d]">{t}</option>)}</select></td>
                    <td>{fmt(area(r))}</td><td>{r.width_m} × {r.height_m} m</td><td>{r.perimeter_m} m</td>
                    <td><input type="number" step="0.01" min="0" placeholder="optional" value={r.truth ?? ""} onChange={(e) => setTruth(r.id, parseFloat(e.target.value))} className="w-24 rounded border border-blue-800 bg-transparent px-1 py-0.5" /></td>
                    <td>{r.truth > 0 ? `${((Math.abs(area(r) - r.truth) / r.truth) * 100).toFixed(1)}%` : "—"}</td>
                  </tr>))}
                {!rows.length && <tr><td colSpan="7" className="py-4 text-zinc-500">No measurements yet. Upload a photo and click a surface to begin.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section id="uses" className="no-print mx-auto max-w-6xl scroll-mt-16 px-5 py-12">
        <h2 className="mb-8 text-2xl font-semibold">Use cases</h2>
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {uses.map(([t, d]) => <div key={t} className={card}><h3 className="font-medium text-pink-400">{t}</h3><p className={note}>{d}</p></div>)}
        </div>
      </section>

      <section id="faq" className="no-print mx-auto max-w-6xl scroll-mt-16 px-5 py-12">
        <h2 className="mb-8 text-2xl font-semibold">Accuracy and limitations</h2>
        <div className="grid gap-5 md:grid-cols-2">
          {faq.map(([q, a]) => <div key={q} className={card}><h3 className="font-medium">{q}</h3><p className={note}>{a}</p></div>)}
        </div>
      </section>

      <footer className="no-print border-t border-blue-900/60 py-8 text-center text-sm text-zinc-500">© 2026 SpatialVision AI. Computer vision based area measurement.</footer>
    </div>
  );
}
