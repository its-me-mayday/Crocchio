// DOM for party games. Every string coming from the network goes in through textContent.
import { PARTY, ROLES } from "./party.js";

const h = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = String(text);
  return e;
};
const btn = (label, fn, cls = "btn") => {
  const b = h("button", cls, label);
  b.type = "button";
  if (fn) b.addEventListener("click", fn); else b.disabled = true;
  return b;
};
const countdown = (deadline) => { const s = h("span", "cd"); s.dataset.deadline = deadline; s.textContent = `${Math.max(0, Math.ceil((deadline - Date.now()) / 1000))}s`; return s; };
const RPS_EMOJI = { sasso: "✊", carta: "✋", forbice: "✌️" };
const SUIT = { denari: "🪙", coppe: "🏆", spade: "⚔️", bastoni: "🪵" };
const RANK = (r) => ({ 1: "A", 8: "F", 9: "C", 10: "R" }[r] || String(r));

// ctx: { players, me (index or -1), view, isHost, act(a), name(i), color(i), drafts, sel, rerender }
export function renderParty(bubble, m, ctx) {
  const d = m.data, g = PARTY[d.game];
  bubble.classList.add("party", `party-${d.game}`);
  const head = h("div", "game-head", `${g.emoji} ${g.name}`);
  bubble.append(head);

  if (d.phase === "lobby") return lobby(bubble, d, g, ctx);
  if (d.phase === "gone") { bubble.append(h("div", "game-status", "Partita interrotta: chi la ospitava è uscito.")); return; }
  const v = ctx.view;
  if (!v) { bubble.append(h("div", "game-status", "Partita in corso…")); return; }
  VIEWS[d.game](bubble, v, ctx);
}

function lobby(bubble, d, g, ctx) {
  bubble.append(h("div", "party-rules", g.rules));
  const list = h("div", "party-players");
  for (const p of d.lobby) { const c = h("span", "pchip", p.name); c.style.setProperty("--pc", p.color); list.append(c); }
  bubble.append(list);
  const need = g.min > d.lobby.length ? `Servono almeno ${g.min} giocatori` : g.max === d.lobby.length ? "Al completo" : `${d.lobby.length} su ${g.max === 2 ? 2 : `max ${g.max}`}`;
  bubble.append(h("div", "game-status", need));
  const row = h("div", "game-btns");
  if (ctx.isHost) {
    row.append(btn("Inizia", d.lobby.length >= g.min ? ctx.start : null, "btn go"), btn("Annulla", ctx.cancel));
  } else if (ctx.inLobby) row.append(btn("Esci dalla partita", ctx.leave));
  else if (d.lobby.length < g.max) row.append(btn("Partecipa", ctx.join, "btn go"));
  bubble.append(row);
}

const scoreboard = (scores, ctx) => {
  const wrap = h("div", "board-scores");
  scores.map((s, i) => [s, i]).sort((a, b) => b[0] - a[0]).forEach(([s, i], rank) => {
    const r = h("div", "srow");
    const n = h("span", "sname", `${rank === 0 && s > 0 ? "🏆 " : ""}${ctx.name(i)}`); n.style.setProperty("--pc", ctx.color(i));
    r.append(n, h("b", null, s));
    wrap.append(r);
  });
  return wrap;
};
const winLine = (txt) => h("div", "game-status big", txt);

