import { joinRoom, getRelaySockets, roles } from "./vendor/trystero.js";
import qrcode from "./vendor/qrcode.js";
import { createBoard, WORDS, normalizeGuess } from "./board.js";
import { GAMES, newGame, applyMove, cleanGame, DRAW } from "./games.js";
import { PARTY, PARTY_ORDER, EIGHTBALL, shuffle } from "./party.js";
import { renderParty, partySnippet } from "./partyview.js";
import { TURN_SERVERS, TURN_CREDENTIALS_URL, MAX_FILE_BYTES } from "./config.js";

const APP_ID = "crocchio-mayday-v1";
const HISTORY_MAX = 200;
const FILE_HISTORY = { count: 20, maxBytes: 5 * 1024 * 1024 };
const COLORS = ["#ff4d4f", "#ffb21e", "#3a86ff", "#8f5cff", "#12c27e", "#ff4fa3", "#10b5d1", "#ff7a2f"];
const ADJ = ["allegra", "pigra", "furba", "gentile", "curiosa", "rossa", "verde", "blu", "tranquilla", "veloce", "saggia", "buffa", "dorata", "notturna"];
const NOUN = ["volpe", "lontra", "civetta", "talpa", "lucciola", "balena", "gazza", "lepre", "rondine", "tartaruga", "medusa", "cicala", "marmotta", "gufo"];
const EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const SEATS = 8;
const LOCK_SUFFIX = "/lock";
const UID_RE = /^[0-9A-Za-z]{22}$/; // owner id at the end of a room code: base~OWNER
const LOCK_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-label="con password"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`;

const $ = (id) => document.getElementById(id);
const SVGNS = "http://www.w3.org/2000/svg";
const isTouch = () => matchMedia("(pointer: coarse)").matches;
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  json(k, fb) { try { return JSON.parse(localStorage.getItem(k)) ?? fb; } catch { return fb; } },
};

// ---------- state ----------
let room = null;
let roomCode = "";
let roomPw = "";
let joinedViaLink = false;
let joinedAt = 0;
const me = { name: "", color: COLORS[0], authorId: "" };
const peers = new Map();          // peerId -> {name, color}
const messages = new Map();       // id -> message
const typingTimers = new Map();
let actions = null;
let lastTypingSent = 0;
let replyTo = null;
let hiddenSince = 0;
let statusTimer = null;
let rejoining = false;
let amOwner = false;
const peerUsers = new Map();      // peerId -> userId (verified by the library)
const kicked = new Map();         // userId -> name, only for the owner
let editing = null;               // message being edited
let ttl = 0;                      // self-destruct delay for new messages, ms
let pin = null;                   // {id, name, text, ts}
let roomMax = 0;                  // max people, 0 = no limit
let pict = null;                  // active "indovina il disegno" round
let board = null;
const TTL_STEPS = [0, 60e3, 3600e3, 86400e3];
const TTL_LABEL = { 0: "Off", 60000: "1 minuto", 3600000: "1 ora", 86400000: "1 giorno" };

// ---------- helpers ----------
const rand = (arr) => arr[Math.floor(Math.random() * arr.length)];
const makeCode = () => `${rand(NOUN)}-${rand(ADJ)}-${Math.floor(10 + Math.random() * 90)}`;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
const clean = (s, n) => String(s ?? "").replace(/[\u0000-\u0008\u000B-\u001F]/g, "").trim().slice(0, n);
const normCode = (s) => clean(s, 60).toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9\-_]/g, "");
const colorFor = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return COLORS[h % COLORS.length]; };
const fmtTime = (ts) => new Date(ts).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
const prettyCode = (code) => splitCode(code).base.replace(/[-_]+/g, " ");
// "volpe-allegra-42~<owner userId>" → base + owner; codes without an owner are plain rooms
function splitCode(full) {
  const i = full.lastIndexOf("~");
  if (i > 0 && UID_RE.test(full.slice(i + 1))) return { base: full.slice(0, i), owner: full.slice(i + 1) };
  return { base: full, owner: null };
}
function normFull(s) {
  let raw = clean(s, 200);
  if (raw.includes("#")) raw = raw.slice(raw.indexOf("#") + 1);
  raw = decodeURIComponent(raw).replace(/\/(lock|max\d+)/g, "");
  const i = raw.lastIndexOf("~");
  if (i > 0 && UID_RE.test(raw.slice(i + 1).trim())) return `${normCode(raw.slice(0, i))}~${raw.slice(i + 1).trim()}`;
  return normCode(raw);
}
const initial = (name) => ([...String(name).trim()][0] || "?");
const hashFor = (code, locked, max = roomMax) => `#${encodeURIComponent(code)}${locked ? LOCK_SUFFIX : ""}${max ? `/max${max}` : ""}`;
const roomUrl = (code, locked, max = roomMax) => `${location.origin}${location.pathname}${hashFor(code, locked, max)}`;
const parseMax = (s) => { const m = /\/max(\d{1,3})/.exec(s); return m ? Math.min(200, Number(m[1])) : 0; };
const fmtSize = (b) => b < 1024 ? `${b} B` : b < 1024 ** 2 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1024 ** 2).toFixed(1)} MB`;
const snippet = (m) => m.deleted ? "Messaggio eliminato"
  : m.kind === "poll" ? `📊 ${m.data.q}`
  : m.kind === "game" ? `${GAMES[m.data.kind].emoji} ${GAMES[m.data.kind].name}`
  : m.kind === "party" ? partySnippet(m)
  : m.file ? (m.file.mime.startsWith("image/") ? "📷 Foto" : m.file.mime.startsWith("audio/") ? "🎤 Messaggio vocale" : `📎 ${m.file.name}`) + (m.text ? ` · ${m.text}` : "")
  : m.text;

function parseHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  return { code: normFull(h), locked: h.includes(LOCK_SUFFIX), max: parseMax(h) };
}

function timeAgo(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "ora";
  if (m < 60) return `${m} min fa`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h fa`;
  const d = Math.round(h / 24);
  return d === 1 ? "ieri" : `${d} giorni fa`;
}

function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove("show"), 2200);
}

// dark text on light colors, white on the rest
function textOn(hex) {
  const n = parseInt(hex.slice(1), 16), ch = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
  return .2126 * ch[0] + .7152 * ch[1] + .0722 * ch[2] > .45 ? "#17181c" : "#ffffff";
}

function avatar(name, color) {
  const a = document.createElement("span");
  a.className = "av"; a.style.background = color; a.style.color = textOn(color); a.textContent = initial(name);
  return a;
}

function linkify(el, text) {
  const re = /(https?:\/\/[^\s<]+)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) el.append(text.slice(last, m.index));
    const a = document.createElement("a");
    a.href = m[0]; a.textContent = m[0]; a.target = "_blank"; a.rel = "noopener noreferrer";
    el.append(a);
    last = m.index + m[0].length;
  }
  if (last < text.length) el.append(text.slice(last));
}

// people sitting in a circle; empty seats are dashed
function drawRing(svg, people, { scatter = false, orbit = false } = {}) {
  const before = svg.__count ?? people.length;
  svg.__count = people.length;
  svg.replaceChildren();
  const host = orbit ? document.createElementNS(SVGNS, "g") : svg;
  if (orbit) { host.setAttribute("class", "orbit"); svg.append(host); }
  const cx = 120, cy = 120, R = 82, r = 24;
  for (let i = 0; i < SEATS; i++) {
    const ang = -Math.PI / 2 + (i * 2 * Math.PI) / SEATS;
    const x = cx + R * Math.cos(ang), y = cy + R * Math.sin(ang);
    const p = people[i];
    const c = document.createElementNS(SVGNS, "circle");
    c.setAttribute("cx", x.toFixed(1)); c.setAttribute("cy", y.toFixed(1)); c.setAttribute("r", r);
    c.classList.add("seat");
    c.style.setProperty("--i", i);
    const arriving = p && !scatter && i >= before;
    if (arriving) c.classList.add("arrive");
    if (p) {
      c.setAttribute("fill", p.color);
      c.dataset.ci = COLORS.indexOf(p.color);
      if (scatter) {
        c.style.setProperty("--dx", `${(Math.cos(ang) * 90 + (Math.random() - .5) * 80).toFixed(0)}px`);
        c.style.setProperty("--dy", `${(Math.sin(ang) * 90 + (Math.random() - .5) * 80).toFixed(0)}px`);
      }
    } else {
      c.classList.add("empty");
    }
    host.append(c);
    if (p && p.name) {
      const t = document.createElementNS(SVGNS, "text");
      t.setAttribute("x", x.toFixed(1)); t.setAttribute("y", y.toFixed(1));
      t.setAttribute("class", "seat-initial" + (arriving ? " arrive" : ""));
      t.setAttribute("fill", textOn(p.color));
      t.textContent = initial(p.name).toUpperCase();
      host.append(t);
    }
  }
}

// ---------- recent rooms ----------
function rememberRoom(code, locked, max = roomMax) {
  const all = store.json("crocchio:recent", []);
  const old = all.find((r) => r.code === code) || {};
  const list = all.filter((r) => r.code !== code);
  list.unshift({ code, locked, max, ts: Date.now(), theme: old.theme, themeTs: old.themeTs, remember: old.remember });
  store.set("crocchio:recent", JSON.stringify(list.slice(0, 5)));
}
function renderRecent() {
  const list = store.json("crocchio:recent", []);
  $("recent").hidden = list.length === 0;
  const ul = $("recent-list");
  ul.replaceChildren();
  for (const r of list) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    const name = document.createElement("span"); name.className = "rname"; name.textContent = prettyCode(r.code);
    const when = document.createElement("span"); when.className = "rwhen"; when.textContent = timeAgo(r.ts);
    const t = r.theme && r.theme !== "classico" ? themeById(r.theme) : null;
    const dot = document.createElement("span");
    if (t) dot.textContent = t.emoji; else { dot.className = "dot"; dot.style.background = colorFor(r.code); }
    b.append(dot, name);
    if (r.locked) b.insertAdjacentHTML("beforeend", LOCK_ICON);
    b.append(when);
    b.addEventListener("click", () => {
      $("code").value = r.code + (r.max ? `/max${r.max}` : "");
      setJoinLocked(r.locked);
      if (r.locked) { $("pw-join").focus(); toast("Scrivi la password della stanza"); return; }
      tryJoin();
    });
    li.append(b); ul.append(li);
  }
}

// ---------- message model ----------
function isValidMsg(m) {
  return m && typeof m.id === "string" && m.id.length <= 64 && typeof m.text === "string" &&
    typeof m.ts === "number" && typeof m.name === "string" && typeof m.author === "string";
}
function cleanReply(r) {
  if (!r || typeof r !== "object" || typeof r.id !== "string") return null;
  return { id: r.id.slice(0, 64), name: clean(r.name, 24), text: clean(r.text, 140), color: COLORS.includes(r.color) ? r.color : null };
}
const cleanPlayer = (p) => p && typeof p === "object" && typeof p.author === "string"
  ? { author: p.author.slice(0, 64), name: clean(p.name, 24) || "Anonimo", color: COLORS.includes(p.color) ? p.color : colorFor(p.author) } : null;
function cleanParty(d) {
  if (!d || typeof d !== "object" || !PARTY[d.game]) return null;
  const host = cleanPlayer(d.host);
  if (!host) return null;
  const list = (x) => (Array.isArray(x) ? x : []).map(cleanPlayer).filter(Boolean).slice(0, 20);
  const phase = ["lobby", "play", "end", "gone"].includes(d.phase) ? d.phase : "lobby";
  return { game: d.game, host, lobby: list(d.lobby), players: list(d.players), phase, pub: d.pub && typeof d.pub === "object" ? d.pub : null };
}
function cleanPoll(d) {
  if (!d || typeof d !== "object") return null;
  const q = clean(d.q, 200);
  const opts = (Array.isArray(d.opts) ? d.opts : []).map((o) => clean(o, 80)).filter(Boolean).slice(0, 8);
  return q && opts.length >= 2 ? { q, opts, multi: !!d.multi } : null;
}
function accept(m, extra = {}) {
  if (!isValidMsg(m)) return false;
  const known = messages.get(m.id);
  if (known) {
    // a history copy may carry reactions, votes, edits or a newer game state we missed
    if (m.reactions) mergeReactions(known, m.reactions);
    if (m.votes && known.kind === "poll") mergeVotes(known, m.votes);
    if (m.deleted && !known.deleted) markDeleted(known);
    else if (m.edited && typeof m.text === "string" && !known.deleted) { known.text = clean(m.text, 4000); known.edited = true; known.v++; }
    if (m.kind === "game" && known.kind === "game") {
      const g = cleanGame(m.data, cleanPlayer);
      if (g && (g.moves > known.data.moves || g.players.length > known.data.players.length)) { known.data = g; known.v++; }
    }
    return false;
  }
  const ttlMs = Number(m.ttl) > 0 ? Math.min(Number(m.ttl), 7 * 86400e3) : 0;
  const ts = Math.min(m.ts, Date.now() + 60_000);
  if (ttlMs && ts + ttlMs <= Date.now()) return false;
  let kind = null, data = null;
  if (m.kind === "poll") { data = cleanPoll(m.data); if (!data) return false; kind = "poll"; }
  if (m.kind === "game") { data = cleanGame(m.data, cleanPlayer); if (!data) return false; kind = "game"; }
  if (m.kind === "party") { data = cleanParty(m.data); if (!data) return false; kind = "party"; }
  const text = clean(m.text, 4000);
  if (!text && !extra.file && !kind && !m.deleted) return false;
  const msg = {
    id: m.id, author: clean(m.author, 64), name: clean(m.name, 24) || "Anonimo",
    color: COLORS.includes(m.color) ? m.color : colorFor(m.author),
    text, ts, kind, data, ttl: ttlMs, expires: ttlMs ? ts + ttlMs : 0, edited: !!m.edited,
    replyTo: cleanReply(m.replyTo), reactions: new Map(), votes: new Map(), v: 0, ...extra,
  };
  if (m.reactions) mergeReactions(msg, m.reactions);
  if (kind === "poll" && m.votes) mergeVotes(msg, m.votes);
  if (m.deleted) markDeleted(msg);
  messages.set(m.id, msg);
  return true;
}
function mergeVotes(msg, obj) {
  if (!obj || typeof obj !== "object") return;
  for (const [k, ids] of Object.entries(obj)) {
    const i = Number(k);
    if (!Number.isInteger(i) || i < 0 || i >= msg.data.opts.length || !Array.isArray(ids)) continue;
    const set = msg.votes.get(i) || new Set();
    ids.slice(0, 200).forEach((id) => typeof id === "string" && set.add(id.slice(0, 64)));
    if (set.size) msg.votes.set(i, set);
  }
  msg.v++;
}
function markDeleted(m) {
  if (m.file?.url) URL.revokeObjectURL(m.file.url);
  Object.assign(m, { deleted: true, text: "", file: null, kind: null, data: null, replyTo: null, progress: null });
  m.reactions.clear(); m.votes.clear();
  m.v++;
}
function mergeReactions(msg, obj) {
  if (!msg || msg.sys || !obj || typeof obj !== "object") return;
  for (const [emoji, ids] of Object.entries(obj)) {
    if (!EMOJI.includes(emoji) || !Array.isArray(ids)) continue;
    const set = msg.reactions.get(emoji) || new Set();
    ids.slice(0, 50).forEach((id) => typeof id === "string" && set.add(id.slice(0, 64)));
    if (set.size) msg.reactions.set(emoji, set);
  }
  msg.v++;
}
function serialize(m) {
  const out = { id: m.id, author: m.author, name: m.name, color: m.color, text: m.text, ts: m.ts };
  if (m.replyTo) out.replyTo = m.replyTo;
  if (m.reactions.size) out.reactions = Object.fromEntries([...m.reactions].map(([e, s]) => [e, [...s]]));
  if (m.kind) { out.kind = m.kind; out.data = m.data; }
  if (m.votes.size) out.votes = Object.fromEntries([...m.votes].map(([i, s]) => [i, [...s]]));
  if (m.edited) out.edited = true;
  if (m.deleted) out.deleted = true;
  if (m.ttl) out.ttl = m.ttl;
  return out;
}
function trimHistory() {
  const chat = [...messages.values()].filter((m) => !m.sys).sort((a, b) => a.ts - b.ts);
  while (chat.length > HISTORY_MAX) {
    const old = chat.shift();
    if (old.file?.url) URL.revokeObjectURL(old.file.url);
    messages.delete(old.id);
  }
}

// ---------- rendering ----------
const elCache = new Map(); // id -> {el, key}
let painted = new Set();

