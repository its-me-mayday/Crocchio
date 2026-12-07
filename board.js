// Shared whiteboard: strokes in normalized 0..1 coordinates, streamed in small chunks.
const MAX_STROKES = 3000;
const MAX_POINTS = 4000;

const clamp01 = (v) => Math.min(1, Math.max(0, v));

export function createBoard(canvas, { onLocal, canDraw = () => true }) {
  const ctx = canvas.getContext("2d");
  const strokes = new Map(); // sid -> {color, w, erase, pts}
  const order = [];
  const tool = { color: "#17181c", w: 4, erase: false };
  let current = null;
  let pending = [];
  let flushTimer = null;

  const rect = () => canvas.getBoundingClientRect();

  function resize() {
    const r = rect();
    const dpr = devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(r.width * dpr));
    canvas.height = Math.max(1, Math.round(r.height * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    redraw();
  }

  function drawStroke(s, from = 0) {
    const { width: w, height: h } = rect();
    const p = s.pts;
    if (!p.length) return;
    ctx.save();
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    ctx.strokeStyle = s.color; ctx.fillStyle = s.color;
    ctx.lineWidth = s.w * (w / 400);
    ctx.globalCompositeOperation = s.erase ? "destination-out" : "source-over";
    if (p.length === 1) {
      ctx.beginPath(); ctx.arc(p[0][0] * w, p[0][1] * h, ctx.lineWidth / 2, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.beginPath();
      let i = Math.max(0, from - 1);
      ctx.moveTo(p[i][0] * w, p[i][1] * h);
      for (i++; i < p.length; i++) ctx.lineTo(p[i][0] * w, p[i][1] * h);
      ctx.stroke();
    }
    ctx.restore();
  }

  function redraw() {
    const { width: w, height: h } = rect();
    ctx.clearRect(0, 0, w, h);
    for (const sid of order) drawStroke(strokes.get(sid));
  }

  function point(e) {
    const r = rect();
    return [clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height)].map((v) => Math.round(v * 10000) / 10000);
  }

  function flush(end = false) {
    clearTimeout(flushTimer); flushTimer = null;
    if (!current || (!pending.length && !end)) return;
    onLocal({ sid: current.sid, color: current.color, w: current.w, erase: current.erase, pts: pending, end });
    pending = [];
    if (end) current = null;
  }

  canvas.addEventListener("pointerdown", (e) => {
    if (!canDraw() || e.button > 0) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const pt = point(e);
    const sid = Math.random().toString(36).slice(2, 12);
    current = { sid, color: tool.color, w: tool.w, erase: tool.erase, pts: [pt] };
    strokes.set(sid, current); order.push(sid);
    trim();
    drawStroke(current);
    pending = [pt];
    flushTimer = setTimeout(flush, 40);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!current) return;
    const pt = point(e);
    const last = current.pts[current.pts.length - 1];
    if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) < .002 || current.pts.length > MAX_POINTS) return;
    const from = current.pts.length;
    current.pts.push(pt); pending.push(pt);
    drawStroke(current, from);
    if (!flushTimer) flushTimer = setTimeout(flush, 40);
  });
  const end = () => { if (current) flush(true); };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);

  function trim() {
    while (order.length > MAX_STROKES) strokes.delete(order.shift());
  }

  function cleanChunk(c) {
    if (!c || typeof c !== "object" || typeof c.sid !== "string" || c.sid.length > 16 || !Array.isArray(c.pts)) return null;
    const color = /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : "#17181c";
    const w = Math.min(40, Math.max(1, Number(c.w) || 4));
    const pts = c.pts.slice(0, 500).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])).map((p) => [clamp01(p[0]), clamp01(p[1])]);
    return { sid: c.sid, color, w, erase: !!c.erase, pts };
  }

  function addRemote(chunk) {
    const c = cleanChunk(chunk);
    if (!c) return;
    let s = strokes.get(c.sid);
    if (!s) { s = { color: c.color, w: c.w, erase: c.erase, pts: [] }; strokes.set(c.sid, s); order.push(c.sid); trim(); }
    if (s.pts.length + c.pts.length > MAX_POINTS) return;
    const from = s.pts.length;
    s.pts.push(...c.pts);
    drawStroke(s, from);
  }

  function clear() { strokes.clear(); order.length = 0; current = null; pending = []; redraw(); }

  function snapshot() {
    return order.map((sid) => { const s = strokes.get(sid); return { sid, color: s.color, w: s.w, erase: s.erase, pts: s.pts }; });
  }

  function load(list) {
    if (!Array.isArray(list)) return;
    clear();
    for (const c of list.slice(-MAX_STROKES)) addRemote(c);
  }

  return { tool, resize, redraw, addRemote, clear, snapshot, load, get size() { return order.length; } };
}

// Words for "Indovina il disegno": concrete, drawable, no accents to keep matching simple.
export const WORDS = [
  "gatto", "cane", "pizza", "casa", "albero", "sole", "luna", "stella", "pesce", "barca", "aereo", "treno",
  "bicicletta", "chitarra", "ombrello", "occhiali", "cappello", "scarpa", "orologio", "telefono", "computer", "libro",
  "matita", "forbici", "chiave", "candela", "lampadina", "fiore", "funghi", "mela", "banana", "gelato", "torta",
  "caffe", "bottiglia", "bicchiere", "forchetta", "montagna", "vulcano", "isola", "spiaggia", "nuvola", "pioggia",
  "arcobaleno", "fulmine", "pupazzo di neve", "razzo", "robot", "fantasma", "drago", "corona", "castello", "ponte",
  "colosseo", "torre", "faro", "tenda", "zaino", "palla", "aquilone", "farfalla", "ragno", "serpente", "giraffa",
  "elefante", "pinguino", "tartaruga", "lumaca", "coniglio", "cavallo", "mucca", "gallina", "ape", "balena",
  "polpo", "granchio", "squalo", "cactus", "ancora", "regalo", "cuore", "occhio", "mano", "naso", "dente",
];

export const normalizeGuess = (s) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