const VIEWS = {
  rps(b, v, ctx) {
    const sc = h("div", "rps-score");
    sc.append(h("span", null, ctx.name(0)), h("b", null, `${v.score[0]} – ${v.score[1]}`), h("span", null, ctx.name(1)));
    b.append(sc);
    if (v.last) {
      const l = h("div", "rps-last");
      l.append(h("span", "big-e", RPS_EMOJI[v.last.picks[0]]), h("span", null, v.last.w === -1 ? "pari" : `punto a ${ctx.name(v.last.w)}`), h("span", "big-e", RPS_EMOJI[v.last.picks[1]]));
      b.append(l);
    }
    if (v.phase === "end") { b.append(winLine(v.winner === ctx.me ? "Hai vinto! 🎉" : `Ha vinto ${ctx.name(v.winner)} 🏆`)); return; }
    if (ctx.me < 0) { b.append(h("div", "game-status", `Round ${v.round}: stanno scegliendo…`)); return; }
    if (v.mine) { b.append(h("div", "game-status", `Hai scelto ${RPS_EMOJI[v.mine]} · aspetto ${ctx.name(1 - ctx.me)}`)); return; }
    const row = h("div", "rps-pick");
    for (const k of ["sasso", "carta", "forbice"]) { const x = btn(RPS_EMOJI[k], () => ctx.act({ pick: k }), "rps-btn"); x.setAttribute("aria-label", k); row.append(x); }
    b.append(h("div", "game-status", `Round ${v.round}: scegli!`), row);
  },

  impostore(b, v, ctx) {
    const card = h("div", "secret");
    if (v.phase === "end") card.append(h("span", null, `La parola era «${v.word}»`));
    else if (!v.playing) card.append(h("span", null, `Categoria: ${v.category}`));
    else if (v.amImp) card.append(h("b", null, "Sei l'impostore 🤫"), h("span", null, `Categoria: ${v.category}. Bluffa!`));
    else card.append(h("span", null, "La parola è"), h("b", null, v.word));
    b.append(card);
    if (v.clues.length) {
      const ul = h("div", "clues");
      for (const c of v.clues) { const r = h("div", "clue"); const n = h("b", null, ctx.name(c.p)); n.style.setProperty("--pc", ctx.color(c.p)); r.append(n, h("span", null, c.text)); ul.append(r); }
      b.append(ul);
    }
    if (v.phase === "clues") {
      const st = h("div", "game-status");
      if (v.turnP === ctx.me) {
        st.append("Tocca a te: un indizio di una parola · ", countdown(v.deadline));
        b.append(st, inputRow(ctx, "imp-clue", "Il tuo indizio", (t) => ctx.act({ clue: t })));
      } else { st.append(`Giro ${v.round} di ${v.rounds} · tocca a ${ctx.name(v.turnP)} · `, countdown(v.deadline)); b.append(st); }
    } else if (v.phase === "vote") {
      const st = h("div", "game-status"); st.append(`Chi è l'impostore? ${v.voted.length} hanno votato · `, countdown(v.deadline)); b.append(st);
      if (ctx.me >= 0 && v.myVote === null && !v.out.includes(ctx.me)) b.append(pickPlayers(ctx, (i) => i !== ctx.me && !v.out.includes(i), (i) => ctx.act({ vote: i })));
      else if (v.myVote !== null) b.append(h("div", "game-status", `Hai votato ${ctx.name(v.myVote)}`));
    } else if (v.phase === "guess") {
      const st = h("div", "game-status");
      st.append(`Preso! L'impostore era ${ctx.name(v.imp)}: ora prova a indovinare la parola · `, countdown(v.deadline)); b.append(st);
      if (v.amImp) b.append(inputRow(ctx, "imp-guess", "La parola è…", (t) => ctx.act({ guess: t })));
    } else {
      const r = v.result || {};
      const txt = r.impLeft ? "L'impostore è uscito: vince il gruppo!"
        : r.caught ? (r.guessedRight ? `${ctx.name(v.imp)} è stato scoperto ma ha indovinato «${r.guess}»: vince l'impostore! 🕵️` : `Scoperto! ${ctx.name(v.imp)} era l'impostore: vince il gruppo! 🎉`)
        : `L'impostore era ${ctx.name(v.imp)} e l'ha fatta franca! 🕵️`;
      b.append(winLine(txt));
    }
  },

  quiz(b, v, ctx) {
    if (v.phase === "end") { b.append(winLine("Classifica finale")); b.append(scoreboard(v.scores, ctx)); return; }
    const top = h("div", "game-status"); top.append(`Domanda ${v.n} di ${v.total}`);
    if (v.phase === "q") top.append(" · ", countdown(v.deadline));
    b.append(top, h("div", "quiz-q", v.q));
    const grid = h("div", "quiz-opts");
    v.opts.forEach((o, i) => {
      const can = v.phase === "q" && v.playing && v.mine === null;
      const x = btn(o, can ? () => ctx.act({ answer: i }) : null, "quiz-opt");
      x.disabled = !can;
      if (v.mine === i) x.classList.add("mine");
      if (v.correct === i) x.classList.add("right");
      else if (v.correct !== null && v.mine === i) x.classList.add("wrong");
      grid.append(x);
    });
    b.append(grid);
    if (v.phase === "q") b.append(h("div", "game-status small", `${v.answered} hanno risposto`));
    else {
      const g = v.gains?.[ctx.me];
      if (ctx.me >= 0) b.append(h("div", "game-status", g ? `+${g} punti! ⚡` : v.mine === null ? "Tempo scaduto ⏰" : "Sbagliato 😬"));
      b.append(scoreboard(v.scores, ctx));
    }
  },

  ncc(b, v, ctx) {
    if (v.phase === "end") { b.append(winLine("Classifica finale")); b.append(scoreboard(v.scores, ctx)); return; }
    const top = h("div", "ncc-top");
    top.append(h("span", "ncc-letter", v.letter), h("span", null, `Round ${v.round} di ${v.rounds}`));
    if (v.phase === "write") top.append(countdown(v.deadline));
    b.append(top);
    if (v.phase === "write") {
      if (v.stoppedBy !== null) b.append(h("div", "game-status", `🛑 STOP di ${ctx.name(v.stoppedBy)}! Ultimi secondi…`));
      if (v.playing) {
        const form = h("div", "ncc-form");
        v.cats.forEach((c, i) => {
          const key = `ncc-${ctx.id}-${v.round}-${i}`;
          const inp = h("input", "field");
          inp.placeholder = `${c} con ${v.letter}`; inp.maxLength = 30; inp.dataset.fkey = key;
          inp.value = ctx.drafts.get(key) || "";
          inp.addEventListener("input", () => { ctx.drafts.set(key, inp.value); ctx.draft(v.cats.map((_, j) => ctx.drafts.get(`ncc-${ctx.id}-${v.round}-${j}`) || "")); });
          const lab = h("label", "ncc-row"); lab.append(h("span", null, c), inp);
          form.append(lab);
        });
        b.append(form, btn("🛑 STOP", v.stoppedBy === null ? () => ctx.act({ stop: true }) : null, "btn go"));
      } else b.append(h("div", "game-status", `${v.filled} stanno scrivendo…`));
      return;
    }
    const t = v.table;
    const table = h("table", "ncc-table");
    const hr = h("tr"); hr.append(h("th", null, ""), ...v.cats.map((c) => h("th", null, c.split(" ")[0]))); table.append(hr);
    t.rows.forEach((row, p) => {
      const tr = h("tr");
      const n = h("th", null, ctx.name(p)); n.style.setProperty("--pc", ctx.color(p)); tr.append(n);
      v.cats.forEach((_, c) => { const td = h("td", t.pts[p][c] ? "ok" : "no"); td.append(h("span", null, row[c] || "—"), h("small", null, t.pts[p][c] ? `+${t.pts[p][c]}` : "")); tr.append(td); });
      table.append(tr);
    });
    const wrap = h("div", "ncc-scroll"); wrap.append(table);
    b.append(wrap, scoreboard(v.scores, ctx));
  },

  lupus(b, v, ctx) {
    const top = h("div", "game-status");
    top.append(v.phase === "end" ? "Fine partita" : v.phase === "night" ? `🌙 Notte ${v.day} · ` : `☀️ Giorno ${v.day}: discutete in chat e votate · `);
    if (v.phase !== "end") top.append(countdown(v.deadline));
    b.append(top);
    if (v.playing) {
      const card = h("div", "secret");
      card.append(h("span", null, "Il tuo ruolo"), h("b", null, ROLES[v.role]));
      if (v.role === "lupo") { const mates = v.roles.map((r, i) => (r === "lupo" && i !== ctx.me ? ctx.name(i) : null)).filter(Boolean); if (mates.length) card.append(h("span", null, `Il tuo branco: ${mates.join(", ")}`)); }
      if (!v.alive[ctx.me]) card.append(h("span", null, "Sei fuori dal gioco 👻 (puoi guardare)"));
      b.append(card);
    }
    const alive = h("div", "party-players");
    ctx.players.forEach((p, i) => {
      const c = h("span", "pchip" + (v.alive[i] ? "" : " dead"), `${p.name}${v.roles[i] ? ` · ${ROLES[v.roles[i]].split(" ")[0]}` : ""}`);
      c.style.setProperty("--pc", p.color); alive.append(c);
    });
    b.append(alive);
    const me = ctx.me, meAlive = me >= 0 && v.alive[me];
    if (v.phase === "night" && meAlive) {
      if (v.role === "lupo") {
        b.append(h("div", "game-status", v.myKill !== null ? `Hai scelto ${ctx.name(v.myKill)}` : "Chi sbranate stanotte?"));
        if (v.myKill === null) b.append(pickPlayers(ctx, (i) => v.alive[i] && v.roles[i] !== "lupo", (i) => ctx.act({ kill: i }), "🐺"));
      } else if (v.role === "veggente") {
        const seen = Object.entries(v.seen || {});
        if (seen.length) b.append(h("div", "game-status small", seen.map(([i, r]) => `${ctx.name(Number(i))}: ${ROLES[r]}`).join(" · ")));
        if (!v.seerDone) { b.append(h("div", "game-status", "Di chi vuoi scoprire il ruolo?")); b.append(pickPlayers(ctx, (i) => v.alive[i] && i !== me && !(i in (v.seen || {})), (i) => ctx.act({ see: i }), "🔮")); }
        else b.append(h("div", "game-status", "Fatto. Aspetta l'alba…"));
      } else b.append(h("div", "game-status", "Dormi tranquillo… o forse no 😴"));
    }
    if (v.phase === "day" && meAlive) {
      if (v.myVote === null) { b.append(h("div", "game-status", `Chi eliminate? (${v.voted} voti)`)); b.append(pickPlayers(ctx, (i) => v.alive[i] && i !== me, (i) => ctx.act({ vote: i }), "⚖️")); }
      else b.append(h("div", "game-status", `Hai votato ${ctx.name(v.myVote)} · ${v.voted} voti`));
    }
    const log = h("div", "lupus-log");
    for (const line of v.log) log.append(h("div", null, line.replace(/\{(\d+)\}/g, (_, i) => ctx.name(Number(i)))));
    b.append(log);
    if (v.phase === "end") b.append(winLine(v.winner === "lupi" ? "Vincono i lupi! 🐺" : "Vince il villaggio! 🎉"));
  },

  navale(b, v, ctx) {
    const me = ctx.me;
    const grid = (opts) => {
      const g = h("div", "sea");
      for (let i = 0; i < v.size * v.size; i++) {
        const c = h("button", "sea-cell"); c.type = "button";
        const shot = opts.shots?.[i];
        if (opts.ships?.includes(i)) c.classList.add("ship");
        if (opts.sunk?.includes(i)) c.classList.add("sunk");
        if (shot === true) c.classList.add("hit");
        if (shot === false) c.classList.add("miss");
        if (v.last && v.last.cell === i && opts.lastFor === v.last.p) c.classList.add("last");
        if (opts.fire && shot === undefined) c.addEventListener("click", () => ctx.act({ fire: i }));
        else c.disabled = true;
        g.append(c);
      }
      return g;
    };
    if (v.phase === "setup") {
      if (me < 0) { b.append(h("div", "game-status", "Stanno schierando le flotte…")); return; }
      b.append(h("div", "game-status", v.ready[me] ? `Pronto! Aspetto ${ctx.name(1 - me)}…` : "La tua flotta: rimescolala o conferma"));
      b.append(grid({ ships: v.myShips }));
      if (!v.ready[me]) { const r = h("div", "game-btns"); r.append(btn("🔀 Rimescola", () => ctx.act({ shuffle: true })), btn("Pronto", () => ctx.act({ ready: true }), "btn go")); b.append(r); }
      return;
    }
    const status = v.phase === "end" ? (v.winner === me ? "Hai affondato tutta la flotta! 🎉" : `Ha vinto ${ctx.name(v.winner)} 🏆`)
      : v.turn === me ? "Tocca a te: spara!" : `Tocca a ${ctx.name(v.turn)}`;
    b.append(h("div", v.phase === "end" ? "game-status big" : "game-status", status));
    if (v.last) b.append(h("div", "game-status small", `${ctx.name(v.last.p)} ha sparato: ${v.last.hit ? "colpito! 💥" : "acqua 🌊"}`));
    if (me < 0) { b.append(h("div", "sea-label", ctx.name(1)), grid({ shots: v.oppShots, sunk: v.oppSunk, lastFor: 0 })); return; }
    b.append(h("div", "sea-label", `Flotta di ${ctx.name(1 - me)}`), grid({ shots: v.oppShots, sunk: v.oppSunk, ships: v.oppShips || [], fire: v.phase === "fire" && v.turn === me, lastFor: me }));
    b.append(h("div", "sea-label", "La tua flotta"), grid({ ships: v.myShips, shots: v.myShots, sunk: v.mySunk, lastFor: 1 - me }));
  },

  dama(b, v, ctx) {
    const me = ctx.me, flip = me === 1;
    const status = v.phase === "end" ? (v.winner === me ? "Hai vinto! 🎉" : `Ha vinto ${ctx.name(v.winner)} 🏆`)
      : v.turn === me ? (v.chain !== null ? "Continua a mangiare!" : v.moves.some((x) => x.cap !== undefined) ? "Tocca a te: devi mangiare" : "Tocca a te") : `Tocca a ${ctx.name(v.turn)}`;
    b.append(h("div", v.phase === "end" ? "game-status big" : "game-status", status));
    const sel = ctx.sel.get(ctx.id) ?? (v.chain ?? null);
    const targets = sel !== null ? v.moves.filter((x) => x.from === sel).map((x) => x.to) : [];
    const movable = new Set(v.moves.map((x) => x.from));
    const board = h("div", "dama");
    for (let k = 0; k < 64; k++) {
      const i = flip ? 63 - k : k;
      const r = Math.floor(i / 8), c = i % 8;
      const cell = h("button", "dsq" + ((r + c) % 2 ? " dark" : "")); cell.type = "button";
      const pc = v.board[i];
      if (pc) { const piece = h("span", "piece" + (pc.k ? " king" : ""), pc.k ? "♛" : ""); piece.style.setProperty("--pc", ctx.color(pc.p)); cell.append(piece); }
      if (v.last && (v.last.from === i || v.last.to === i)) cell.classList.add("last");
      if (sel === i) cell.classList.add("sel");
      if (targets.includes(i)) { cell.classList.add("target"); cell.addEventListener("click", () => { ctx.sel.delete(ctx.id); ctx.act({ from: sel, to: i }); }); }
      else if (movable.has(i)) { cell.classList.add("can"); cell.addEventListener("click", () => { ctx.sel.set(ctx.id, i); ctx.rerender(); }); }
      else cell.disabled = true;
      board.append(cell);
    }
    b.append(board);
  },

  briscola(b, v, ctx) {
    const me = ctx.me;
    const card = (cd, fn) => {
      const e = h(fn ? "button" : "div", `card s-${cd.s}`);
      if (fn) { e.type = "button"; e.addEventListener("click", fn); }
      e.append(h("b", null, RANK(cd.r)), h("span", null, SUIT[cd.s]));
      e.setAttribute("aria-label", `${RANK(cd.r)} di ${cd.s}`);
      return e;
    };
    const info = h("div", "bris-info");
    const tr = h("div", "bris-trump"); tr.append(h("small", null, "Briscola"), card(v.trump));
    info.append(tr, h("div", "game-status small", `Mazzo: ${v.deckLeft} · prese ${ctx.name(0)} ${v.taken[0]}, ${ctx.name(1)} ${v.taken[1]}`));
    b.append(info);
    if (v.phase === "end") {
      const p = v.points || [0, 0];
      b.append(winLine(v.winner === -1 ? `Pareggio 60 a 60!` : `${v.winner === me ? "Hai vinto" : `Vince ${ctx.name(v.winner)}`} ${Math.max(...p)} a ${Math.min(...p)} 🎉`));
      return;
    }
    const table = h("div", "bris-table");
    if (v.table.length) for (const t of v.table) { const w = h("div", "played"); w.append(card(t.card), h("small", null, ctx.name(t.p))); table.append(w); }
    else if (v.lastTrick) { table.append(h("div", "game-status small", `Presa di ${ctx.name(v.lastTrick.w)}:`)); for (const t of v.lastTrick.cards) table.append(card(t.card)); }
    b.append(table);
    b.append(h("div", "game-status", v.turn === me ? "Tocca a te: gioca una carta" : `Tocca a ${ctx.name(v.turn)}`));
    if (me >= 0) {
      const hand = h("div", "bris-hand");
      v.hand.forEach((cd, i) => hand.append(card(cd, v.turn === me ? () => ctx.act({ play: i }) : null)));
      b.append(hand);
    }
  },
};

function pickPlayers(ctx, allow, fn, emoji = "") {
  const row = h("div", "pick-row");
  ctx.players.forEach((p, i) => {
    if (!allow(i)) return;
    const x = btn(`${emoji ? emoji + " " : ""}${p.name}`, () => fn(i), "pchip pick");
    x.style.setProperty("--pc", p.color);
    row.append(x);
  });
  return row;
}

function inputRow(ctx, key, placeholder, onSend) {
  const fkey = `${key}-${ctx.id}`;
  const row = h("form", "party-input");
  const inp = h("input", "field"); inp.placeholder = placeholder; inp.maxLength = 40; inp.dataset.fkey = fkey;
  inp.value = ctx.drafts.get(fkey) || "";
  inp.addEventListener("input", () => ctx.drafts.set(fkey, inp.value));
  const send = h("button", "btn go", "Invia"); send.type = "submit";
  row.append(inp, send);
  row.addEventListener("submit", (e) => { e.preventDefault(); const t = inp.value.trim(); if (!t) return; ctx.drafts.delete(fkey); onSend(t); });
  return row;
}

export function partySnippet(m) {
  const g = PARTY[m.data?.game];
  return g ? `${g.emoji} ${g.name}` : "🎮 Gioco";
}