const BIG_EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F|\u200D|\s)+$/u;
function buildMsg(m) {
  const wrap = document.createElement("div");
  wrap.dataset.id = m.id;
  wrap.style.setProperty("--c", m.color);
  wrap.style.setProperty("--on", textOn(m.color));
  const who = document.createElement("div");
  who.className = "who"; who.textContent = m.name;
  const bubble = document.createElement("div");
  bubble.className = "bubble";

  if (m.replyTo) {
    const q = document.createElement("span");
    q.className = "quote";
    if (m.replyTo.color) q.style.setProperty("--qc", m.replyTo.color);
    const b = document.createElement("b"); b.textContent = m.replyTo.name;
    const s = document.createElement("span"); s.textContent = m.replyTo.text;
    q.append(b, s);
    q.addEventListener("click", (e) => { e.stopPropagation(); jumpTo(m.replyTo.id); });
    bubble.append(q);
  }

  if (m.deleted) {
    bubble.classList.add("deleted");
    bubble.append("🚫 Messaggio eliminato");
  } else if (m.kind === "poll") {
    renderPoll(bubble, m);
  } else if (m.kind === "game") {
    renderGame(bubble, m);
  } else if (m.kind === "party") {
    try { renderParty(bubble, m, partyCtx(m)); }
    catch (e) { console.warn("party render", e); bubble.append("🎮 Partita in corso"); }
  } else if (m.file?.url && m.file.mime.startsWith("audio/")) {
    bubble.classList.add("media");
    bubble.append(voicePlayer(m));
  } else if (m.file) {
    bubble.classList.add("media");
    if (m.file.url && m.file.mime.startsWith("image/")) {
      const img = document.createElement("img");
      img.src = m.file.url; img.alt = m.file.name;
      if (m.file.w && m.file.h) { img.width = m.file.w; img.height = m.file.h; img.style.height = "auto"; }
      img.addEventListener("click", () => { $("viewer-img").src = m.file.url; $("viewer").showModal(); });
      img.addEventListener("load", () => { if (render.stick) $("log").scrollTop = $("log").scrollHeight; }, { once: true });
      bubble.append(img);
    } else if (m.file.url) {
      const a = document.createElement("a");
      a.className = "file-card"; a.href = m.file.url; a.download = m.file.name;
      a.innerHTML = `<span class="ic"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 12v6M9 15l3 3 3-3"/></svg></span>`;
      const meta = document.createElement("span");
      const b = document.createElement("b"); b.textContent = m.file.name;
      const s = document.createElement("small"); s.textContent = fmtSize(m.file.size);
      meta.append(b, s); a.append(meta);
      bubble.append(a);
    } else {
      const p = document.createElement("div");
      p.className = "pending";
      p.textContent = m.file.mime.startsWith("image/") ? "Arriva una foto…" : m.file.mime.startsWith("audio/") ? "Arriva un vocale…" : `Arriva ${m.file.name}…`;
      bubble.append(p);
    }
    if (m.progress != null && m.progress < 1) {
      const pr = document.createElement("div"); pr.className = "progress";
      const i = document.createElement("i"); i.style.width = `${Math.round(m.progress * 100)}%`;
      pr.append(i); bubble.append(pr);
    }
    if (m.text) { const cap = document.createElement("div"); cap.className = "cap"; linkify(cap, m.text); bubble.append(cap); }
  } else {
    const body = document.createElement("span");
    richText(body, m.text);
    bubble.append(body);
    if (!m.replyTo && BIG_EMOJI.test(m.text) && [...m.text.replace(/\s/g, "")].length <= 8) bubble.classList.add("big-emoji");
    if (m.text.includes("┻━┻")) bubble.classList.add("flipped");
    if (mentionsMe(m)) bubble.classList.add("mentions-me");
    const url = /(https?:\/\/[^\s<]+)/.exec(m.text)?.[1];
    const lp = url && linkPreview(url);
    if (lp) bubble.append(lp);
  }
  const t = document.createElement("span");
  t.className = "t";
  if (m.edited && !m.deleted) { const e = document.createElement("span"); e.className = "edited"; e.textContent = "modificato"; t.append(e); }
  if (m.ttl) { const e = document.createElement("span"); e.className = "ttl"; e.textContent = "⏱"; e.title = "Sparisce da solo"; t.append(e); }
  t.append(fmtTime(m.ts));
  bubble.append(t);
  attachPress(bubble, m.id);

  wrap.append(avatar(m.name, m.color), who, bubble);

  if (m.reactions.size) {
    const r = document.createElement("div");
    r.className = "reacts";
    for (const [emoji, set] of m.reactions) {
      if (!set.size) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = set.size > 1 ? `${emoji} ${set.size}` : emoji;
      b.title = [...set].map(nameOfAuthor).join(", ");
      if (set.has(me.authorId)) b.classList.add("on");
      b.addEventListener("click", () => toggleReaction(m.id, emoji));
      r.append(b);
    }
    wrap.append(r);
  }
  return wrap;
}

function nameOfAuthor(authorId) {
  if (authorId === me.authorId) return "tu";
  for (const m of messages.values()) if (m.author === authorId) return m.name;
  return "qualcuno";
}

function render() {
  const active = document.activeElement;
  const fkey = active?.dataset?.fkey, selStart = active?.selectionStart, selEnd = active?.selectionEnd;
  const log = $("log");
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  const sorted = [...messages.values()].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
  const hasChat = sorted.some((m) => !m.sys);
  $("empty").hidden = hasChat;

  const nodes = [];
  const seen = new Set();
  for (let i = 0; i < sorted.length; i++) {
    const m = sorted[i];
    if (m.sys) {
      if (!hasChat) continue; // join/leave notes would crowd the empty ring
      let entry = elCache.get(m.id);
      if (!entry) {
        const d = document.createElement(m.action ? "button" : "div");
        d.className = "sys" + (m.action ? " clickable" : "");
        if (m.action) { d.type = "button"; d.addEventListener("click", m.action); }
        if (m.color) d.style.setProperty("--c", m.color);
        d.textContent = m.text;
        entry = { el: d, key: "" }; elCache.set(m.id, entry);
      }
      nodes.push(entry.el); seen.add(m.id); continue;
    }
    const prev = sorted[i - 1], next = sorted[i + 1];
    const same = !!prev && !prev.sys && prev.author === m.author && m.ts - prev.ts < 180000;
    const cont = !!next && !next.sys && next.author === m.author && next.ts - m.ts < 180000;
    const mine = m.author === me.authorId;
    const key = `${m.v}|${m.progress ?? ""}|${m.file?.url ? 1 : 0}`;
    let entry = elCache.get(m.id);
    if (!entry || entry.key !== key) {
      entry = { el: buildMsg(m), key };
      elCache.set(m.id, entry);
    }
    entry.el.className = "msg" + (mine ? " mine" : "") + (same ? " same" : "") + (cont ? " cont" : "") + (painted.has(m.id) ? "" : " new");
    nodes.push(entry.el); seen.add(m.id);
  }
  for (const id of [...elCache.keys()]) if (!seen.has(id)) elCache.delete(id);
  painted = seen;

  // keep the empty-state element, swap message nodes in order
  const keep = new Set(nodes);
  log.querySelectorAll(":scope > .msg, :scope > .sys").forEach((n) => { if (!keep.has(n)) n.remove(); });
  let anchor = $("empty");
  for (const n of nodes) { if (anchor.nextSibling !== n) anchor.after(n); anchor = n; }

  render.stick = atBottom || render.forceBottom;
  if (render.stick) log.scrollTop = log.scrollHeight;
  render.forceBottom = false;
  if (fkey) {
    const again = log.querySelector(`[data-fkey="${CSS.escape(fkey)}"]`);
    if (again && again !== document.activeElement) { again.focus({ preventScroll: true }); try { again.setSelectionRange(selStart, selEnd); } catch {} }
  }
  scheduleSave();
}

function jumpTo(id) {
  const entry = elCache.get(id);
  if (!entry) { toast("Il messaggio originale non è più qui"); return; }
  entry.el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
  const b = entry.el.querySelector(".bubble");
  b.classList.add("flash");
  setTimeout(() => b.classList.remove("flash"), 1200);
}

function renderPeople() {
  const everyone = [{ name: me.name, color: me.color, you: true }, ...peers.values()];
  const n = everyone.length;

  const stack = $("people-btn");
  stack.replaceChildren();
  const maxAv = innerWidth <= 400 ? 2 : 3;
  const shown = n > maxAv ? maxAv - 1 : n;
  everyone.slice(0, shown).forEach((p) => stack.append(avatar(p.name, p.color)));
  if (n > shown) { const more = document.createElement("span"); more.className = "av more"; more.textContent = `+${n - shown}`; stack.append(more); }

  const box = $("people");
  box.replaceChildren();
  const owner = roomCode ? splitCode(roomCode).owner : null;
  for (const [peerId, p] of [[null, everyone[0]], ...peers.entries()]) {
    const row = document.createElement("span");
    row.className = "person";
    row.style.setProperty("--c", p.color);
    row.append(avatar(p.name, p.color), p.name);
    const uidOf = p.you ? me.userId : p.userId;
    const isOwner = owner && uidOf === owner;
    const isMod = !isOwner && uidOf && isModUser(uidOf);
    if (isOwner) { const c = document.createElement("span"); c.className = "crown"; c.textContent = "👑"; c.title = "Ha creato la stanza"; row.append(c); }
    if (isMod && !amOwner) { const c = document.createElement("span"); c.className = "badge"; c.textContent = "⭐"; c.title = "Moderatore"; row.append(c); }
    if (p.you) { const s = document.createElement("small"); s.textContent = "tu"; row.append(s); }
    if (amOwner && peerId && !isOwner && p.userId) {
      const st = document.createElement("button");
      st.type = "button"; st.className = "star" + (isMod ? " on" : ""); st.textContent = "⭐";
      st.title = isMod ? `Togli moderatore a ${p.name}` : `Rendi ${p.name} moderatore`;
      st.setAttribute("aria-label", st.title);
      st.addEventListener("click", () => toggleMod(p, isMod));
      row.append(st);
    }
    if (peerId && !isOwner && (amOwner || (amMod() && !isMod))) {
      const k = document.createElement("button");
      k.type = "button"; k.className = "kick"; k.textContent = "✕"; k.title = `Espelli ${p.name}`; k.setAttribute("aria-label", `Espelli ${p.name}`);
      k.addEventListener("click", () => (amOwner ? kick(peerId) : modKick(peerId)));
      row.append(k);
    }
    box.append(row);
  }
  if (amOwner && kicked.size) {
    const label = document.createElement("small"); label.className = "kicked-label"; label.textContent = "Espulsi:";
    box.append(label);
    for (const [uid, name] of kicked) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "person readmit"; b.textContent = `${name} · riammetti`;
      b.addEventListener("click", () => readmit(uid));
      box.append(b);
    }
  }
  const acts = document.createElement("div");
  acts.className = "panel-actions";
  const addBtn = (label, fn, on = false) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "btn" + (on ? " on" : ""); b.textContent = label;
    b.addEventListener("click", fn); acts.append(b);
  };
  if ("Notification" in window) {
    const on = Notification.permission === "granted" && store.get("crocchio:notify") === "1";
    addBtn(on ? "🔔 Notifiche attive" : "🔕 Attiva notifiche", toggleNotifications, on);
  }
  addBtn("📄 Esporta la chat", exportChat);
  const remembering = isRemembering();
  addBtn(remembering ? "💾 Ricordata su questo dispositivo" : "💾 Ricorda su questo dispositivo", toggleRemember, remembering);
  if (roomMax) { const s = document.createElement("small"); s.className = "kicked-label"; s.textContent = `Stanza per massimo ${roomMax} persone`; acts.append(s); }
  box.append(acts);

  drawRing($("room-ring"), everyone);
  updateStatus();
}

function renderTyping() {
  const who = [...typingTimers.keys()].map((id) => peers.get(id)).filter(Boolean);
  const box = $("typing");
  box.replaceChildren();
  if (!who.length) return;
  const names = who.map((p) => p.name);
  const dots = document.createElement("span");
  dots.className = "dots"; dots.style.setProperty("--c", who[0].color);
  dots.innerHTML = "<i></i><i></i><i></i>";
  box.append(dots, names.length === 1 ? `${names[0]} sta scrivendo` : `${names.slice(0, -1).join(", ")} e ${names.at(-1)} stanno scrivendo`);
}

function addSystem(text, color, action) {
  const id = "sys-" + uid();
  messages.set(id, { id, sys: true, text, color, action, ts: Date.now() });
  render();
}

// ---------- connection status ----------
function relaysOpen() {
  try { return Object.values(getRelaySockets()).filter((s) => s.readyState === 1).length; } catch { return 0; }
}

function updateStatus() {
  if (!roomCode) return;
  const n = peers.size + 1;
  const online = navigator.onLine;
  const relays = relaysOpen();
  let text, cls;
  if (!online) { text = "Offline"; cls = "off"; }
  else if (n > 1) { text = `${n} persone`; cls = "ok"; }
  else if (relays === 0) { text = "Collegamento…"; cls = "wait"; }
  else { text = "Solo tu, in attesa"; cls = "ok"; }
  $("room-sub").textContent = text;
  $("st").className = "st " + cls;
  $("offline").hidden = online;

  // the empty state explains what is actually going on
  const waited = Date.now() - joinedAt > 20000;
  $("room-ring").classList.toggle("searching", n === 1 && online);
  let title, body, invite = false;
  if (n > 1) {
    title = n === 2 ? "Siete in due" : `Siete in ${n}`;
    body = "Scrivi il primo messaggio. Chi entra dopo vede la conversazione.";
  } else if (!online) {
    title = "Niente rete";
    body = "Appena torna la connessione rientro da solo nella stanza.";
  } else if (relays === 0 && !waited) {
    title = "Mi sto collegando";
    body = "Cerco la strada per raggiungere gli altri. Ci vuole qualche secondo.";
  } else if (joinedViaLink && waited) {
    title = "Non trovo nessuno";
    body = (roomPw ? "Controlla che la password sia giusta. " : "") +
      "Se chi ti ha invitato è dentro, una delle due reti potrebbe bloccare il collegamento diretto: prova a passare dal Wi-Fi ai dati o viceversa.";
  } else {
    title = "Ci sono posti liberi";
    body = "Manda il link a qualcuno: si apre direttamente questa stanza.";
    invite = true;
  }
  $("empty-title").textContent = title;
  $("empty-text").textContent = body;
  $("share-2").hidden = !invite;
}

// ---------- room ----------
let turnCache = null;
async function turnConfig() {
  if (turnCache) return turnCache;
  let list = Array.isArray(TURN_SERVERS) ? [...TURN_SERVERS] : [];
  if (TURN_CREDENTIALS_URL) {
    try {
      const res = await fetch(TURN_CREDENTIALS_URL);
      const servers = await res.json();
      if (Array.isArray(servers)) {
        list = list.concat(servers.filter((s) => [].concat(s.urls).some((u) => /^turns?:/.test(u))));
      }
    } catch (e) { console.warn("TURN credentials fetch failed", e); }
  }
  turnCache = list;
  return list;
}

async function connect({ create = false } = {}) {
  const turn = await turnConfig();
  const { base, owner } = splitCode(roomCode);
  const config = {
    appId: APP_ID,
    // code + password seal the signaling, so relays only carry encrypted offers
    password: `crocchio:${base}:${roomPw}`,
    maxReceiveBytes: MAX_FILE_BYTES + 1024 * 1024,
  };
  if (turn.length) config.turnConfig = turn;
  if (roomMax) config.maxUsers = roomMax;
  // the creator signs the room: its id gains "~<creator userId>", and only that key can ban
  if (create) config.use = [roles({ selfAsAdmin: true })];
  else if (owner) config.use = [roles()];
  room = joinRoom(config, roomCode);

  const hello = room.makeAction("hello");
  const msg = room.makeAction("msg");
  const hist = room.makeAction("hist");
  const typing = room.makeAction("typing");
  const react = room.makeAction("react");
  const file = room.makeAction("file");
  const themeAction = room.makeAction("theme");
  const kickAction = room.makeAction("kick");
  const withRoles = create || !!owner;
  const modOnly = withRoles ? { roles: ["admin", "mod"] } : undefined;
  const edit = room.makeAction("edit");
  const del = room.makeAction("del");
  const vote = room.makeAction("vote");
  const game = room.makeAction("game");
  const pinA = room.makeAction("pin", modOnly);
  const modkick = withRoles ? room.makeAction("modkick", modOnly) : null;
  const draw = room.makeAction("draw");
  const boardclear = room.makeAction("bclear");
  const boardsnap = room.makeAction("bsnap");
  const pictA = room.makeAction("pict");
  const partyA = room.makeAction("party");
  actions = { hello, msg, hist, typing, react, file, theme: themeAction, kick: kickAction, edit, del, vote, game, pin: pinA, modkick, draw, boardclear, boardsnap, pict: pictA, party: partyA };
  partyA.onMessage((d, { peerId }) => onPartyMessage(d, peerId));

  edit.onMessage((d, { peerId }) => {
    if (!d || typeof d.id !== "string" || typeof d.text !== "string") return;
    const m = messages.get(d.id);
    if (!m || m.deleted || m.kind || m.file || peers.get(peerId)?.authorId !== m.author) return;
    const text = clean(d.text, 4000);
    if (!text) return;
    m.text = text; m.edited = true; m.v++;
    render();
  });
  del.onMessage((d, { peerId }) => {
    const m = d && typeof d.id === "string" && messages.get(d.id);
    if (!m || m.deleted) return;
    if (peers.get(peerId)?.authorId !== m.author && !isModPeer(peerId)) return;
    markDeleted(m);
    if (pin?.id === m.id) setPin(null);
    render();
  });
  vote.onMessage((d) => {
    if (!d || typeof d.id !== "string" || typeof d.author !== "string" || !Number.isInteger(d.opt)) return;
    applyVote(d.id, d.opt, d.author.slice(0, 64), !!d.on);
  });
  game.onMessage((d, { peerId }) => onGameMessage(d, peerId));
  pinA.onMessage((d, { peerId }) => {
    if (!d || typeof d !== "object" || typeof d.ts !== "number") return;
    if (withRoles && !isModPeer(peerId)) return;
    if (pin && d.ts <= pin.ts) return;
    setPin(d.on ? { id: String(d.id).slice(0, 64), name: clean(d.name, 24), text: clean(d.text, 140), ts: d.ts } : { ts: d.ts, off: true });
    const p = peers.get(peerId);
    if (d.on) addSystem(`${p?.name || "Qualcuno"} ha fissato un messaggio 📌`, p?.color, () => jumpTo(d.id));
  });
  modkick?.onMessage((d, { peerId }) => {
    // a moderator asked to remove someone: the owner's browser carries it out
    if (!amOwner || !d || typeof d.userId !== "string" || !isModPeer(peerId)) return;
    const target = [...peers.entries()].find(([, p]) => p.userId === d.userId);
    if (target) kick(target[0], { confirm: false, by: peers.get(peerId)?.name });
  });
  draw.onMessage((c, { peerId }) => {
    const p = peers.get(peerId);
    if (pict && p?.authorId !== pict.drawer) return;
    ensureBoard().addRemote(c);
    if ($("board").hidden && p && Date.now() - (p.drewAt || 0) > 60000) {
      addSystem(`${p.name} sta disegnando sulla lavagna 🖍️`, p.color, openBoard);
    }
    if (p) p.drewAt = Date.now();
  });
  boardclear.onMessage((_, { peerId }) => {
    if (pict && peers.get(peerId)?.authorId !== pict.drawer) return;
    ensureBoard().clear();
  });
  boardsnap.onMessage((list) => { const b = ensureBoard(); if (!b.size) b.load(list); });
  pictA.onMessage((d, { peerId }) => onPictMessage(d, peerId));

  kickAction.onMessage((data, { userId }) => {
    // only trust the announcement if it really comes from the owner
    if (!data || typeof data !== "object" || userId !== splitCode(roomCode).owner) return;
    addSystem(`${clean(data.name, 24) || "Qualcuno"} è stato espulso`, COLORS.includes(data.color) ? data.color : undefined);
  });

  themeAction.onMessage((data, { peerId }) => {
    if (!data || typeof data !== "object" || typeof data.ts !== "number" || !THEMES.some((t) => t.id === data.id)) return;
    if (data.ts <= theme.ts || data.ts > Date.now() + 60_000) return;
    theme = { id: data.id, ts: data.ts };
    applyTheme(theme.id);
    saveRoomTheme();
    if (data.live) {
      const p = peers.get(peerId), t = themeById(theme.id);
      addSystem(`${p?.name || "Qualcuno"} ha scelto il tema ${t.name} ${t.emoji}`, p?.color);
    }
  });

  room.onPeerJoin(({ peerId, userId }) => {
    peerUsers.set(peerId, userId);
    hello.send({ name: me.name, color: me.color, authorId: me.authorId }, { target: peerId }).catch(() => {});
    if (pin && !pin.off) pinA.send({ ...pin, on: true }, { target: peerId }).catch(() => {});
    if (board?.size) boardsnap.send(board.snapshot(), { target: peerId }).catch(() => {});
    if (pict && pict.drawer === me.authorId) pictA.send(pictAnnouncement(), { target: peerId }).catch(() => {});
    if (theme.ts) themeAction.send({ id: theme.id, ts: theme.ts }, { target: peerId }).catch(() => {});
    const chat = [...messages.values()].filter((m) => !m.sys).sort((a, b) => a.ts - b.ts);
    const texts = chat.filter((m) => !m.file).slice(-HISTORY_MAX).map(serialize);
    if (texts.length) hist.send(texts, { target: peerId }).catch(() => {});
    // recent photos and small files too, so a latecomer sees them
    chat.filter((m) => m.file?.blob && m.file.size <= FILE_HISTORY.maxBytes).slice(-FILE_HISTORY.count)
      .forEach((m) => file.send(m.file.blob, { target: peerId, metadata: fileMeta(m) }).catch(() => {}));
    updateStatus();
  });

  room.onPeerLeave(({ peerId }) => {
    const p = peers.get(peerId);
    if (pict && p && pict.drawer === p.authorId) endPict("Chi disegnava è uscito: partita finita.");
    if (p) partyPeerLeft(p);
    peers.delete(peerId);
    stopTyping(peerId);
    renderPeople();
    if (p) addSystem(`${p.name} è uscito`, p.color);
  });

  hello.onMessage((data, { peerId }) => {
    if (!data || typeof data !== "object") return;
    const name = clean(data.name, 24) || "Anonimo";
    const color = COLORS.includes(data.color) ? data.color : colorFor(peerId);
    const isNew = !peers.has(peerId);
    const authorId = typeof data.authorId === "string" ? data.authorId.slice(0, 64) : undefined;
    peers.set(peerId, { ...peers.get(peerId), name, color, authorId, userId: peerUsers.get(peerId) });
    renderPeople();
    if (isNew) {
      for (const id of partyHost.keys()) partySendTo(id, peerId);
      addSystem(`${name} è entrato`, color);
      if (peers.size + 1 === SEATS) { addSystem("Crocchio al completo! 🎉", color); fxBurst(); }
    }
  });

  msg.onMessage((data, { peerId }) => {
    stopTyping(peerId);
    if (accept(data)) {
      const m = messages.get(data.id);
      trimHistory(); render();
      const mentioned = mentionsMe(m);
      notify(m, { force: mentioned });
      if (mentioned && !document.hidden) { toast(`${m.name} ti ha menzionato`); navigator.vibrate?.(30); }
      effectsFor(m);
      checkGuess(m);
    }
  });

  hist.onMessage((data) => {
    if (!Array.isArray(data)) return;
    let changed = false;
    for (const m of data.slice(-HISTORY_MAX)) changed = accept(m) || changed;
    trimHistory(); render.forceBottom = changed; render();
  });

  typing.onMessage((_, { peerId }) => {
    clearTimeout(typingTimers.get(peerId));
    typingTimers.set(peerId, setTimeout(() => stopTyping(peerId), 3500));
    renderTyping();
  });

  react.onMessage((data) => {
    if (!data || typeof data !== "object" || typeof data.id !== "string" || !EMOJI.includes(data.emoji) || typeof data.author !== "string") return;
    applyReaction(data.id, data.emoji, data.author.slice(0, 64), !!data.on);
  });

  file.onReceiveProgress((progress, { peerId, metadata }) => {
    const meta = cleanFileMeta(metadata);
    if (!meta || messages.get(meta.id)?.file?.url) return;
    if (!messages.has(meta.id)) {
      if (!accept(meta, { file: { name: meta.fileName, mime: meta.mime, size: meta.size, w: meta.w, h: meta.h, dur: meta.dur } })) return;
      stopTyping(peerId);
    }
    const m = messages.get(meta.id);
    if (!m.file) return;
    m.progress = progress; m.v++;
    render();
  });

  file.onMessage((data, { metadata }) => {
    const meta = cleanFileMeta(metadata);
    if (!meta) return;
    const blob = data instanceof Blob ? data : new Blob([data], { type: meta.mime });
    if (blob.size > MAX_FILE_BYTES + 1024) return;
    const existing = messages.get(meta.id);
    if (existing?.file?.url || (existing && !existing.file)) return;
    const fileInfo = { name: meta.fileName, mime: meta.mime, size: blob.size, w: meta.w, h: meta.h, dur: meta.dur, blob, url: URL.createObjectURL(blob) };
    if (existing) { existing.file = fileInfo; existing.progress = null; existing.v++; }
    else accept(meta, { file: fileInfo });
    trimHistory(); render();
    notify(messages.get(meta.id));
  });

  room.onError((e) => {
    if (e.code === "banned") onBanned();
    else if (e.code === "room-full") onRoomFull();
    else console.warn("room error", e);
  });
  room.onRoleChange?.(() => renderPeople());

  const self = await room.getSelf();
  me.userId = self.userId;
  amOwner = !!self.isAdmin;
  if (create) roomCode = self.roomId;
}

let bannedShown = false;
async function onBanned() {
  if (bannedShown || !roomCode) return;
  bannedShown = true;
  await leaveRoom();
  await confirmSheet("Sei stato espulso", "Chi ha creato la stanza ti ha fatto uscire.", "Ok", { cancel: false });
  bannedShown = false;
}

function stopTyping(peerId) {
  clearTimeout(typingTimers.get(peerId));
  typingTimers.delete(peerId);
  renderTyping();
}

async function enterRoom(code, pw = "", viaLink = false, create = false, max = 0) {
  me.name = clean($("nick").value, 24);
  if (!me.name) { $("nick").focus(); toast("Prima scegli un nome"); return; }
  if (!("RTCPeerConnection" in window)) { toast("Questo browser non supporta le connessioni dirette (WebRTC)"); return; }
  store.set("crocchio:nick", me.name);
  me.authorId = uid(); // per session, so two tabs in the same browser are two people
  me.color = colorFor(me.authorId);
  document.documentElement.style.setProperty("--me", me.color);
  document.documentElement.style.setProperty("--on-me", textOn(me.color));
  if (new Date().getHours() < 5) $("input").placeholder = "Scrivi qualcosa, nottambulo 🦉";

  roomCode = code; roomPw = pw; joinedViaLink = viaLink; joinedAt = Date.now(); roomMax = max;
  const saved = store.json("crocchio:recent", []).find((r) => r.code === code) || {};
  loadRemembered(code);
  theme = { id: themeById(saved.theme).id, ts: saved.themeTs || 0 };
  $("room-name").textContent = prettyCode(code);
  $("room-lock").innerHTML = pw ? LOCK_ICON : "";
  $("room-lock").hidden = !pw;
  document.title = `${prettyCode(code)} · Crocchio`;
  $("home").hidden = true;
  $("room").hidden = false;
  applyTheme(theme.id);
  renderPeople();
  render();
  clearInterval(statusTimer);
  statusTimer = setInterval(() => { updateStatus(); watchdog(); }, 2000);

  try { await connect({ create }); }
  catch (err) { console.error(err); toast("Non riesco ad aprire la stanza"); }
  rememberRoom(roomCode, !!pw);
  history.replaceState(null, "", hashFor(roomCode, !!pw));
  updateSendButton();
  if (create && amOwner) toast("La stanza è tua 👑 puoi espellere dal pannello delle persone");
  seasonal();
  renderPeople();
  updateStatus();
  if (!isTouch()) setTimeout(() => $("input").focus(), 50);
}

// Rejoin without losing the conversation: after the phone sleeps or the network drops.
async function rejoin(reason) {
  if (!roomCode || rejoining) return;
  rejoining = true;
  try {
    const old = room; room = null; actions = null;
    try { await old?.leave(); } catch {}
    peers.clear(); typingTimers.forEach(clearTimeout); typingTimers.clear();
    renderTyping(); renderPeople();
    await connect();
    console.info("rejoined:", reason);
  } catch (e) { console.warn("rejoin failed", e); }
  finally { rejoining = false; updateStatus(); }
}

let aloneSince = 0;
function watchdog() {
  if (!room || !navigator.onLine) return;
  if (peers.size > 0) { aloneSince = 0; return; }
  aloneSince ||= Date.now();
  // alone with every relay closed for a while: the sockets are dead, start over
  if (relaysOpen() === 0 && Date.now() - aloneSince > 25000) { aloneSince = Date.now(); rejoin("relays down"); }
}

async function leaveRoom() {
  clearInterval(statusTimer);
  try { await room?.leave(); } catch {}
  room = null; actions = null; roomCode = ""; roomPw = "";
  theme = { id: "classico", ts: 0 };
  applyTheme("classico");
  amOwner = false; kicked.clear(); peerUsers.clear();
  clearTimeout(saveTimer); roomMax = 0; setPin(null); endPict(); stopRecording(true); setTtl(0);
  board?.clear(); $("board").hidden = true; hidePlusMenu();
  for (const hs of partyHost.values()) clearTimeout(hs?.timer);
  partyHost.clear(); partyViews.clear(); partyDrafts.clear(); partySel.clear();
  peers.clear();
  for (const m of messages.values()) if (m.file?.url) URL.revokeObjectURL(m.file.url);
  messages.clear(); elCache.clear();
  typingTimers.forEach(clearTimeout); typingTimers.clear();
  clearReply(); hideActions();
  render(); renderTyping();
  history.replaceState(null, "", location.pathname);
  document.title = "Crocchio";
  $("room").hidden = true;
  $("home").hidden = false;
  $("people").hidden = true;
  $("people-btn").setAttribute("aria-expanded", "false");
  document.documentElement.style.removeProperty("--me");
  document.documentElement.style.removeProperty("--on-me");
  $("pw-wrap").hidden = true; $("pw-new").value = ""; $("pw-toggle").textContent = "Proteggi con una password";
  renderRecent();
}

// ---------- sending ----------
function currentReply() {
  return replyTo ? { id: replyTo.id, name: replyTo.name, text: snippet(replyTo).slice(0, 140), color: replyTo.color } : undefined;
}

const withArg = (arg, text) => [arg, text].filter(Boolean).join(" ");
const everyoneNames = () => [me.name, ...[...peers.values()].map((p) => p.name)];
// a string is sent to the room; a function runs only here
const COMMANDS = {
  "/shrug": (a) => withArg(a, "¯\\_(ツ)_/¯"),
  "/flip": (a) => withArg(a, "(╯°□°)╯︵ ┻━┻"),
  "/unflip": (a) => withArg(a, "┬─┬ノ( º _ ºノ)"),
  "/dado": () => `🎲 Ho tirato un dado: ${1 + Math.floor(Math.random() * 6)}`,
  "/moneta": () => `🪙 ${Math.random() < .5 ? "Testa" : "Croce"}!`,
  "/confetti": (a) => withArg(a, "🎉"),
  "/pizza": () => "🍕🍕🍕",
  "/8ball": (a) => (a ? `🎱 «${a}» → ${rand(EIGHTBALL)}` : () => toast("Fai una domanda: /8ball Domani piove?")),
  "/chi": (a) => `👉 ${a ? `Chi ${a.replace(/\?*$/, "")}? ` : "Il prescelto è… "}${rand(everyoneNames())}!`,
  "/squadre": (a) => {
    const n = Math.min(4, Math.max(2, Number(a) || 2));
    const names = shuffle(everyoneNames());
    if (names.length < n) return () => toast("Servono più persone nella stanza");
    const icons = ["🔴", "🔵", "🟢", "🟡"];
    return `⚽ Squadre: ${Array.from({ length: n }, (_, i) => `${icons[i]} ${names.filter((_, j) => j % n === i).join(", ")}`).join(" · ")}`;
  },
  "/barrel": () => () => { const l = $("log"); l.classList.remove("barrel"); void l.offsetWidth; l.classList.add("barrel"); },
  "/matrix": () => matrixRain,
  "/sudo": () => () => toast("Bel tentativo 😏 qui nessuno è root"),
  "/giochi": () => openGames,
};
const COMMAND_HINT = "Prova /sondaggio, /giochi, /chi, /squadre, /8ball, /dado, /moneta, /flip o /confetti";

function sendMessage() {
  let text = clean($("input").value, 4000);
  if (!text || !actions) return;
  if (editing) { finishEdit(text); return; }
  if (/^\/sondaggio\b/i.test(text)) {
    // "/sondaggio Pizza o sushi? Pizza, Sushi"
    const body = text.replace(/^\/sondaggio\s*/i, "");
    const qi = body.indexOf("?");
    const [q, rest = ""] = qi >= 0 ? [body.slice(0, qi + 1), body.slice(qi + 1)] : body.split("|", 2);
    const opts = rest.split(/[,|]/).map((o) => o.trim()).filter(Boolean);
    if (q && opts.length >= 2) { sendSpecial("poll", { q: q.trim(), opts, multi: false }); clearComposer(); }
    else openPollDialog((q || "").trim());
    return;
  }
  if (text.startsWith("/")) {
    const [cmd, ...rest] = text.split(/\s+/);
    const fn = COMMANDS[cmd.toLowerCase()];
    if (!fn) { toast(COMMAND_HINT); return; }
    const out = fn(rest.join(" "));
    if (typeof out === "function") { clearComposer(); out(); return; }
    text = out;
  }
  const m = { id: uid(), author: me.authorId, name: me.name, color: me.color, text, ts: Date.now() };
  const r = currentReply(); if (r) m.replyTo = r;
  if (ttl) m.ttl = ttl;
  accept(m);
  trimHistory();
  render.forceBottom = true;
  render();
  actions.msg.send(m).catch(() => {});
  clearComposer();
  effectsFor(messages.get(m.id));
  const sb = $("send"); sb.classList.remove("fire"); void sb.offsetWidth; sb.classList.add("fire");
}

function fileMeta(m) {
  const meta = { id: m.id, author: m.author, name: m.name, color: m.color, text: m.text, ts: m.ts, fileName: m.file.name, mime: m.file.mime, size: m.file.size };
  if (m.file.w) { meta.w = m.file.w; meta.h = m.file.h; }
  if (m.file.dur) meta.dur = m.file.dur;
  if (m.ttl) meta.ttl = m.ttl;
  if (m.replyTo) meta.replyTo = m.replyTo;
  return meta;
}
function cleanFileMeta(meta) {
  if (!isValidMsg(meta) || typeof meta.fileName !== "string" || typeof meta.mime !== "string") return null;
  const mime = /^[\w.+-]+\/[\w.+-]+$/.test(meta.mime) ? meta.mime : "application/octet-stream";
  return {
    ...meta, fileName: clean(meta.fileName, 120) || "file", mime,
    size: Math.max(0, Number(meta.size) || 0),
    w: Number.isFinite(meta.w) ? Math.min(meta.w, 8000) : undefined,
    h: Number.isFinite(meta.h) ? Math.min(meta.h, 8000) : undefined,
    dur: Number.isFinite(meta.dur) ? Math.min(meta.dur, 600) : undefined,
  };
}

// Photos get resized to something sensible before they leave the phone.
async function prepareFile(f) {
  if (/^image\/(jpeg|png|webp|heic|heif)$/.test(f.type)) {
    try {
      const bmp = await createImageBitmap(f);
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
      if (scale < 1 || f.size > 600 * 1024 || /hei[cf]/.test(f.type)) {
        const c = document.createElement("canvas"); c.width = w; c.height = h;
        c.getContext("2d").drawImage(bmp, 0, 0, w, h);
        const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", .82));
        if (blob) return { blob, name: (f.name || "foto").replace(/\.\w+$/, "") + ".jpg", mime: "image/jpeg", w, h };
      }
      return { blob: f, name: f.name || "foto", mime: f.type, w: bmp.width, h: bmp.height };
    } catch { /* not decodable here: send as a plain file */ }
  }
  return { blob: f, name: f.name || "file", mime: f.type || "application/octet-stream" };
}

async function sendFiles(list, { dur } = {}) {
  if (!actions) return;
  for (const f of list) {
    const p = /^audio\//.test(f.type) ? { blob: f, name: f.name || "vocale", mime: f.type } : await prepareFile(f);
    if (p.blob.size > MAX_FILE_BYTES) { toast(`${f.name} supera ${fmtSize(MAX_FILE_BYTES)}`); continue; }
    const caption = list.length === 1 ? clean($("input").value, 4000) : "";
    const m = { id: uid(), author: me.authorId, name: me.name, color: me.color, text: caption, ts: Date.now() };
    const r = currentReply(); if (r) m.replyTo = r;
    if (ttl) m.ttl = ttl;
    const fileInfo = { name: p.name, mime: p.mime, size: p.blob.size, w: p.w, h: p.h, dur, blob: p.blob, url: URL.createObjectURL(p.blob) };
    accept(m, { file: fileInfo, progress: peers.size ? 0 : null });
    const msg = messages.get(m.id);
    if (caption) clearComposer();
    clearReply();
    trimHistory(); render.forceBottom = true; render();
    if (!peers.size) continue;
    actions.file.send(p.blob, {
      metadata: fileMeta(msg),
      onProgress: (progress) => { msg.progress = progress; msg.v++; render(); },
    }).then(() => { msg.progress = null; msg.v++; render(); })
      .catch(() => { msg.progress = null; msg.v++; render(); toast("Il file non è arrivato a tutti"); });
  }
}

// ---------- reactions & replies ----------
function applyReaction(id, emoji, author, on) {
  const m = messages.get(id);
  if (!m || m.sys) return;
  const set = m.reactions.get(emoji) || new Set();
  on ? set.add(author) : set.delete(author);
  set.size ? m.reactions.set(emoji, set) : m.reactions.delete(emoji);
  m.v++;
  render();
}
function toggleReaction(id, emoji) {
  const m = messages.get(id);
  if (!m) return;
  const on = !m.reactions.get(emoji)?.has(me.authorId);
  applyReaction(id, emoji, me.authorId, on);
  if (on) fxBurst({ kind: "float", emoji, x: lastPointer.x, y: lastPointer.y, n: 7 });
  actions?.react.send({ id, emoji, on, author: me.authorId }).catch(() => {});
}
function startReply(id) {
  const m = messages.get(id);
  if (!m) return;
  if (editing) cancelEdit();
  replyTo = m;
  $("reply-bar").style.setProperty("--qc", m.color);
  $("reply-name").textContent = m.author === me.authorId ? "Rispondi a te" : `Rispondi a ${m.name}`;
  $("reply-text").textContent = snippet(m);
  $("reply-bar").hidden = false;
  $("input").focus();
}
function clearReply() {
  if (editing) { cancelEdit(); return; }
  replyTo = null; $("reply-bar").hidden = true;
}

// long press (touch), right click or double click opens the action bar
function attachPress(bubble, id) {
  let timer = null, sx = 0, sy = 0;
  bubble.addEventListener("touchstart", (e) => {
    const t = e.touches[0]; sx = t.clientX; sy = t.clientY;
    timer = setTimeout(() => { timer = null; navigator.vibrate?.(10); showActions(id, bubble); }, 420);
  }, { passive: true });
  bubble.addEventListener("touchmove", (e) => {
    const t = e.touches[0];
    if (timer && Math.hypot(t.clientX - sx, t.clientY - sy) > 10) { clearTimeout(timer); timer = null; }
  }, { passive: true });
  bubble.addEventListener("touchend", () => { clearTimeout(timer); timer = null; });
  bubble.addEventListener("contextmenu", (e) => { e.preventDefault(); showActions(id, bubble); });
  bubble.addEventListener("dblclick", (e) => { if (!isTouch()) { e.preventDefault(); showActions(id, bubble); } });
}

function showActions(id, bubble) {
  const m = messages.get(id);
  if (!m) return;
  const bar = $("actions");
  bar.replaceChildren();
  if (m.deleted) return;
  for (const e of EMOJI) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = e; b.setAttribute("aria-label", `Reagisci con ${e}`);
    if (m.reactions.get(e)?.has(me.authorId)) b.classList.add("on");
    b.addEventListener("click", () => { toggleReaction(id, e); hideActions(); });
    bar.append(b);
  }
  const sep = document.createElement("span"); sep.className = "sep"; bar.append(sep);
  const reply = document.createElement("button");
  reply.type = "button"; reply.className = "txt"; reply.textContent = "Rispondi";
  reply.addEventListener("click", () => { hideActions(); startReply(id); });
  bar.append(reply);
  const txtBtn = (label, fn) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "txt"; b.textContent = label;
    b.addEventListener("click", () => { hideActions(); fn(); });
    bar.append(b);
  };
  const mine = m.author === me.authorId;
  if (mine && !m.kind && !m.file && m.text) txtBtn("Modifica", () => startEdit(id));
  if (canPin()) txtBtn(pin?.id === id ? "Sblocca" : "Fissa", () => (pin?.id === id ? unpinMessage() : pinMessage(m)));
  if (mine || canModerate()) txtBtn("Elimina", () => deleteMessage(id));
  if (m.text && !mine) {
    const copy = document.createElement("button");
    copy.type = "button"; copy.className = "txt"; copy.textContent = "Copia";
    copy.addEventListener("click", async () => {
      hideActions();
      try { await navigator.clipboard.writeText(m.text); toast("Testo copiato"); } catch { toast("Non riesco a copiare"); }
    });
    bar.append(copy);
  }
  bar.hidden = false;
  const r = bubble.getBoundingClientRect(), w = bar.offsetWidth, h = bar.offsetHeight;
  const x = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - 8));
  let y = r.top - h - 8;
  if (y < 70) y = Math.min(r.bottom + 8, innerHeight - h - 8);
  bar.style.left = `${x}px`; bar.style.top = `${y}px`;
}
function hideActions() { $("actions").hidden = true; }

// ---------- owner: kick & readmit ----------
async function kick(peerId, { confirm = true, by = "" } = {}) {
  const p = peers.get(peerId);
  if (!p || !amOwner) return;
  const ok = !confirm || await confirmSheet(`Espellere ${p.name}?`, "Verrà disconnesso subito e non potrà rientrare da questo dispositivo. Da una finestra in incognito potrebbe riuscirci: per una stanza davvero chiusa creane una nuova con la password.", "Espelli");
  if (!ok) return;
  try {
    await room.ban(p.userId || peerId, { reason: "espulso" });
    kicked.set(p.userId || peerId, p.name);
    actions?.kick.send({ name: p.name, color: p.color }).catch(() => {});
    addSystem(by ? `${by} ha espulso ${p.name}` : `Hai espulso ${p.name}`, p.color);
    renderPeople();
  } catch (e) { console.warn(e); toast("Non sono riuscito a espellerlo"); }
}
async function readmit(userId) {
  try {
    await room.unban(userId);
    const name = kicked.get(userId);
    kicked.delete(userId);
    toast(`${name} può rientrare`);
    renderPeople();
  } catch (e) { console.warn(e); toast("Non sono riuscito a riammetterlo"); }
}

function confirmSheet(title, text, okLabel, { cancel = true } = {}) {
  return new Promise((resolve) => {
    const d = $("confirm");
    $("confirm-title").textContent = title;
    $("confirm-text").textContent = text;
    $("confirm-yes").textContent = okLabel;
    $("confirm-yes").classList.toggle("danger", cancel);
    $("confirm-no").hidden = !cancel;
    const done = (v) => { d.close(); resolve(v); };
    $("confirm-yes").onclick = () => done(true);
    $("confirm-no").onclick = () => done(false);
    d.oncancel = () => resolve(false);
    d.showModal();
  });
}

// ---------- notifications ----------
let unread = 0;
async function toggleNotifications() {
  if (Notification.permission === "denied") { toast("Le notifiche sono bloccate nelle impostazioni del browser"); return; }
  if (store.get("crocchio:notify") === "1" && Notification.permission === "granted") {
    store.set("crocchio:notify", "0"); toast("Notifiche disattivate"); renderPeople(); return;
  }
  const perm = await Notification.requestPermission();
  if (perm === "granted") { store.set("crocchio:notify", "1"); toast("Notifiche attivate"); }
  else toast("Notifiche non attivate");
  renderPeople();
}
async function notify(m, { force = false } = {}) {
  if (!m || !document.hidden) return;
  unread++;
  document.title = `(${force ? "@" : unread}) ${prettyCode(roomCode)} · Crocchio`;
  // a mention notifies even when room notifications are off, as long as the browser allows it
  if (!("Notification" in window) || Notification.permission !== "granted" || (!force && store.get("crocchio:notify") !== "1")) return;
  const opts = { body: snippet(m).slice(0, 140), tag: roomCode, renotify: true, icon: "icons/icon-192.png", data: { url: roomUrl(roomCode, !!roomPw) } };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) await reg.showNotification(m.name, opts);
    else new Notification(m.name, opts);
  } catch (e) { console.warn("notification failed", e); }
}

// ---------- invite ----------
function openInvite() {
  const url = roomUrl(roomCode, !!roomPw);
  const qr = qrcode(0, "M");
  qr.addData(url); qr.make();
  $("qr").innerHTML = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  $("invite-url").textContent = url;
  $("invite-lock").hidden = !roomPw;
  const canShare = !!navigator.share;
  $("invite-share").hidden = !canShare;
  $("invite-btns").style.gridTemplateColumns = canShare ? "1fr 1fr" : "1fr";
  $("invite").showModal();
}

// ---------- room themes ----------
const THEMES = [
  { id: "classico", name: "Classico", emoji: "⚪" },
  { id: "tramonto", name: "Tramonto", emoji: "🌅" },
  { id: "mare", name: "Mare", emoji: "🌊", ambient: "bubbles" },
  { id: "notte", name: "Notte", emoji: "🌙", ambient: "stars" },
  { id: "bosco", name: "Bosco", emoji: "🌿", ambient: "leaves" },
  { id: "pizzeria", name: "Pizzeria", emoji: "🍕" },
  { id: "neve", name: "Neve", emoji: "❄️", ambient: "snow" },
  { id: "disco", name: "Disco", emoji: "🪩", ambient: "sparkles" },
  { id: "natale", name: "Natale", emoji: "🎄", ambient: "xmas" },
  { id: "spazio", name: "Spazio", emoji: "🚀", ambient: "space" },
  { id: "sakura", name: "Sakura", emoji: "🌸", ambient: "petals" },
  { id: "retro", name: "Retro", emoji: "👾", ambient: "pixels", font: "VT323" },
  { id: "quaderno", name: "Quaderno", emoji: "📓", font: "Caveat:wght@500;700" },
  { id: "aurora", name: "Aurora", emoji: "🌌", ambient: "aurora" },
  { id: "unicorno", name: "Unicorno", emoji: "🦄", ambient: "unicorn", secret: true },
];
const unicornUnlocked = () => store.get("crocchio:unicorn") === "1";
const loadedFonts = new Set();
function loadFont(spec) {
  if (!spec || loadedFonts.has(spec)) return;
  loadedFonts.add(spec);
  const l = document.createElement("link");
  l.rel = "stylesheet"; l.href = `https://fonts.googleapis.com/css2?family=${spec.replace(/ /g, "+")}&display=swap`;
  document.head.append(l);
}
const themeById = (id) => THEMES.find((t) => t.id === id) || THEMES[0];
let theme = { id: "classico", ts: 0 };
const defaultThemeColors = [...document.querySelectorAll('meta[name="theme-color"]')].map((m) => m.content);

function applyTheme(id) {
  const t = themeById(id);
  if (t.id === "classico" || !roomCode) delete document.body.dataset.theme;
  else { document.body.dataset.theme = t.id; loadFont(t.font); }
  buildAmbient(roomCode ? t.ambient : null);
  const wall = getComputedStyle(document.body).getPropertyValue("--wall").trim();
  document.querySelectorAll('meta[name="theme-color"]').forEach((m, i) => { m.content = roomCode && t.id !== "classico" ? wall : defaultThemeColors[i]; });
  document.querySelectorAll("#themes-grid .swatch").forEach((b) => b.classList.toggle("on", b.dataset.theme === t.id));
}

function buildAmbient(kind) {
  const box = $("ambient");
  box.replaceChildren();
  if (!kind || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const r = (a, b) => a + Math.random() * (b - a);
  if (kind === "xmas") {
    // a string of lights across the top, plus snow
    const wire = document.createElement("span"); wire.className = "wire"; box.append(wire);
    const n = Math.max(8, Math.round(innerWidth / 44));
    for (let i = 0; i < n; i++) {
      const b = document.createElement("span"); b.className = "bulb";
      b.style.setProperty("--x", `${(i + .5) * (100 / n)}vw`); b.style.setProperty("--c", ["#ff4d4f", "#ffb21e", "#12c27e", "#3a86ff"][i % 4]);
      b.style.setProperty("--d", `${r(1.2, 2.4)}s`); b.style.setProperty("--delay", `${-r(0, 2)}s`); b.style.setProperty("--o", 1);
      b.style.top = `${8 + Math.sin(i / n * Math.PI) * 14}px`;
      box.append(b);
    }
    kind = "snow";
  }
  if (kind === "space") {
    for (let i = 0; i < 4; i++) {
      const p = document.createElement("span"); p.className = "planet"; p.textContent = ["🪐", "🌍", "🌕", "☄️"][i];
      p.style.setProperty("--x", `${r(5, 85)}vw`); p.style.setProperty("--y", `${r(5, 80)}vh`); p.style.setProperty("--s", `${r(22, 44)}px`);
      p.style.setProperty("--o", .8); p.style.setProperty("--d", `${r(20, 40)}s`); p.style.setProperty("--delay", `${-r(0, 20)}s`); p.style.setProperty("--drift", `${r(-10, 10)}vw`);
      box.append(p);
    }
    const rk = document.createElement("span"); rk.className = "rocket"; rk.textContent = "🚀"; box.append(rk);
    kind = "stars";
  }
  if (kind === "aurora") {
    ["#12c27e", "#10b5d1", "#8f5cff"].forEach((c, i) => {
      const b = document.createElement("span"); b.className = "blob";
      b.style.setProperty("--c", c); b.style.setProperty("--x", `${-20 + i * 30}vw`); b.style.setProperty("--y", `${-30 + i * 10}vh`);
      b.style.setProperty("--d", `${14 + i * 5}s`); b.style.setProperty("--delay", `${-i * 4}s`); b.style.setProperty("--drift", `${20 - i * 15}vw`);
      box.append(b);
    });
    kind = "stars";
  }
  const counts = { snow: 40, leaves: 14, bubbles: 22, stars: 60, sparkles: 34, petals: 26, pixels: 24, unicorn: 36 };
  for (let i = 0; i < counts[kind]; i++) {
    const sp = document.createElement("span");
    const st = sp.style;
    st.setProperty("--x", `${r(-5, 100)}vw`);
    st.setProperty("--delay", `${-r(0, 20)}s`);
    st.setProperty("--drift", `${r(-15, 15)}vw`);
    if (kind === "snow") { sp.className = "snow"; sp.textContent = Math.random() < .5 ? "❄" : "•"; st.setProperty("--s", `${r(8, 20)}px`); st.setProperty("--o", r(.4, .9)); st.setProperty("--d", `${r(9, 18)}s`); st.setProperty("--r", `${r(-180, 180)}deg`); }
    if (kind === "leaves") { sp.className = "leaf"; sp.textContent = rand(["🍃", "🍃", "🍂", "🌿"]); st.setProperty("--s", `${r(14, 24)}px`); st.setProperty("--o", r(.5, .85)); st.setProperty("--d", `${r(12, 22)}s`); st.setProperty("--r", `${r(-360, 360)}deg`); }
    if (kind === "bubbles") { sp.className = "bubble-a"; st.setProperty("--s", `${r(6, 26)}px`); st.setProperty("--o", r(.5, .9)); st.setProperty("--d", `${r(10, 20)}s`); }
    if (kind === "stars") { sp.className = "star"; st.setProperty("--y", `${r(0, 100)}vh`); st.setProperty("--s", `${r(1.5, 3.2)}px`); st.setProperty("--o", r(.5, 1)); st.setProperty("--d", `${r(2, 6)}s`); }
    if (kind === "sparkles") { sp.className = "spark"; sp.textContent = "✦"; st.setProperty("--y", `${r(0, 100)}vh`); st.setProperty("--c", rand(COLORS)); st.setProperty("--s", `${r(8, 18)}px`); st.setProperty("--o", r(.5, 1)); st.setProperty("--d", `${r(1.5, 4)}s`); }
    if (kind === "petals") { sp.className = "petal"; sp.textContent = rand(["🌸", "🌸", "💮"]); st.setProperty("--s", `${r(12, 22)}px`); st.setProperty("--o", r(.6, .95)); st.setProperty("--d", `${r(10, 20)}s`); st.setProperty("--r", `${r(-540, 540)}deg`); }
    if (kind === "pixels") { sp.className = "pixel"; st.setProperty("--c", rand(["#ff4fa3", "#10b5d1", "#ffb21e", "#12c27e"])); st.setProperty("--s", `${Math.round(r(3, 7)) * 2}px`); st.setProperty("--o", r(.5, .9)); st.setProperty("--d", `${r(8, 18)}s`); }
    if (kind === "unicorn") {
      if (i % 9 === 0) { sp.className = "petal"; sp.textContent = rand(["🦄", "🌈", "⭐"]); st.setProperty("--s", `${r(18, 28)}px`); st.setProperty("--o", .9); st.setProperty("--d", `${r(12, 22)}s`); st.setProperty("--r", `${r(-90, 90)}deg`); }
      else { sp.className = "spark"; sp.textContent = "✦"; st.setProperty("--y", `${r(0, 100)}vh`); st.setProperty("--c", rand(["#ff8ad8", "#b18cff", "#7cc8ff", "#7dffb8", "#ffe27a"])); st.setProperty("--s", `${r(8, 18)}px`); st.setProperty("--o", r(.5, 1)); st.setProperty("--d", `${r(1.5, 4)}s`); }
    }
    box.append(sp);
  }
  if (kind === "stars") { const sh = document.createElement("span"); sh.className = "shooting"; box.append(sh); }
  // planets and blobs are positioned from --y like stars
  box.querySelectorAll(".planet, .blob").forEach((e) => { e.style.top = e.style.getPropertyValue("--y"); });
}

function buildThemePicker() {
  const grid = $("themes-grid");
  const list = THEMES.filter((t) => !t.secret || unicornUnlocked());
  const surprise = document.createElement("button");
  surprise.type = "button"; surprise.className = "swatch"; surprise.dataset.theme = "classico";
  surprise.innerHTML = `<span class="e">🎲</span>`; surprise.append("A caso");
  surprise.addEventListener("click", () => { const pool = list.filter((t) => t.id !== theme.id); setTheme(rand(pool).id); $("themes").close(); });
  grid.replaceChildren(...list.map((t) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "swatch"; b.dataset.theme = t.id;
    b.innerHTML = `<span class="e"></span><span class="mini"></span>`;
    b.querySelector(".e").textContent = t.emoji;
    b.append(t.name);
    b.addEventListener("click", () => { setTheme(t.id); $("themes").close(); });
    return b;
  }), surprise);
}

function setTheme(id) {
  if (id === theme.id) return;
  theme = { id, ts: Date.now() };
  applyTheme(id);
  saveRoomTheme();
  const t = themeById(id);
  addSystem(`Hai scelto il tema ${t.name} ${t.emoji}`, me.color);
  actions?.theme.send({ id, ts: theme.ts, live: true }).catch(() => {});
}

function saveRoomTheme() {
  const list = store.json("crocchio:recent", []);
  const r = list.find((x) => x.code === roomCode);
  if (r) { r.theme = theme.id; r.themeTs = theme.ts; store.set("crocchio:recent", JSON.stringify(list)); }
}

// ---------- effects ----------
const fx = { ctx: null, parts: [], running: false };
const lastPointer = { x: innerWidth / 2, y: innerHeight / 2 };
addEventListener("pointerdown", (e) => { lastPointer.x = e.clientX; lastPointer.y = e.clientY; }, true);

function fxBurst({ kind = "confetti", x = innerWidth / 2, y = innerHeight * .35, n = 140, emoji = null, colors = COLORS } = {}) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const c = $("fx");
  if (!fx.running) {
    const dpr = devicePixelRatio || 1;
    c.width = innerWidth * dpr; c.height = innerHeight * dpr;
    fx.ctx = c.getContext("2d"); fx.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  for (let i = 0; i < n; i++) {
    if (kind === "rain") {
      fx.parts.push({ x: Math.random() * innerWidth, y: -30 - Math.random() * innerHeight * .7, vx: (Math.random() - .5) * .8, vy: 2 + Math.random() * 3, g: .04, rot: Math.random() * 6, vr: (Math.random() - .5) * .08, emoji, size: 24 + Math.random() * 18, life: 500 });
    } else if (kind === "float") {
      fx.parts.push({ x: x + (Math.random() - .5) * 30, y, vx: (Math.random() - .5) * 1.6, vy: -2 - Math.random() * 2.5, g: .02, rot: (Math.random() - .5) * .5, vr: (Math.random() - .5) * .04, emoji, size: 18 + Math.random() * 14, life: 70 });
    } else {
      const a = -Math.PI / 2 + (Math.random() - .5) * 2.4, s = 6 + Math.random() * 10;
      fx.parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, g: .28, drag: .985, rot: Math.random() * 6, vr: (Math.random() - .5) * .4, color: rand(colors), w: 7 + Math.random() * 7, h: 4 + Math.random() * 5, life: 240 });
    }
  }
  if (!fx.running) { fx.running = true; requestAnimationFrame(fxTick); }
}
function fxTick() {
  const ctx = fx.ctx;
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  fx.parts = fx.parts.filter((p) => {
    if (p.drag) { p.vx *= p.drag; }
    p.vy += p.g; p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life--;
    if (p.life <= 0 || p.y > innerHeight + 80) return false;
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
    ctx.globalAlpha = Math.min(1, p.life / 25);
    if (p.emoji) { ctx.font = `${p.size}px system-ui, "Apple Color Emoji", "Segoe UI Emoji", sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(p.emoji, 0, 0); }
    else { ctx.fillStyle = p.color; ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); }
    ctx.restore();
    return true;
  });
  if (fx.parts.length) requestAnimationFrame(fxTick);
  else { fx.running = false; ctx.clearRect(0, 0, innerWidth, innerHeight); }
}

// some messages come with a little show, for everyone in the room
function effectsFor(m) {
  if (!m || m.sys || !m.text) return;
  const t = m.text.toLowerCase();
  const only = (chars) => new RegExp(`^(?:(?:${chars})\\s*)+$`, "u").test(m.text.trim());
  if (/🎉|🥳|\bauguri\b|buon compleanno/u.test(t)) { fxBurst({ x: innerWidth * .3 }); fxBurst({ x: innerWidth * .7 }); }
  else if (only("🍕")) fxBurst({ kind: "rain", emoji: "🍕", n: 40 });
  else if (only("❤️|❤|😍|🥰|💕")) fxBurst({ kind: "rain", emoji: "❤️", n: 40 });
  else if (only("☕")) fxBurst({ kind: "rain", emoji: "☕", n: 30 });
  else if (only("❄️|⛄|☃️")) fxBurst({ kind: "rain", emoji: "❄️", n: 60 });
  else if (only("🌈|✨")) fxBurst({ kind: "rain", emoji: "✨", n: 50 });
  else if (only("🦄")) fxBurst({ kind: "rain", emoji: "🦄", n: 30 });
  if (/\bforza roma\b|\bdaje roma\b/.test(t)) { fxBurst({ x: innerWidth * .3, colors: ["#8e1f2f", "#f0bc42"] }); fxBurst({ x: innerWidth * .7, colors: ["#8e1f2f", "#f0bc42"] }); }
  if (/\bforza lazio\b/.test(t)) { fxBurst({ x: innerWidth * .3, colors: ["#87d8f7", "#ffffff", "#1d3d6b"] }); fxBurst({ x: innerWidth * .7, colors: ["#87d8f7", "#ffffff", "#1d3d6b"] }); }
  if (/^(buona ?notte|notte notte)\b/.test(t)) { for (const e of ["🌙", "⭐", "✨", "💤"]) fxBurst({ kind: "float", emoji: e, x: innerWidth * (.2 + Math.random() * .6), y: innerHeight * .8, n: 3 }); }
  if (/@crocchio\b/.test(t)) setTimeout(() => addSystem(rand(["👋 Ciao! Sono il crocchio. Non un bot… credo.", "🤖 Bip bop. Scherzo, sono solo una pagina web.", "🫶 Vi voglio bene, tutti in cerchio.", "🔮 Ti dirò un segreto: prova ↑↑↓↓←→←→BA dentro una stanza."])), 600);
}

// green code rain, only on this screen
function matrixRain() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || $("matrix")) return;
  const c = document.createElement("canvas"); c.id = "matrix"; document.body.append(c);
  const dpr = devicePixelRatio || 1; c.width = innerWidth * dpr; c.height = innerHeight * dpr;
  const ctx = c.getContext("2d"); ctx.scale(dpr, dpr);
  const size = 16, cols = Math.ceil(innerWidth / size), drops = Array.from({ length: cols }, () => Math.random() * -40);
  const chars = "アイウエオカキクケコサシスセソタチツテト0123456789CROCCHIO";
  const end = Date.now() + 5000;
  (function frame() {
    ctx.fillStyle = "rgba(0, 0, 0, .12)"; ctx.fillRect(0, 0, innerWidth, innerHeight);
    ctx.fillStyle = "#3dff7a"; ctx.font = `${size}px ui-monospace, monospace`;
    drops.forEach((y, i) => { ctx.fillText(chars[Math.floor(Math.random() * chars.length)], i * size, y * size); drops[i] = y * size > innerHeight && Math.random() > .97 ? 0 : y + 1; });
    if (Date.now() < end) requestAnimationFrame(frame);
    else { c.style.transition = "opacity .6s"; c.style.opacity = 0; setTimeout(() => c.remove(), 700); }
  })();
}

function sleigh() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const s = document.createElement("div"); s.className = "sleigh"; s.textContent = "🛷🦌🦌"; s.setAttribute("aria-hidden", "true");
  document.body.append(s);
  setTimeout(() => s.remove(), 7500);
}

// once-a-day surprises tied to the calendar
function seasonal() {
  const d = new Date(), key = d.toDateString();
  if (store.get("crocchio:seasonal") === key) return;
  if (d.getMonth() === 11 && d.getDate() >= 24 && d.getDate() <= 26) { store.set("crocchio:seasonal", key); setTimeout(() => { sleigh(); toast("Buon Natale! 🎄"); }, 1500); }
  if (d.getMonth() === 0 && d.getDate() === 1) { store.set("crocchio:seasonal", key); setTimeout(() => { fxBurst({ x: innerWidth * .25 }); fxBurst({ x: innerWidth * .75 }); toast("Buon anno! 🥂"); }, 1200); }
}
let midnightShown = "";
setInterval(() => {
  const d = new Date();
  if (!roomCode || d.getHours() !== 0 || d.getMinutes() !== 0 || midnightShown === d.toDateString()) return;
  midnightShown = d.toDateString();
  fxBurst({ x: innerWidth * .2 }); fxBurst({ x: innerWidth * .8 }); setTimeout(() => fxBurst(), 500);
  toast(d.getMonth() === 0 && d.getDate() === 1 ? "Buon anno! 🎆" : "Mezzanotte! 🎆");
}, 15000);

function party() {
  document.body.classList.remove("party"); void document.body.offsetWidth; document.body.classList.add("party");
  fxBurst({ x: innerWidth * .15, y: innerHeight * .6 }); fxBurst({ x: innerWidth * .85, y: innerHeight * .6 });
  setTimeout(() => fxBurst(), 400);
  toast("Modalità festa 🎉");
  setTimeout(() => document.body.classList.remove("party"), 6000);
}

function setupEasterEggs() {
  // title: letters you can poke; five quick taps and they fall apart
  const title = $("title");
  title.replaceChildren(...[..."Crocchio"].map((ch, i) => {
    const l = document.createElement("span");
    l.className = "l"; l.textContent = ch; l.style.setProperty("--i", i); l.style.color = COLORS[(i * 3) % COLORS.length];
    l.setAttribute("aria-hidden", "true");
    return l;
  }));
  let taps = 0, tapTimer = null;
  title.addEventListener("click", () => {
    taps++; clearTimeout(tapTimer); tapTimer = setTimeout(() => { taps = 0; }, 1500);
    if (taps < 5) return;
    taps = 0;
    title.querySelectorAll(".l").forEach((l) => {
      l.style.setProperty("--sx", `${(Math.random() - .5) * 240}px`);
      l.style.setProperty("--sy", `${120 + Math.random() * 200}px`);
      l.style.setProperty("--sr", `${(Math.random() - .5) * 140}deg`);
    });
    title.classList.add("scatter");
    toast("Ehi, piano! 😵‍💫");
    setTimeout(() => title.classList.remove("scatter"), 1400);
  });

  // hero ring: tap the circles to repaint them; all one color = surprise
  $("hero-ring").addEventListener("click", (e) => {
    const c = e.target.closest(".seat");
    if (!c) return;
    const ci = (Number(c.dataset.ci) + 1) % COLORS.length;
    c.dataset.ci = ci; c.setAttribute("fill", COLORS[ci]);
    c.classList.remove("boing"); void c.getBBox(); c.classList.add("boing");
    const all = [...$("hero-ring").querySelectorAll(".seat")].map((s) => s.dataset.ci);
    if (all.every((v) => v === all[0])) { fxBurst(); toast("Un crocchio tutto dello stesso colore! 🌈"); }
  });

  // ↑↑↓↓←→←→BA
  const KONAMI = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];
  let k = 0;
  document.addEventListener("keydown", (e) => {
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    k = key === KONAMI[k] ? k + 1 : key === KONAMI[0] ? 1 : 0;
    if (k === KONAMI.length) {
      k = 0; party();
      if (roomCode && !unicornUnlocked()) { store.set("crocchio:unicorn", "1"); buildThemePicker(); setTimeout(() => toast("Hai sbloccato un tema segreto 🦄 guarda tra i temi"), 1500); }
    }
  });

  // empty seats in the room ring: knock five times
  let knocks = 0, knockTimer = null;
  $("room-ring").addEventListener("click", (e) => {
    if (!e.target.closest(".seat.empty")) return;
    knocks++; clearTimeout(knockTimer); knockTimer = setTimeout(() => { knocks = 0; }, 2000);
    if (knocks >= 5) { knocks = 0; fxBurst({ kind: "float", emoji: "👻", x: lastPointer.x, y: lastPointer.y, n: 5 }); toast("C'è nessuno? 👻"); }
  });

  // the crown: three taps
  let crownTaps = 0, crownTimer = null;
  $("people").addEventListener("click", (e) => {
    const c = e.target.closest(".crown");
    if (!c) return;
    crownTaps++; clearTimeout(crownTimer); crownTimer = setTimeout(() => { crownTaps = 0; }, 1200);
    if (crownTaps >= 3) { crownTaps = 0; c.classList.remove("spin"); void c.offsetWidth; c.classList.add("spin"); toast("Lunga vita a chi ha creato la stanza 👑"); }
  });

  // shake the phone
  let lastShake = 0;
  addEventListener("devicemotion", (e) => {
    const a = e.accelerationIncludingGravity;
    if (!roomCode || !a) return;
    const g = Math.hypot(a.x || 0, a.y || 0, a.z || 0);
    if (g < 28 || Date.now() - lastShake < 8000) return;
    lastShake = Date.now();
    const l = $("log"); l.classList.remove("quake"); void l.offsetWidth; l.classList.add("quake");
    toast("Terremoto! 🫨");
  });

  console.log("%cCrocchio", "font: 800 32px system-ui; color: #ff4fa3",
    "\nCiao curioso 👀 qualche segreto: tocca il titolo 5 volte, ricolora i cerchi, prova ↑↑↓↓←→←→BA (anche dentro una stanza), bussa 5 volte a un posto vuoto, scrivi / in chat… e chiama @crocchio.");
}

// ---------- roles: owner & moderators ----------
const hasRoles = () => !!(roomCode && splitCode(roomCode).owner && room?.getRoles);
function rolesOf(userId) {
  try { return hasRoles() && userId ? room.getRoles(userId) : []; } catch { return []; }
}
function isModUser(userId) { const r = rolesOf(userId); return r.includes("admin") || r.includes("mod"); }
function amMod() { return amOwner || isModUser(me.userId); }
function canModerate() { return hasRoles() && amMod(); }
function canPin() { return hasRoles() ? amMod() : !!roomCode; }
function isModPeer(peerId) { return hasRoles() && isModUser(peerUsers.get(peerId)); }

async function toggleMod(p, isMod) {
  try {
    if (isMod) { await room.revokeRole(p.userId, "mod"); toast(`${p.name} non è più moderatore`); }
    else { await room.grantRole(p.userId, "mod"); addSystem(`${p.name} ora è moderatore ⭐`, p.color); }
    renderPeople();
  } catch (e) { console.warn(e); toast("Non sono riuscito a cambiare il ruolo"); }
}
async function modKick(peerId) {
  const p = peers.get(peerId);
  if (!p) return;
  const owner = splitCode(roomCode).owner;
  if (![...peers.values()].some((x) => x.userId === owner)) { toast("Per espellere serve che il proprietario sia nella stanza"); return; }
  const ok = await confirmSheet(`Espellere ${p.name}?`, "Il browser del proprietario lo farà uscire dalla stanza.", "Espelli");
  if (!ok) return;
  actions?.modkick?.send({ userId: p.userId, name: p.name }).then(() => toast("Fatto: il proprietario lo sta facendo uscire")).catch(() => toast("Non sei più moderatore"));
}

// ---------- text: mentions & link previews ----------
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tagOf = (name) => name.trim().replace(/\s+/g, "_");
function personByTag(tag) {
  const t = tag.toLowerCase();
  if (tagOf(me.name).toLowerCase() === t) return me;
  for (const p of peers.values()) if (tagOf(p.name).toLowerCase() === t) return p;
  for (const m of messages.values()) if (!m.sys && tagOf(m.name).toLowerCase() === t) return m;
  return null;
}
function mentionsMe(m) {
  if (!m || m.sys || m.author === me.authorId || !m.text || !me.name) return false;
  return new RegExp(`@${escapeRe(tagOf(me.name))}(?![\\p{L}\\p{N}_])`, "iu").test(m.text);
}
function richText(el, text) {
  const re = /(https?:\/\/[^\s<]+)|(@[\p{L}\p{N}_.\-]{1,24})/gu;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) el.append(text.slice(last, m.index));
    if (m[1]) {
      const a = document.createElement("a");
      a.href = m[1]; a.textContent = m[1]; a.target = "_blank"; a.rel = "noopener noreferrer";
      el.append(a);
    } else {
      const s = document.createElement("span");
      s.className = "mention"; s.textContent = m[2];
      const p = personByTag(m[2].slice(1));
      if (p) s.style.setProperty("--mc", p.color);
      el.append(s);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) el.append(text.slice(last));
}
function linkPreview(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^(www|m)\./, "");
  const a = document.createElement("a");
  a.className = "lp"; a.href = u.href; a.target = "_blank"; a.rel = "noopener noreferrer";
  let yt = null;
  if (host === "youtu.be") yt = u.pathname.slice(1, 12);
  else if (/(^|\.)youtube\.com$/.test(host)) yt = u.searchParams.get("v") || /\/(shorts|embed)\/([\w-]{11})/.exec(u.pathname)?.[2];
  if (yt && /^[\w-]{11}$/.test(yt)) {
    const media = document.createElement("span"); media.className = "lp-media";
    const img = document.createElement("img"); img.src = `https://i.ytimg.com/vi/${yt}/mqdefault.jpg`; img.alt = ""; img.loading = "lazy";
    const play = document.createElement("span"); play.className = "lp-play"; play.textContent = "▶";
    media.append(img, play); a.append(media);
  } else if (/\.(jpe?g|png|gif|webp)$/i.test(u.pathname)) {
    const media = document.createElement("span"); media.className = "lp-media";
    const img = document.createElement("img"); img.src = u.href; img.alt = ""; img.loading = "lazy";
    img.addEventListener("error", () => media.remove());
    media.append(img); a.append(media);
  }
  const row = document.createElement("span"); row.className = "lp-row";
  const fav = document.createElement("img"); fav.src = `https://icons.duckduckgo.com/ip3/${u.hostname}.ico`; fav.alt = ""; fav.loading = "lazy";
  fav.addEventListener("error", () => fav.remove());
  const b = document.createElement("b"); b.textContent = host;
  const path = document.createElement("span");
  let p = u.pathname + u.search;
  try { p = decodeURI(p); } catch {}
  path.textContent = p.length > 1 ? p : "";
  row.append(fav, b, path); a.append(row);
  return a;
}

// ---------- voice notes ----------
const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
let playing = null;
function voicePlayer(m) {
  const wrap = document.createElement("div"); wrap.className = "voice";
  const audio = new Audio(m.file.url); audio.preload = "metadata";
  const play = document.createElement("button"); play.type = "button"; play.className = "play"; play.setAttribute("aria-label", "Ascolta");
  const PLAY = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l14 8-14 8z"/></svg>`;
  const PAUSE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="4" width="5" height="16" rx="1"/><rect x="14" y="4" width="5" height="16" rx="1"/></svg>`;
  play.innerHTML = PLAY;
  const wave = document.createElement("div"); wave.className = "wave";
  let h = 0;
  for (const c of m.id) h = (h * 33 + c.charCodeAt(0)) >>> 0;
  const bars = [];
  for (let i = 0; i < 28; i++) {
    h = (h * 1103515245 + 12345) >>> 0;
    const bar = document.createElement("i"); bar.style.height = `${20 + (h % 80)}%`;
    bars.push(bar); wave.append(bar);
  }
  const dur = document.createElement("span"); dur.className = "dur";
  const total = () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : m.file.dur || 0);
  dur.textContent = fmtDur(m.file.dur || 0);
  audio.addEventListener("loadedmetadata", () => { if (!m.file.dur && Number.isFinite(audio.duration)) dur.textContent = fmtDur(audio.duration); });
  audio.addEventListener("timeupdate", () => {
    const f = total() ? audio.currentTime / total() : 0;
    bars.forEach((b, i) => b.classList.toggle("done", i / bars.length < f));
    dur.textContent = fmtDur(audio.currentTime);
  });
  audio.addEventListener("ended", () => { play.innerHTML = PLAY; bars.forEach((b) => b.classList.remove("done")); dur.textContent = fmtDur(total()); });
  audio.addEventListener("pause", () => { play.innerHTML = PLAY; });
  audio.addEventListener("play", () => { play.innerHTML = PAUSE; });
  play.addEventListener("click", () => {
    if (audio.paused) { if (playing && playing !== audio) playing.pause(); playing = audio; audio.play().catch(() => toast("Non riesco a riprodurre il vocale")); }
    else audio.pause();
  });
  wave.addEventListener("click", (e) => {
    const r = wave.getBoundingClientRect();
    if (total()) audio.currentTime = ((e.clientX - r.left) / r.width) * total();
  });
  wrap.append(play, wave, dur);
  return wrap;
}

let rec = null;
async function startRecording() {
  if (rec || !actions) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm"].find((t) => MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks = [];
    mr.addEventListener("dataavailable", (e) => { if (e.data.size) chunks.push(e.data); });
    rec = { mr, stream, started: Date.now(), cancel: false, timer: null };
    mr.addEventListener("stop", () => {
      stream.getTracks().forEach((t) => t.stop());
      const r = rec; rec = null; showRecbar(false);
      if (!r || r.cancel || !chunks.length) return;
      const dur = Math.round((Date.now() - r.started) / 1000);
      if (dur < 1) { toast("Registra almeno un secondo"); return; }
      const mime = (mr.mimeType || "audio/webm").split(";")[0];
      const f = new File(chunks, `vocale.${mime.includes("mp4") ? "m4a" : "webm"}`, { type: mime });
      sendFiles([f], { dur });
    });
    mr.start(250);
    showRecbar(true);
    rec.timer = setInterval(() => {
      if (!rec) return;
      const sec = Math.floor((Date.now() - rec.started) / 1000);
      $("rec-time").textContent = fmtDur(sec);
      if (sec >= 120) stopRecording(false);
    }, 250);
  } catch (e) { console.warn(e); toast("Non riesco a usare il microfono"); }
}
function stopRecording(cancel) {
  if (!rec) return;
  rec.cancel = cancel;
  clearInterval(rec.timer);
  try { rec.mr.stop(); } catch { rec.stream.getTracks().forEach((t) => t.stop()); rec = null; showRecbar(false); }
}
function showRecbar(on) {
  $("recbar").hidden = !on;
  $("composer").hidden = on;
  if (on) $("rec-time").textContent = "0:00";
}

// ---------- composer ----------
const canRecord = () => !!(window.MediaRecorder && navigator.mediaDevices?.getUserMedia);
function updateSendButton() {
  const has = !!$("input").value.trim();
  const mic = !has && !editing && canRecord();
  $("send").disabled = !has;
  $("send").hidden = mic;
  $("mic").hidden = !mic;
}
function clearComposer() {
  $("input").value = "";
  autosize();
  replyTo = null; editing = null;
  $("reply-bar").hidden = true;
  $("mentions").hidden = true;
  updateSendButton();
}
function updateMentions() {
  const t = $("input"), box = $("mentions");
  const mm = /(^|\s)@([\p{L}\p{N}_.\-]*)$/u.exec(t.value.slice(0, t.selectionStart));
  if (!mm || !peers.size) { box.hidden = true; return; }
  const q = mm[2].toLowerCase();
  const list = [...peers.values()].filter((p) => tagOf(p.name).toLowerCase().startsWith(q)).slice(0, 6);
  if (!list.length) { box.hidden = true; return; }
  box.replaceChildren(...list.map((p) => {
    const b = document.createElement("button");
    b.type = "button";
    b.append(avatar(p.name, p.color), p.name);
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      const tag = `@${tagOf(p.name)} `;
      const end = t.selectionStart, start = end - mm[2].length - 1;
      t.value = t.value.slice(0, start) + tag + t.value.slice(end);
      const pos = start + tag.length;
      t.focus(); t.setSelectionRange(pos, pos);
      box.hidden = true;
      updateSendButton();
    });
    return b;
  }));
  box.hidden = false;
}

function togglePlusMenu() {
  const menu = $("plus-menu");
  if (!menu.hidden) { hidePlusMenu(); return; }
  menu.replaceChildren();
  const item = (emoji, label, fn, extra) => {
    const b = document.createElement("button");
    b.type = "button"; b.setAttribute("role", "menuitem");
    b.innerHTML = `<span class="e"></span><span></span>`;
    b.firstChild.textContent = emoji; b.children[1].textContent = label;
    if (extra) { const s = document.createElement("small"); s.textContent = extra; b.append(s); }
    b.addEventListener("click", () => { hidePlusMenu(); fn(); });
    menu.append(b);
  };
  item("📷", "Foto o file", () => $("file").click());
  item("📊", "Sondaggio", () => openPollDialog());
  item("🖍️", "Lavagna", openBoard);
  item("🎨", "Indovina il disegno", () => { openBoard(); startPict(); });
  item("🎮", "Giochi", openGames);
  item("⏱", "Messaggi a tempo", cycleTtl, TTL_LABEL[ttl]);
  menu.hidden = false;
  const r = $("plus").getBoundingClientRect();
  menu.style.left = `${Math.max(8, r.left)}px`;
  menu.style.top = `${Math.max(8, r.top - menu.offsetHeight - 8)}px`;
  $("plus").setAttribute("aria-expanded", "true");
}
function hidePlusMenu() { $("plus-menu").hidden = true; $("plus").setAttribute("aria-expanded", "false"); }

function setTtl(ms) {
  ttl = ms;
  $("ttl-chip").hidden = !ms;
  $("ttl-text").textContent = ms ? `⏱ I tuoi messaggi spariscono dopo ${TTL_LABEL[ms]}` : "";
}
function cycleTtl() {
  const next = TTL_STEPS[(TTL_STEPS.indexOf(ttl) + 1) % TTL_STEPS.length];
  setTtl(next);
  toast(next ? `I prossimi messaggi spariscono dopo ${TTL_LABEL[next]}` : "Messaggi a tempo disattivati");
}
// remove expired messages for everyone, every second
setInterval(() => {
  if (!roomCode) return;
  const now = Date.now();
  let changed = false;
  for (const m of [...messages.values()]) {
    if (m.expires && m.expires <= now) {
      if (m.file?.url) URL.revokeObjectURL(m.file.url);
      messages.delete(m.id);
      if (pin?.id === m.id) setPin(null, false);
      changed = true;
    }
  }
  if (changed) render();
}, 1000);

// ---------- edit & delete ----------
function startEdit(id) {
  const m = messages.get(id);
  if (!m) return;
  replyTo = null;
  editing = m;
  $("reply-bar").style.setProperty("--qc", me.color);
  $("reply-name").textContent = "Modifica il messaggio";
  $("reply-text").textContent = m.text;
  $("reply-bar").hidden = false;
  $("input").value = m.text;
  autosize(); updateSendButton();
  $("input").focus();
}
function cancelEdit() {
  editing = null;
  $("reply-bar").hidden = true;
  $("input").value = "";
  autosize(); updateSendButton();
}
function finishEdit(text) {
  const m = editing;
  clearComposer();
  if (!m || m.deleted || text === m.text) return;
  m.text = text; m.edited = true; m.v++;
  render();
  actions?.edit.send({ id: m.id, text }).catch(() => {});
}
async function deleteMessage(id) {
  const m = messages.get(id);
  if (!m) return;
  const mine = m.author === me.authorId;
  const ok = await confirmSheet("Eliminare il messaggio?", mine ? "Sparisce per tutti quelli nella stanza." : `È di ${m.name}: sparisce per tutti quelli nella stanza.`, "Elimina");
  if (!ok) return;
  markDeleted(m);
  if (pin?.id === id) unpinMessage();
  render();
  actions?.del.send({ id }).catch(() => {});
}

// ---------- pinned message ----------
function setPin(p) {
  pin = p || null;
  const show = !!pin && !pin.off;
  $("pinned").hidden = !show;
  if (show) { $("pin-name").textContent = pin.name; $("pin-text").textContent = pin.text; }
  $("pin-x").hidden = !canPin();
}
function pinMessage(m) {
  const p = { id: m.id, name: m.name, text: snippet(m).slice(0, 140), ts: Date.now() };
  setPin(p);
  actions?.pin.send({ ...p, on: true }).catch(() => toast("Solo proprietario e moderatori possono fissare"));
  addSystem("Hai fissato un messaggio 📌", me.color, () => jumpTo(m.id));
}
function unpinMessage() {
  const ts = Date.now();
  setPin({ ts, off: true });
  actions?.pin.send({ ts, on: false }).catch(() => {});
}

// ---------- polls ----------
function sendSpecial(kind, data) {
  if (!actions) return null;
  const m = { id: uid(), author: me.authorId, name: me.name, color: me.color, text: "", ts: Date.now(), kind, data };
  if (ttl) m.ttl = ttl;
  if (!accept(m)) return null;
  trimHistory();
  render.forceBottom = true;
  render();
  actions.msg.send(m).catch(() => {});
  return messages.get(m.id);
}
function renderPoll(bubble, m) {
  bubble.classList.add("poll");
  const head = document.createElement("div"); head.className = "poll-head"; head.textContent = "📊 Sondaggio";
  const q = document.createElement("div"); q.className = "poll-q"; q.textContent = m.data.q;
  bubble.append(head, q);
  const voters = new Set();
  for (const set of m.votes.values()) set.forEach((a) => voters.add(a));
  m.data.opts.forEach((opt, i) => {
    const set = m.votes.get(i) || new Set();
    const b = document.createElement("button");
    b.type = "button"; b.className = "poll-opt" + (set.has(me.authorId) ? " on" : "");
    b.style.setProperty("--pct", `${voters.size ? Math.round((set.size / voters.size) * 100) : 0}%`);
    b.innerHTML = `<span class="fill"></span><span class="lbl"></span><span class="n"></span>`;
    b.children[1].textContent = opt;
    b.children[2].textContent = set.size || "";
    if (set.size) b.title = [...set].map(nameOfAuthor).join(", ");
    b.addEventListener("click", () => toggleVote(m.id, i));
    bubble.append(b);
  });
  const foot = document.createElement("div"); foot.className = "poll-foot";
  foot.textContent = `${voters.size} ${voters.size === 1 ? "voto" : "voti"} · ${m.data.multi ? "più risposte" : "una risposta"}`;
  bubble.append(foot);
}
function applyVote(id, opt, author, on) {
  const m = messages.get(id);
  if (!m || m.kind !== "poll" || opt < 0 || opt >= m.data.opts.length) return;
  if (on && !m.data.multi) for (const set of m.votes.values()) set.delete(author);
  const set = m.votes.get(opt) || new Set();
  on ? set.add(author) : set.delete(author);
  set.size ? m.votes.set(opt, set) : m.votes.delete(opt);
  m.v++;
  render();
}
function toggleVote(id, opt) {
  const m = messages.get(id);
  if (!m) return;
  const on = !m.votes.get(opt)?.has(me.authorId);
  applyVote(id, opt, me.authorId, on);
  actions?.vote.send({ id, opt, author: me.authorId, on }).catch(() => {});
}
function addPollOpt(v = "") {
  const box = $("poll-opts");
  if (box.children.length >= 8) { toast("Al massimo 8 opzioni"); return; }
  const i = document.createElement("input");
  i.className = "field"; i.maxLength = 80; i.placeholder = `Opzione ${box.children.length + 1}`; i.value = v;
  box.append(i);
  return i;
}
function openPollDialog(q = "") {
  $("poll-q").value = q;
  $("poll-opts").replaceChildren();
  addPollOpt(); addPollOpt();
  $("poll-multi").checked = false;
  $("poll-dlg").showModal();
  $("poll-q").focus();
}

// ---------- games ----------
function startGame(kind, opponent = null) {
  const s = newGame(kind, { author: me.authorId, name: me.name, color: me.color });
  if (opponent) s.players.push(opponent);
  sendSpecial("game", s);
  if (!opponent) toast(peers.size ? "Aspetta che qualcuno accetti la sfida" : "Invita qualcuno per giocare");
}
function renderGame(bubble, m) {
  const s = m.data, g = GAMES[s.kind];
  bubble.classList.add("game");
  const head = document.createElement("div"); head.className = "game-head"; head.textContent = `${g.emoji} ${g.name}`;
  const vs = document.createElement("div"); vs.className = "vs";
  s.players.forEach((p, i) => {
    if (i) vs.append(" contro ");
    const dot = document.createElement("i"); dot.style.setProperty("--pc", p.color);
    vs.append(dot, p.author === me.authorId ? "tu" : p.name);
  });
  if (s.players.length < 2) vs.append(" · cerca un avversario");
  bubble.append(head, vs);

  const myIdx = s.players.findIndex((p) => p.author === me.authorId);
  const canMove = s.players.length === 2 && s.winner === null && myIdx === s.turn;
  const grid = document.createElement("div"); grid.className = `grid-game ${s.kind}`;
  s.board.forEach((v, i) => {
    const c = document.createElement("button");
    c.type = "button"; c.className = "cell";
    if (v >= 0) {
      c.classList.add("p"); c.style.setProperty("--pc", s.players[v]?.color || "#999");
      if (s.kind === "tris") c.textContent = v === 0 ? "✕" : "◯";
      c.setAttribute("aria-label", `${s.players[v]?.name}`);
    } else c.setAttribute("aria-label", "vuota");
    if (s.line?.includes(i)) c.classList.add("win");
    const target = g.gravity ? i % g.cols : i;
    const free = g.gravity ? s.board[target] === -1 : v === -1;
    if (canMove && free) { c.classList.add("can"); c.addEventListener("click", () => playMove(m, target)); }
    else c.disabled = !canMove;
    grid.append(c);
  });
  bubble.append(grid);

  const status = document.createElement("div"); status.className = "game-status";
  const nameOf = (i) => (s.players[i].author === me.authorId ? "tu" : s.players[i].name);
  status.textContent = s.players.length < 2 ? "In attesa di un avversario"
    : s.winner === DRAW ? "Pareggio! 🤝"
    : s.winner !== null ? (s.players[s.winner].author === me.authorId ? "Hai vinto! 🎉" : `Ha vinto ${s.players[s.winner].name} 🏆`)
    : myIdx === s.turn ? "Tocca a te" : `Tocca a ${nameOf(s.turn)}`;
  bubble.append(status);

  const btns = document.createElement("div"); btns.className = "game-btns";
  if (s.players.length < 2 && myIdx < 0) {
    const b = document.createElement("button"); b.type = "button"; b.className = "btn";
    b.textContent = `Gioca contro ${s.players[0].name}`;
    b.addEventListener("click", () => joinGame(m));
    btns.append(b);
  }
  if (s.winner !== null && myIdx >= 0) {
    const other = s.players[1 - myIdx];
    const b = document.createElement("button"); b.type = "button"; b.className = "btn";
    b.textContent = "Rivincita";
    b.addEventListener("click", () => startGame(s.kind, other));
    btns.append(b);
  }
  if (btns.children.length) bubble.append(btns);
}
function joinGame(m) {
  if (!actions || m.author === me.authorId) return;
  if (![...peers.values()].some((p) => p.authorId === m.author)) { toast(`${m.name} non è nella stanza in questo momento`); return; }
  actions.game.send({ id: m.id, op: "join", player: { author: me.authorId, name: me.name, color: me.color } }).catch(() => {});
  toast("Sfida accettata, un attimo…");
}
function playMove(m, target) {
  const idx = m.data.players.findIndex((p) => p.author === me.authorId);
  const next = applyMove(m.data, target, idx);
  if (!next) return;
  m.data = next; m.v++;
  render();
  actions?.game.send({ id: m.id, op: "move", target }).catch(() => {});
  afterMove(m);
}
function afterMove(m) {
  const s = m.data;
  if (s.winner === null || s.winner === DRAW) return;
  if (s.players[s.winner].author === me.authorId) fxBurst();
}
function onGameMessage(d, peerId) {
  if (!d || typeof d !== "object" || typeof d.id !== "string") return;
  const m = messages.get(d.id);
  if (!m || m.kind !== "game") return;
  const sender = peers.get(peerId)?.authorId;
  if (!sender) return;
  if (d.op === "join") {
    // the game's creator decides who plays, so everyone agrees on the same opponent
    if (m.author !== me.authorId || m.data.players.length >= 2) return;
    const p = cleanPlayer(d.player);
    if (!p || p.author !== sender) return;
    m.data = { ...m.data, players: [m.data.players[0], p] }; m.v++;
    render();
    actions?.game.send({ id: m.id, op: "start", players: m.data.players }).catch(() => {});
    addSystem(`${p.name} ha accettato la sfida a ${GAMES[m.data.kind].name}`, p.color, () => jumpTo(m.id));
  } else if (d.op === "start") {
    if (sender !== m.author || m.data.players.length >= 2) return;
    const ps = (Array.isArray(d.players) ? d.players : []).map(cleanPlayer).filter(Boolean);
    if (ps.length !== 2 || ps[0].author !== m.author) return;
    m.data = { ...m.data, players: ps }; m.v++;
    render();
  } else if (d.op === "move") {
    const idx = m.data.players.findIndex((p) => p.author === sender);
    if (idx < 0) return;
    const next = applyMove(m.data, d.target, idx);
    if (!next) return;
    m.data = next; m.v++;
    render();
    afterMove(m);
    if (next.winner === null && next.players[next.turn].author === me.authorId) notify(m, { force: true });
  }
}

// ---------- shared whiteboard ----------
const BOARD_COLORS = ["#17181c", ...COLORS, "#8a8f98"];
function ensureBoard() {
  if (board) return board;
  board = createBoard($("board-canvas"), {
    onLocal: (c) => actions?.draw.send(c).catch(() => {}),
    canDraw: () => !pict || pict.drawer === me.authorId,
  });
  buildBoardTools();
  return board;
}
function openBoard() {
  ensureBoard();
  $("board").hidden = false;
  requestAnimationFrame(() => board.resize());
}
function buildBoardTools() {
  const box = $("board-tools");
  box.replaceChildren();
  for (const c of BOARD_COLORS) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "sw" + (board.tool.color === c && !board.tool.erase ? " on" : "");
    b.style.setProperty("--sc", c); b.setAttribute("aria-label", "Colore");
    b.addEventListener("click", () => { board.tool.color = c; board.tool.erase = false; buildBoardTools(); });
    box.append(b);
  }
  const sep = () => { const s = document.createElement("span"); s.className = "sep"; box.append(s); };
  sep();
  for (const [label, w] of [["S", 3], ["M", 6], ["L", 12]]) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "tl" + (board.tool.w === w ? " on" : ""); b.textContent = label;
    b.setAttribute("aria-label", `Tratto ${label}`);
    b.addEventListener("click", () => { board.tool.w = w; buildBoardTools(); });
    box.append(b);
  }
  const er = document.createElement("button");
  er.type = "button"; er.className = "tl" + (board.tool.erase ? " on" : ""); er.textContent = "Gomma";
  er.addEventListener("click", () => { board.tool.erase = !board.tool.erase; buildBoardTools(); });
  box.append(er);
  sep();
  const clr = document.createElement("button");
  clr.type = "button"; clr.className = "tl"; clr.textContent = "🗑️ Pulisci";
  clr.addEventListener("click", () => {
    if (pict && pict.drawer !== me.authorId) { toast("Durante la partita pulisce solo chi disegna"); return; }
    board.clear();
    actions?.boardclear.send(1).catch(() => {});
  });
  box.append(clr);
}

// ---------- indovina il disegno ----------
let pictTimer = null, pictTick = null;
const PICT_MS = 90000;
function pictAnnouncement() { return { op: "start", round: pict.round, ends: pict.ends, mask: pict.mask }; }
function startPict() {
  if (!actions) return;
  if (pict) { toast("C'è già una partita in corso"); return; }
  if (!peers.size) { toast("Serve almeno un'altra persona per giocare"); return; }
  const word = rand(WORDS);
  pict = { round: uid().slice(0, 8), drawer: me.authorId, word, mask: word.replace(/[a-z]/g, "_"), ends: Date.now() + PICT_MS, name: me.name, color: me.color };
  ensureBoard().clear();
  actions.boardclear.send(1).catch(() => {});
  actions.pict.send(pictAnnouncement()).catch(() => {});
  openBoard();
  renderPictBanner();
  addSystem(`Tocca a te: disegna «${word.toUpperCase()}» (lo vedi solo tu)`, me.color);
  clearTimeout(pictTimer);
  pictTimer = setTimeout(() => {
    if (pict?.drawer !== me.authorId) return;
    actions?.pict.send({ op: "end", round: pict.round, word: pict.word }).catch(() => {});
    endPict(`Tempo scaduto! La parola era «${pict.word.toUpperCase()}»`);
  }, PICT_MS);
}
function onPictMessage(d, peerId) {
  if (!d || typeof d !== "object") return;
  const p = peers.get(peerId);
  if (!p?.authorId) return;
  if (d.op === "start") {
    const ends = Math.min(Number(d.ends) || 0, Date.now() + PICT_MS + 5000);
    if (ends <= Date.now() || (pict && pict.drawer === me.authorId)) return;
    pict = { round: String(d.round).slice(0, 16), drawer: p.authorId, mask: clean(d.mask, 40).replace(/[^_ ]/g, "_"), ends, name: p.name, color: p.color };
    ensureBoard().clear();
    openBoard();
    renderPictBanner();
    addSystem(`${p.name} disegna: scrivi in chat la parola! 🎨`, p.color, openBoard);
  } else if ((d.op === "win" || d.op === "end") && pict && p.authorId === pict.drawer && d.round === pict.round) {
    const word = clean(d.word, 40).toUpperCase();
    if (d.op === "win") {
      endPict(`${clean(d.winner, 24)} ha indovinato: «${word}»! 🎉`, COLORS.includes(d.color) ? d.color : undefined);
      if (d.winnerId === me.authorId) { fxBurst(); toast("Hai indovinato! 🎉"); }
    } else endPict(`Tempo scaduto! La parola era «${word}»`);
  }
}
function checkGuess(m) {
  if (!pict || pict.drawer !== me.authorId || !m || m.author === me.authorId || !m.text) return;
  const g = normalizeGuess(m.text), w = normalizeGuess(pict.word);
  if (g === w || g.split(" ").includes(w) || (w.includes(" ") && g.includes(w))) {
    actions?.pict.send({ op: "win", round: pict.round, word: pict.word, winner: m.name, winnerId: m.author, color: m.color }).catch(() => {});
    endPict(`${m.name} ha indovinato: «${pict.word.toUpperCase()}»! 🎉`, m.color);
    fxBurst();
  }
}
function endPict(text, color) {
  pict = null;
  clearTimeout(pictTimer);
  renderPictBanner();
  if (text) addSystem(text, color);
}
function renderPictBanner() {
  const b = $("pict-banner");
  $("pict-btn").disabled = !!pict;
  clearInterval(pictTick); pictTick = null;
  if (!pict) { b.hidden = true; return; }
  b.hidden = false;
  b.style.setProperty("--pc", pict.color);
  const draw = () => {
    if (!pict) return;
    const left = Math.max(0, Math.ceil((pict.ends - Date.now()) / 1000));
    b.replaceChildren();
    if (pict.drawer === me.authorId) b.append(`Disegna: ${pict.word.toUpperCase()} · ${left}s`);
    else {
      const mask = document.createElement("span"); mask.className = "mask"; mask.textContent = pict.mask;
      b.append(`Disegna ${pict.name} · `, mask, ` · ${left}s`);
    }
  };
  draw();
  pictTick = setInterval(draw, 1000);
}

// ---------- room limit ----------
let fullShown = false;
async function onRoomFull() {
  if (fullShown || peers.size > 0 || !roomCode) return;
  fullShown = true;
  const max = roomMax;
  await leaveRoom();
  await confirmSheet("La stanza è piena", max ? `Ci sono già ${max} persone, il massimo deciso da chi l'ha creata. Riprova più tardi.` : "Riprova più tardi.", "Ok", { cancel: false });
  fullShown = false;
}

// ---------- export & remember ----------
function exportChat() {
  const lines = [`Crocchio · ${prettyCode(roomCode)}`, `Esportata il ${new Date().toLocaleString("it-IT")}`, ""];
  for (const m of [...messages.values()].sort((a, b) => a.ts - b.ts)) {
    const time = new Date(m.ts).toLocaleString("it-IT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    if (m.sys) { lines.push(`[${time}] — ${m.text}`); continue; }
    if (m.deleted) continue;
    let body;
    if (m.kind === "poll") body = `📊 ${m.data.q} → ${m.data.opts.map((o, i) => `${o} (${m.votes.get(i)?.size || 0})`).join(", ")}`;
    else if (m.kind === "game") {
      const s = m.data;
      body = `${GAMES[s.kind].emoji} ${GAMES[s.kind].name}: ${s.players.map((p) => p.name).join(" contro ")}` +
        (s.winner === DRAW ? " — pareggio" : s.winner !== null ? ` — vince ${s.players[s.winner].name}` : "");
    } else if (m.kind === "party") {
      body = `${snippet(m)}: ${(m.data.players.length ? m.data.players : m.data.lobby).map((p) => p.name).join(", ")}`;
    } else body = snippet(m);
    if (m.replyTo) body = `(risponde a ${m.replyTo.name}) ${body}`;
    lines.push(`[${time}] ${m.name}: ${body}${m.edited ? " (modificato)" : ""}`);
  }
  const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `crocchio-${splitCode(roomCode).base}-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast("Chat esportata");
}

const logKey = (code) => `crocchio:log:${code}`;
const recentEntry = (code) => store.json("crocchio:recent", []).find((r) => r.code === code);
function isRemembering() { return !!recentEntry(roomCode)?.remember; }
function setRemember(on) {
  const list = store.json("crocchio:recent", []);
  const r = list.find((x) => x.code === roomCode);
  if (r) { r.remember = on; store.set("crocchio:recent", JSON.stringify(list)); }
}
function toggleRemember() {
  if (isRemembering()) {
    setRemember(false);
    try { localStorage.removeItem(logKey(roomCode)); } catch {}
    toast("Conversazione cancellata da questo dispositivo");
  } else {
    setRemember(true);
    saveNow();
    toast("La conversazione resta su questo dispositivo (foto, vocali e messaggi a tempo esclusi)");
  }
  renderPeople();
}
let saveTimer = null;
function scheduleSave() {
  if (!roomCode) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 800);
}
function saveNow() {
  if (!roomCode || !isRemembering()) return;
  const msgs = [...messages.values()].filter((m) => !m.sys && !m.file && !m.ttl && !m.deleted)
    .sort((a, b) => a.ts - b.ts).slice(-HISTORY_MAX).map(serialize);
  store.set(logKey(roomCode), JSON.stringify({ authorId: me.authorId, msgs }));
}
function loadRemembered(code) {
  if (!recentEntry(code)?.remember) return;
  const log = store.json(logKey(code), null);
  if (!log) return;
  // reuse the old author id so your own messages are still yours
  if (typeof log.authorId === "string") {
    me.authorId = log.authorId;
    me.color = colorFor(me.authorId);
    document.documentElement.style.setProperty("--me", me.color);
    document.documentElement.style.setProperty("--on-me", textOn(me.color));
  }
  for (const m of Array.isArray(log.msgs) ? log.msgs : []) accept(m);
}

// ---------- wiring for the new pieces ----------
$("pin-main").addEventListener("click", () => { if (pin?.id) jumpTo(pin.id); });
$("pin-x").addEventListener("click", unpinMessage);
$("board-close").addEventListener("click", () => { $("board").hidden = true; });
$("pict-btn").addEventListener("click", startPict);
addEventListener("resize", () => { if (board && !$("board").hidden) board.resize(); });
$("poll-add").addEventListener("click", () => addPollOpt()?.focus());
$("poll-cancel").addEventListener("click", () => $("poll-dlg").close());
$("poll-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const q = clean($("poll-q").value, 200);
  const opts = [...$("poll-opts").querySelectorAll("input")].map((i) => clean(i.value, 80)).filter(Boolean);
  if (!q) { $("poll-q").focus(); return; }
  if (opts.length < 2) { toast("Servono almeno due opzioni"); return; }
  sendSpecial("poll", { q, opts, multi: $("poll-multi").checked });
  $("poll-dlg").close();
  if ($("input").value.trim().startsWith("/sondaggio")) clearComposer();
});
$("mic").addEventListener("click", startRecording);
$("rec-cancel").addEventListener("click", () => stopRecording(true));
$("rec-send").addEventListener("click", () => stopRecording(false));
$("ttl-off").addEventListener("click", () => setTtl(0));
updateSendButton();

// ---------- party games (host-authoritative) ----------
const partyHost = new Map();   // id -> {state, timer}: only for games I host
const partyViews = new Map();  // id -> the view the host sent me
const partyDrafts = new Map(); // text typed into game inputs, kept across re-renders
const partySel = new Map();    // selected piece in dama
const partyCelebrated = new Set();
const draftTimers = new Map();

function openGames() {
  const grid = $("games-grid");
  const tiles = [
    { e: "⭕", n: "Tris", d: "2 giocatori", fn: () => startGame("tris") },
    { e: "🔴", n: "Forza 4", d: "2 giocatori", fn: () => startGame("forza4") },
    ...PARTY_ORDER.map((id) => {
      const g = PARTY[id];
      return { e: g.emoji, n: g.name, d: g.max === 2 ? "2 giocatori" : `da ${g.min} a ${g.max}`, fn: () => newParty(id) };
    }),
  ];
  grid.replaceChildren(...tiles.map((t) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "game-tile";
    b.innerHTML = `<span class="e"></span><b></b><small></small>`;
    b.children[0].textContent = t.e; b.children[1].textContent = t.n; b.children[2].textContent = t.d;
    b.addEventListener("click", () => { $("games-dlg").close(); t.fn(); });
    return b;
  }));
  $("games-dlg").showModal();
}

function newParty(game) {
  const host = { author: me.authorId, name: me.name, color: me.color };
  partyHost.set("pending", null);
  const m = sendSpecial("party", { game, host, lobby: [host], players: [], phase: "lobby", pub: null });
  partyHost.delete("pending");
  if (!m) return;
  partyHost.set(m.id, { state: null, timer: null });
  if (!peers.size && PARTY[game].min > 1) toast("Invita qualcuno: servono altri giocatori");
}

const hostPeer = (m) => [...peers.entries()].find(([, p]) => p.authorId === m.data.host.author)?.[0];

function partyCtx(m) {
  const d = m.data;
  const players = d.players.length ? d.players : d.lobby;
  return {
    id: m.id, players,
    me: d.players.findIndex((p) => p.author === me.authorId),
    view: partyViews.get(m.id) || d.pub,
    isHost: d.host.author === me.authorId && partyHost.has(m.id),
    inLobby: d.lobby.some((p) => p.author === me.authorId),
    name: (i) => players[i]?.name ?? "?",
    color: (i) => players[i]?.color ?? "#999",
    act: (a) => partyAct(m, a),
    draft: (arr) => {
      clearTimeout(draftTimers.get(m.id));
      draftTimers.set(m.id, setTimeout(() => partyAct(m, { draft: arr }, true), 350));
    },
    drafts: partyDrafts, sel: partySel,
    rerender: () => { m.v++; render(); },
    join: () => partyJoin(m), leave: () => partyLeave(m),
    start: () => partyStart(m.id), cancel: () => partyCancel(m.id),
  };
}

function partyAct(m, a, quiet = false) {
  if (partyHost.has(m.id)) { partyHostAct(m.id, m.data.players.findIndex((p) => p.author === me.authorId), a, quiet); return; }
  const pid = hostPeer(m);
  if (!pid) { if (!quiet) toast(`${m.data.host.name} non è nella stanza in questo momento`); return; }
  actions?.party.send({ id: m.id, op: "act", act: a }, { target: pid }).catch(() => {});
}
function partyJoin(m) {
  const pid = hostPeer(m);
  if (!pid) { toast(`${m.data.host.name} non è nella stanza in questo momento`); return; }
  actions?.party.send({ id: m.id, op: "join", player: { author: me.authorId, name: me.name, color: me.color } }, { target: pid }).catch(() => {});
}
function partyLeave(m) {
  const pid = hostPeer(m);
  if (pid) actions?.party.send({ id: m.id, op: "leave" }, { target: pid }).catch(() => {});
}
function partyStart(id) {
  const m = messages.get(id), hs = partyHost.get(id);
  if (!m || !hs || m.data.phase !== "lobby") return;
  const G = PARTY[m.data.game];
  if (m.data.lobby.length < G.min) return;
  m.data.players = m.data.lobby.slice(0, G.max);
  hs.state = G.start(m.data.players, Date.now());
  m.data.phase = "play";
  partySync(id);
}
function partyCancel(id) {
  const m = messages.get(id);
  if (!m) return;
  clearTimeout(partyHost.get(id)?.timer);
  partyHost.delete(id);
  markDeleted(m);
  render();
  actions?.del.send({ id }).catch(() => {});
}

function partyHostAct(id, pIdx, a, quiet) {
  const m = messages.get(id), hs = partyHost.get(id);
  if (!m || !hs?.state || pIdx < 0 || !a || typeof a !== "object") return;
  const next = PARTY[m.data.game].act(hs.state, pIdx, a, Date.now());
  if (!next) return;
  hs.state = next;
  if (next.phase === "end") m.data.phase = "end";
  // a draft only changes what the host keeps; nobody needs a new screen for it
  if (quiet && a.draft) return;
  partySync(id);
}

function partyViewFor(m, hs, author) {
  const idx = m.data.players.findIndex((p) => p.author === author);
  return hs.state ? PARTY[m.data.game].view(hs.state, idx) : null;
}
function partySendTo(id, pid) {
  const m = messages.get(id), hs = partyHost.get(id), p = peers.get(pid);
  if (!m || !hs || !p?.authorId) return;
  actions?.party.send({ id, op: "sync", phase: m.data.phase, lobby: m.data.lobby, players: m.data.players, view: partyViewFor(m, hs, p.authorId) }, { target: pid }).catch(() => {});
}
function partySync(id) {
  const m = messages.get(id), hs = partyHost.get(id);
  if (!m || !hs) return;
  const G = PARTY[m.data.game];
  if (hs.state) {
    m.data.pub = G.view(hs.state, -1);
    partyViews.set(id, partyViewFor(m, hs, me.authorId));
  }
  m.v++;
  render();
  for (const pid of peers.keys()) partySendTo(id, pid);
  if (m.data.phase === "end") celebrate(m);
  scheduleTick(id);
}
function scheduleTick(id) {
  const hs = partyHost.get(id);
  if (!hs) return;
  clearTimeout(hs.timer);
  const m = messages.get(id);
  if (!m || !hs.state?.deadline || m.data.phase !== "play") return;
  hs.timer = setTimeout(() => {
    const G = PARTY[m.data.game];
    const next = G.tick?.(hs.state, Date.now());
    if (!next) { scheduleTick(id); return; }
    hs.state = next;
    if (next.phase === "end") m.data.phase = "end";
    partySync(id);
  }, Math.max(60, hs.state.deadline - Date.now() + 40));
}

function onPartyMessage(d, peerId) {
  if (!d || typeof d !== "object" || typeof d.id !== "string") return;
  const m = messages.get(d.id);
  if (!m || m.kind !== "party") return;
  const sender = peers.get(peerId)?.authorId;
  if (!sender) return;
  if (partyHost.has(d.id)) {
    const G = PARTY[m.data.game];
    if (d.op === "join" && m.data.phase === "lobby") {
      const p = cleanPlayer(d.player);
      if (!p || p.author !== sender || m.data.lobby.some((x) => x.author === sender) || m.data.lobby.length >= G.max) return;
      m.data.lobby = [...m.data.lobby, p];
      partySync(d.id);
    } else if (d.op === "leave" && m.data.phase === "lobby") {
      m.data.lobby = m.data.lobby.filter((x) => x.author !== sender || x.author === me.authorId);
      partySync(d.id);
    } else if (d.op === "act") {
      partyHostAct(d.id, m.data.players.findIndex((x) => x.author === sender), d.act, !!d.act?.draft);
    }
    return;
  }
  if (d.op !== "sync" || sender !== m.data.host.author) return;
  const prev = m.data.phase;
  if (["lobby", "play", "end"].includes(d.phase)) m.data.phase = d.phase;
  const list = (x) => (Array.isArray(x) ? x : []).map(cleanPlayer).filter(Boolean).slice(0, 20);
  m.data.lobby = list(d.lobby);
  m.data.players = list(d.players);
  if (d.view && typeof d.view === "object") partyViews.set(d.id, d.view);
  m.v++;
  render();
  const mePlaying = m.data.players.some((p) => p.author === me.authorId);
  if (prev === "lobby" && m.data.phase === "play" && mePlaying) {
    toast(`${PARTY[m.data.game].name}: si comincia!`);
    jumpTo(d.id);
    notify(m, { force: true });
  }
  if (m.data.phase === "end") celebrate(m);
}

function iWon(m, v) {
  const myIdx = m.data.players.findIndex((p) => p.author === me.authorId);
  if (myIdx < 0 || !v) return false;
  switch (m.data.game) {
    case "rps": case "navale": case "dama": case "briscola": return v.winner === myIdx;
    case "quiz": case "ncc": return v.scores?.[myIdx] > 0 && v.scores[myIdx] === Math.max(...v.scores);
    case "impostore": return v.amImp ? !!v.result?.impWins : !v.result?.impWins;
    case "lupus": return (v.role === "lupo") === (v.winner === "lupi");
    default: return false;
  }
}
function celebrate(m) {
  if (partyCelebrated.has(m.id)) return;
  partyCelebrated.add(m.id);
  if (iWon(m, partyViews.get(m.id))) { fxBurst({ x: innerWidth * .3 }); fxBurst({ x: innerWidth * .7 }); toast("Hai vinto! 🏆"); }
}

function partyPeerLeft(p) {
  for (const m of messages.values()) {
    if (m.kind !== "party" || m.deleted) continue;
    // the host is gone: nobody can run the game anymore
    if (m.data.host.author === p.authorId && (m.data.phase === "lobby" || m.data.phase === "play")) { m.data.phase = "gone"; m.v++; continue; }
    const hs = partyHost.get(m.id);
    if (!hs) continue;
    if (m.data.phase === "lobby" && m.data.lobby.some((x) => x.author === p.authorId)) {
      m.data.lobby = m.data.lobby.filter((x) => x.author !== p.authorId);
      partySync(m.id);
    } else if (m.data.phase === "play" && hs.state) {
      const idx = m.data.players.findIndex((x) => x.author === p.authorId);
      const drop = PARTY[m.data.game].drop;
      if (idx >= 0 && drop) {
        hs.state = drop(hs.state, idx, Date.now());
        if (hs.state.phase === "end") m.data.phase = "end";
        partySync(m.id);
      }
    }
  }
  render();
}

// live countdowns inside game cards
setInterval(() => {
  for (const e of document.querySelectorAll("[data-deadline]")) {
    e.textContent = `${Math.max(0, Math.ceil((Number(e.dataset.deadline) - Date.now()) / 1000))}s`;
  }
}, 500);

$("games-close").addEventListener("click", () => $("games-dlg").close());
$("games-dlg").addEventListener("click", (e) => { if (e.target === $("games-dlg")) $("games-dlg").close(); });

// ---------- UI wiring ----------
function autosize() {
  const t = $("input");
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight, 140) + "px";
}
function setJoinLocked(locked) {
  $("pw-join").hidden = !locked;
  if (!locked) $("pw-join").value = "";
}
function tryJoin() {
  if ($("code").value.includes(LOCK_SUFFIX)) setJoinLocked(true);
  const code = normFull($("code").value);
  if (!code) { $("code").focus(); toast("Inserisci un codice o un link"); return; }
  const locked = !$("pw-join").hidden;
  const pw = locked ? $("pw-join").value : "";
  if (locked && !pw) { $("pw-join").focus(); toast("Serve la password della stanza"); return; }
  enterRoom(code, pw, true, false, parseMax($("code").value));
}

drawRing($("hero-ring"), COLORS.map((color) => ({ color })), { scatter: true, orbit: true });
setupEasterEggs();
buildThemePicker();
renderRecent();

$("nick").value = store.get("crocchio:nick") || "";
{
  const { code, locked, max } = parseHash();
  if (code) {
    $("code").value = code + (max ? `/max${max}` : "");
    setJoinLocked(locked);
    (!store.get("crocchio:nick") ? $("nick") : locked ? $("pw-join") : $("join")).focus();
  }
}

$("pw-toggle").addEventListener("click", () => {
  const wrap = $("pw-wrap");
  wrap.hidden = !wrap.hidden;
  $("pw-toggle").textContent = wrap.hidden ? "Proteggi con una password" : "Niente password";
  if (wrap.hidden) $("pw-new").value = ""; else $("pw-new").focus();
});
$("create").addEventListener("click", () => {
  const locked = !$("pw-wrap").hidden;
  const pw = locked ? $("pw-new").value : "";
  if (locked && !pw) { $("pw-new").focus(); toast("Scrivi la password o toglila"); return; }
  enterRoom(makeCode(), pw, false, true, Number($("max-new").value) || 0);
});
$("join").addEventListener("click", tryJoin);
$("code").addEventListener("input", () => { if ($("code").value.includes(LOCK_SUFFIX)) setJoinLocked(true); });
$("code").addEventListener("keydown", (e) => { if (e.key === "Enter") tryJoin(); });
$("pw-join").addEventListener("keydown", (e) => { if (e.key === "Enter") tryJoin(); });
$("pw-new").addEventListener("keydown", (e) => { if (e.key === "Enter") $("create").click(); });
$("nick").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  normCode($("code").value) ? tryJoin() : $("create").click();
});

$("input").addEventListener("input", () => {
  if ($("input").value === "/") toast(COMMAND_HINT);
  autosize();
  updateSendButton();
  updateMentions();
  const now = Date.now();
  if (actions && peers.size && now - lastTypingSent > 2000 && $("input").value.trim()) {
    lastTypingSent = now;
    actions.typing.send(1).catch(() => {});
  }
});
$("input").addEventListener("keydown", (e) => {
  if (!$("mentions").hidden && (e.key === "Enter" || e.key === "Tab")) { const b = $("mentions").querySelector("button"); if (b) { e.preventDefault(); b.click(); return; } }
  if (e.key === "Enter" && !e.shiftKey && !isTouch() && !e.isComposing) { e.preventDefault(); sendMessage(); }
  if (e.key === "Escape" && replyTo) clearReply();
});
$("input").addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) { e.preventDefault(); sendFiles(files); }
});
$("composer").addEventListener("submit", (e) => { e.preventDefault(); sendMessage(); $("input").focus(); });
$("plus").addEventListener("click", togglePlusMenu);
$("file").addEventListener("change", () => { sendFiles([...$("file").files]); $("file").value = ""; });
$("reply-cancel").addEventListener("click", clearReply);

// drag & drop on desktop
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
$("room").addEventListener("dragenter", (e) => { if (hasFiles(e)) { dragDepth++; $("drop").hidden = false; } });
$("room").addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("drop").hidden = true; } });
$("room").addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
$("room").addEventListener("drop", (e) => {
  e.preventDefault(); dragDepth = 0; $("drop").hidden = true;
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) sendFiles(files);
});

document.addEventListener("pointerdown", (e) => {
  if (!$("actions").hidden && !$("actions").contains(e.target)) hideActions();
  if (!$("plus-menu").hidden && !$("plus-menu").contains(e.target) && !$("plus").contains(e.target)) hidePlusMenu();
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape") hideActions(); });
$("log").addEventListener("scroll", hideActions, { passive: true });

$("people-btn").addEventListener("click", () => {
  const box = $("people");
  box.hidden = !box.hidden;
  $("people-btn").setAttribute("aria-expanded", String(!box.hidden));
});

$("share").addEventListener("click", openInvite);
$("theme-btn").addEventListener("click", () => { applyTheme(theme.id); $("themes").showModal(); });
$("themes-close").addEventListener("click", () => $("themes").close());
$("themes").addEventListener("click", (e) => { if (e.target === $("themes")) $("themes").close(); });
$("share-2").addEventListener("click", openInvite);
$("invite-close").addEventListener("click", () => $("invite").close());
$("invite").addEventListener("click", (e) => { if (e.target === $("invite")) $("invite").close(); });
$("invite-copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(roomUrl(roomCode, !!roomPw)); toast("Link copiato"); $("invite").close(); }
  catch { getSelection().selectAllChildren($("invite-url")); toast("Seleziona e copia il link"); }
});
$("invite-share").addEventListener("click", async () => {
  try { await navigator.share({ title: "Crocchio", text: `Vieni nella stanza ${prettyCode(roomCode)}`, url: roomUrl(roomCode, !!roomPw) }); $("invite").close(); }
  catch {}
});
$("viewer").addEventListener("click", () => $("viewer").close());

$("leave").addEventListener("click", leaveRoom);
window.addEventListener("pagehide", () => { try { room?.leave(); } catch {} });
window.addEventListener("hashchange", () => {
  const { code, locked, max } = parseHash();
  if (code && code !== roomCode) leaveRoom().then(() => { $("code").value = code + (max ? `/max${max}` : ""); setJoinLocked(locked); });
});

// reconnect after sleep or network loss
window.addEventListener("online", () => { updateStatus(); if (roomCode) rejoin("back online"); });
window.addEventListener("offline", updateStatus);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenSince = Date.now(); return; }
  unread = 0;
  if (roomCode) document.title = `${prettyCode(roomCode)} · Crocchio`;
  // phones freeze background tabs; after a long nap the connections are usually gone
  if (roomCode && hiddenSince && Date.now() - hiddenSince > 20000 && peers.size === 0) rejoin("woke up");
  hiddenSince = 0;
});

if ("serviceWorker" in navigator) {
  addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch((e) => console.warn("sw", e)));
}
