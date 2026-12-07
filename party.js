// Party games. The host's browser runs the state; every player only receives view(state, theirIndex).
// Everything here is pure logic: no DOM, no network.

const rand = (n) => Math.floor(Math.random() * n);
const pick = (a) => a[rand(a.length)];
const shuffle = (a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const norm = (s) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
const clip = (s, n) => String(s ?? "").replace(/[\u0000-\u001F]/g, "").trim().slice(0, n);
function tally(votes, n) {
  const c = Array(n).fill(0);
  for (const t of Object.values(votes)) if (Number.isInteger(t) && t >= 0 && t < n) c[t]++;
  const max = Math.max(0, ...c);
  const top = c.map((v, i) => (v === max && max > 0 ? i : -1)).filter((i) => i >= 0);
  return { counts: c, top };
}

// ---------------------------------------------------------------- sasso carta forbice
const RPS = ["sasso", "carta", "forbice"];
const BEATS = { sasso: "forbice", carta: "sasso", forbice: "carta" };
const rps = {
  name: "Sasso carta forbice", emoji: "✊", min: 2, max: 2,
  rules: "Al meglio di tre. Scegli in segreto: si scopre quando avete scelto entrambi.",
  start: () => ({ phase: "pick", round: 1, picks: [null, null], score: [0, 0], last: null, winner: null }),
  act(s, p, a) {
    if (s.phase !== "pick" || s.picks[p] || !RPS.includes(a?.pick)) return null;
    const picks = s.picks.slice(); picks[p] = a.pick;
    if (!picks[0] || !picks[1]) return { ...s, picks };
    const w = picks[0] === picks[1] ? -1 : BEATS[picks[0]] === picks[1] ? 0 : 1;
    const score = s.score.slice(); if (w >= 0) score[w]++;
    const winner = score[0] === 2 ? 0 : score[1] === 2 ? 1 : null;
    return { ...s, picks: [null, null], score, last: { picks, w }, round: s.round + 1, phase: winner === null ? "pick" : "end", winner };
  },
  drop: (s, p) => ({ ...s, phase: "end", winner: 1 - p }),
  view: (s, p) => ({ phase: s.phase, round: s.round, score: s.score, last: s.last, mine: p >= 0 ? s.picks[p] : null, ready: s.picks.map(Boolean), winner: s.winner }),
};

// ---------------------------------------------------------------- impostore
const IMP_WORDS = [
  ["Cibo", "carbonara"], ["Cibo", "tiramisù"], ["Cibo", "supplì"], ["Cibo", "lasagna"], ["Cibo", "cornetto"], ["Cibo", "gelato"],
  ["Luoghi", "spiaggia"], ["Luoghi", "ospedale"], ["Luoghi", "aeroporto"], ["Luoghi", "biblioteca"], ["Luoghi", "palestra"], ["Luoghi", "cinema"],
  ["Animali", "giraffa"], ["Animali", "pinguino"], ["Animali", "gatto"], ["Animali", "squalo"], ["Animali", "formica"], ["Animali", "gufo"],
  ["Oggetti", "ombrello"], ["Oggetti", "chitarra"], ["Oggetti", "frigorifero"], ["Oggetti", "spazzolino"], ["Oggetti", "candela"], ["Oggetti", "zaino"],
  ["Mestieri", "pompiere"], ["Mestieri", "dentista"], ["Mestieri", "pizzaiolo"], ["Mestieri", "astronauta"], ["Mestieri", "maestro"],
  ["Sport", "calcio"], ["Sport", "nuoto"], ["Sport", "sci"], ["Sport", "tennis"], ["Sport", "pallavolo"],
  ["Roma", "Colosseo"], ["Roma", "Fontana di Trevi"], ["Roma", "Trastevere"], ["Roma", "metro"], ["Roma", "Vespa"],
];
const CLUE_MS = 45000, VOTE_MS = 60000, GUESS_MS = 30000;
const impostore = {
  name: "Impostore", emoji: "🕵️", min: 3, max: 12,
  rules: "Tutti hanno la stessa parola tranne l'impostore, che sa solo la categoria. A turno date un indizio di una parola, poi votate chi bluffa.",
  start(players, now) {
    const [category, word] = pick(IMP_WORDS);
    const order = shuffle(players.map((_, i) => i));
    return { phase: "clues", category, word, imp: rand(players.length), order, turn: 0, rounds: 2, clues: [], votes: {}, out: [], deadline: now + CLUE_MS, n: players.length, result: null };
  },
  who: (s) => s.order[s.turn % s.order.length],
  act(s, p, a, now) {
    if (s.phase === "clues" && a?.clue !== undefined && impostore.who(s) === p) {
      const text = clip(a.clue, 40).split(/\s+/)[0];
      if (!text) return null;
      return impostore.advance({ ...s, clues: [...s.clues, { p, text }] }, now);
    }
    if (s.phase === "vote" && Number.isInteger(a?.vote) && a.vote !== p && a.vote >= 0 && a.vote < s.n && !(p in s.votes) && !s.out.includes(p)) {
      const votes = { ...s.votes, [p]: a.vote };
      const voters = s.order.filter((i) => !s.out.includes(i)).length;
      return Object.keys(votes).length >= voters ? impostore.count({ ...s, votes }, now) : { ...s, votes };
    }
    if (s.phase === "guess" && p === s.imp && typeof a?.guess === "string") {
      const right = norm(a.guess) === norm(s.word);
      return { ...s, phase: "end", result: { ...s.result, guess: clip(a.guess, 40), guessedRight: right, impWins: right } };
    }
    return null;
  },
  advance(s, now) {
    let turn = s.turn + 1;
    while (turn < s.order.length * s.rounds && s.out.includes(s.order[turn % s.order.length])) turn++;
    if (turn >= s.order.length * s.rounds) return { ...s, turn, phase: "vote", deadline: now + VOTE_MS };
    return { ...s, turn, deadline: now + CLUE_MS };
  },
  count(s, now) {
    const { counts, top } = tally(s.votes, s.n);
    const caught = top.length === 1 && top[0] === s.imp;
    const result = { counts, accused: top.length === 1 ? top[0] : null, caught, impWins: !caught };
    return caught ? { ...s, phase: "guess", result, deadline: now + GUESS_MS } : { ...s, phase: "end", result };
  },
  tick(s, now) {
    if (s.phase === "end" || now < s.deadline) return null;
    if (s.phase === "clues") return impostore.advance({ ...s, clues: [...s.clues, { p: impostore.who(s), text: "…" }] }, now);
    if (s.phase === "vote") return impostore.count(s, now);
    if (s.phase === "guess") return { ...s, phase: "end", result: { ...s.result, guessedRight: false, impWins: false } };
    return null;
  },
  drop(s, p, now) {
    if (p === s.imp) return { ...s, phase: "end", result: { impLeft: true, impWins: false } };
    const out = [...s.out, p];
    const next = { ...s, out };
    return s.phase === "clues" && impostore.who(s) === p ? impostore.advance(next, now) : next;
  },
  view(s, p) {
    const end = s.phase === "end";
    return {
      phase: s.phase, category: s.category, deadline: s.deadline, clues: s.clues, out: s.out,
      word: end || (p >= 0 && p !== s.imp) ? s.word : null, amImp: p >= 0 && p === s.imp, playing: p >= 0,
      turnP: s.phase === "clues" ? impostore.who(s) : null, round: Math.min(s.rounds, Math.floor(s.turn / s.order.length) + 1), rounds: s.rounds,
      voted: Object.keys(s.votes).map(Number), myVote: p in s.votes ? s.votes[p] : null,
      imp: end || s.phase === "guess" ? s.imp : null, result: s.result,
    };
  },
};

// ---------------------------------------------------------------- quiz
const QUIZ = [
  ["Quanti sono i colli di Roma?", ["Cinque", "Sette", "Nove", "Dodici"], 1],
  ["Chi ha dipinto la Cappella Sistina?", ["Raffaello", "Leonardo", "Michelangelo", "Caravaggio"], 2],
  ["Qual è il fiume di Roma?", ["Arno", "Po", "Tevere", "Adige"], 2],
  ["In che anno è caduto il Muro di Berlino?", ["1985", "1989", "1991", "1993"], 1],
  ["Quante zampe ha un ragno?", ["Sei", "Otto", "Dieci", "Dodici"], 1],
  ["Qual è il pianeta più grande del sistema solare?", ["Saturno", "Nettuno", "Giove", "Urano"], 2],
  ["Chi ha scritto la Divina Commedia?", ["Petrarca", "Boccaccio", "Dante", "Manzoni"], 2],
  ["Qual è la capitale dell'Australia?", ["Sydney", "Melbourne", "Canberra", "Perth"], 2],
  ["Quanti giocatori ha una squadra di calcio in campo?", ["Nove", "Dieci", "Undici", "Dodici"], 2],
  ["Che cosa misura un sismografo?", ["Vento", "Terremoti", "Pioggia", "Pressione"], 1],
  ["Qual è il simbolo chimico dell'oro?", ["Ag", "Au", "Or", "Go"], 1],
  ["In quale città si trova la Torre pendente?", ["Pisa", "Firenze", "Lucca", "Siena"], 0],
  ["Quante sono le regioni italiane?", ["18", "19", "20", "21"], 2],
  ["Chi ha formulato la teoria della relatività?", ["Newton", "Einstein", "Galileo", "Bohr"], 1],
  ["Qual è l'oceano più grande?", ["Atlantico", "Indiano", "Pacifico", "Artico"], 2],
  ["Il carbonara tradizionale si fa con…", ["Pancetta", "Guanciale", "Prosciutto", "Speck"], 1],
  ["Quanti minuti dura una partita di calcio (tempi regolamentari)?", ["80", "90", "100", "120"], 1],
  ["Qual è l'animale più veloce sulla terraferma?", ["Leone", "Ghepardo", "Antilope", "Cavallo"], 1],
  ["Da quale paese viene il sushi?", ["Cina", "Corea", "Giappone", "Thailandia"], 2],
  ["Quante note ha la scala musicale?", ["Cinque", "Sette", "Otto", "Dodici"], 1],
  ["Chi ha inventato il telefono (riconosciuto dal Congresso USA nel 2002)?", ["Bell", "Meucci", "Edison", "Marconi"], 1],
  ["Qual è il vulcano attivo più alto d'Europa?", ["Vesuvio", "Stromboli", "Etna", "Teide"], 2],
  ["In che anno l'uomo è sbarcato sulla Luna?", ["1965", "1969", "1972", "1975"], 1],
  ["Qual è il gas più presente nell'aria?", ["Ossigeno", "Azoto", "Anidride carbonica", "Argon"], 1],
  ["Quanti lati ha un esagono?", ["Cinque", "Sei", "Sette", "Otto"], 1],
  ["Come si chiama il linguaggio delle pagine web?", ["HTML", "SQL", "C++", "Python"], 0],
  ["Qual è la montagna più alta d'Italia?", ["Monte Rosa", "Cervino", "Monte Bianco", "Gran Paradiso"], 2],
  ["Chi ha scoperto la penicillina?", ["Pasteur", "Fleming", "Koch", "Curie"], 1],
  ["Quante ossa ha un adulto, circa?", ["106", "206", "306", "406"], 1],
  ["Qual è la lingua più parlata al mondo come madrelingua?", ["Inglese", "Spagnolo", "Cinese mandarino", "Hindi"], 2],
  ["Che cosa fotografa un'ecografia?", ["Con raggi X", "Con ultrasuoni", "Con magneti", "Con luce"], 1],
  ["Quale di questi non è un pianeta?", ["Marte", "Venere", "Plutone", "Mercurio"], 2],
  ["Il Colosseo si chiamava anche…", ["Anfiteatro Flavio", "Circo Massimo", "Pantheon", "Ara Pacis"], 0],
  ["In che città è nato Leonardo da Vinci, circa?", ["Firenze", "Vinci", "Milano", "Pisa"], 1],
  ["Qual è il numero romano di 50?", ["C", "D", "L", "X"], 2],
  ["Quante stelle ci sono nella bandiera dell'UE?", ["10", "12", "15", "27"], 1],
  ["Che animale è Bambi?", ["Lepre", "Cerbiatto", "Volpe", "Scoiattolo"], 1],
  ["Qual è il metallo liquido a temperatura ambiente?", ["Piombo", "Mercurio", "Stagno", "Zinco"], 1],
  ["In quale mare si trova la Sardegna?", ["Adriatico", "Ionio", "Tirreno", "Ligure"], 2],
  ["Quanti cuori ha un polpo?", ["Uno", "Due", "Tre", "Quattro"], 2],
];
const Q_MS = 15000, REVEAL_MS = 4500, Q_COUNT = 8;
const quiz = {
  name: "Quiz a tempo", emoji: "🧠", min: 1, max: 20,
  rules: "Otto domande, 15 secondi ciascuna. Più rispondi in fretta, più punti fai.",
  start: (players, now) => ({ phase: "q", qs: shuffle(QUIZ).slice(0, Q_COUNT), qi: 0, answers: {}, gains: {}, scores: players.map(() => 0), n: players.length, started: now, deadline: now + Q_MS, out: [] }),
  act(s, p, a, now) {
    if (s.phase !== "q" || p in s.answers || !Number.isInteger(a?.answer) || a.answer < 0 || a.answer > 3) return null;
    const answers = { ...s.answers, [p]: { a: a.answer, left: Math.max(0, s.deadline - now) } };
    const next = { ...s, answers };
    return Object.keys(answers).length + s.out.length >= s.n ? quiz.reveal(next, now) : next;
  },
  reveal(s, now) {
    const c = s.qs[s.qi][2];
    const gains = {}, scores = s.scores.slice();
    for (const [p, { a, left }] of Object.entries(s.answers)) {
      const g = a === c ? 100 + Math.round(400 * left / Q_MS) : 0;
      gains[p] = g; scores[p] += g;
    }
    return { ...s, phase: "reveal", gains, scores, deadline: now + REVEAL_MS };
  },
  tick(s, now) {
    if (s.phase === "end" || now < s.deadline) return null;
    if (s.phase === "q") return quiz.reveal(s, now);
    if (s.qi + 1 >= s.qs.length) return { ...s, phase: "end" };
    return { ...s, phase: "q", qi: s.qi + 1, answers: {}, gains: {}, deadline: now + Q_MS };
  },
  drop: (s, p) => ({ ...s, out: [...s.out, p] }),
  view(s, p) {
    const [q, opts, c] = s.qs[s.qi];
    return {
      phase: s.phase, n: s.qi + 1, total: s.qs.length, q, opts, deadline: s.deadline, scores: s.scores,
      mine: p >= 0 && p in s.answers ? s.answers[p].a : null, answered: Object.keys(s.answers).length,
      correct: s.phase === "q" ? null : c, gains: s.phase === "q" ? null : s.gains, playing: p >= 0,
    };
  },
};

// ---------------------------------------------------------------- nomi, cose, città
const NCC_CATS = ["Nome", "Cosa", "Città", "Animale", "Frutta o verdura"];
const NCC_LETTERS = "ABCDEFGILMNOPRSTV".split("");
const WRITE_MS = 90000, STOP_MS = 6000, REVIEW_MS = 9000;
const ncc = {
  name: "Nomi, cose, città", emoji: "✍️", min: 2, max: 12,
  rules: "Esce una lettera: scrivi un nome, una cosa, una città, un animale e un frutto o verdura. Chi finisce per primo può dire STOP. Risposta unica 10 punti, uguale a un altro 5.",
  start: (players, now) => ({ phase: "write", round: 1, rounds: 3, letters: shuffle(NCC_LETTERS), answers: {}, deadline: now + WRITE_MS, scores: players.map(() => 0), n: players.length, table: null, stoppedBy: null }),
  letter: (s) => s.letters[s.round - 1],
  act(s, p, a, now) {
    if (s.phase !== "write") return null;
    if (Array.isArray(a?.draft)) {
      return { ...s, answers: { ...s.answers, [p]: NCC_CATS.map((_, i) => clip(a.draft[i], 30)) } };
    }
    if (a?.stop && s.stoppedBy === null) {
      const mine = s.answers[p] || [];
      if (mine.filter(Boolean).length < NCC_CATS.length) return null;
      return { ...s, stoppedBy: p, deadline: Math.min(s.deadline, now + STOP_MS) };
    }
    return null;
  },
  score(s, now) {
    const L = norm(ncc.letter(s)).charAt(0);
    const rows = Array.from({ length: s.n }, (_, p) => (s.answers[p] || []).slice(0, NCC_CATS.length));
    const pts = rows.map(() => Array(NCC_CATS.length).fill(0));
    NCC_CATS.forEach((_, c) => {
      const valid = rows.map((r) => { const v = norm(r[c]); return v.length >= 2 && v.charAt(0) === L ? v : null; });
      const filled = valid.filter(Boolean).length;
      valid.forEach((v, p) => {
        if (!v) return;
        const same = valid.filter((x) => x === v).length;
        pts[p][c] = filled === 1 ? 20 : same > 1 ? 5 : 10;
      });
    });
    const scores = s.scores.map((sc, p) => sc + pts[p].reduce((a, b) => a + b, 0));
    return { ...s, phase: "review", table: { rows, pts, letter: ncc.letter(s) }, scores, deadline: now + REVIEW_MS };
  },
  tick(s, now) {
    if (s.phase === "end" || now < s.deadline) return null;
    if (s.phase === "write") return ncc.score(s, now);
    if (s.round >= s.rounds) return { ...s, phase: "end" };
    return { ...s, phase: "write", round: s.round + 1, answers: {}, table: null, stoppedBy: null, deadline: now + WRITE_MS };
  },
  view: (s, p) => ({ phase: s.phase, round: s.round, rounds: s.rounds, letter: ncc.letter(s), cats: NCC_CATS, deadline: s.deadline, scores: s.scores, table: s.table, stoppedBy: s.stoppedBy, playing: p >= 0, filled: Object.keys(s.answers).length }),
};

// ---------------------------------------------------------------- lupus
const NIGHT_MS = 60000, DAY_MS = 150000;
const ROLE = { lupo: "🐺 Lupo", veggente: "🔮 Veggente", contadino: "🌾 Contadino" };
const lupus = {
  name: "Lupus in fabula", emoji: "🐺", min: 4, max: 16,
  rules: "Di notte i lupi scelgono una vittima e la veggente scopre il ruolo di qualcuno. Di giorno si discute in chat e si vota chi eliminare. Vince il villaggio se elimina tutti i lupi.",
  start(players, now) {
    const n = players.length;
    const wolves = n >= 9 ? 3 : n >= 6 ? 2 : 1;
    const roles = shuffle([...Array(wolves).fill("lupo"), ...(n >= 5 ? ["veggente"] : []), ...Array(n).fill("contadino")].slice(0, n));
    return { phase: "night", day: 1, roles, alive: roles.map(() => true), kills: {}, seen: {}, seerDone: false, votes: {}, log: ["Cala la notte sul villaggio… 🌙"], deadline: now + NIGHT_MS, winner: null, n };
  },
  wolvesAlive: (s) => s.roles.filter((r, i) => r === "lupo" && s.alive[i]).length,
  check(s) {
    const w = lupus.wolvesAlive(s), others = s.alive.filter(Boolean).length - w;
    if (w === 0) return { ...s, phase: "end", winner: "villaggio" };
    if (w >= others) return { ...s, phase: "end", winner: "lupi" };
    return s;
  },
  act(s, p, a, now) {
    if (!s.alive[p]) return null;
    const ok = (t) => Number.isInteger(t) && t >= 0 && t < s.n && s.alive[t];
    if (s.phase === "night" && s.roles[p] === "lupo" && ok(a?.kill) && s.roles[a.kill] !== "lupo") {
      const next = { ...s, kills: { ...s.kills, [p]: a.kill } };
      return lupus.nightDone(next) ? lupus.dawn(next, now) : next;
    }
    if (s.phase === "night" && s.roles[p] === "veggente" && !s.seerDone && ok(a?.see) && a.see !== p) {
      const next = { ...s, seerDone: true, seen: { ...s.seen, [a.see]: s.roles[a.see] } };
      return lupus.nightDone(next) ? lupus.dawn(next, now) : next;
    }
    if (s.phase === "day" && ok(a?.vote) && a.vote !== p) {
      const votes = { ...s.votes, [p]: a.vote };
      return Object.keys(votes).length >= s.alive.filter(Boolean).length ? lupus.dusk({ ...s, votes }, now) : { ...s, votes };
    }
    return null;
  },
  nightDone(s) {
    const wolves = s.roles.map((r, i) => (r === "lupo" && s.alive[i] ? i : -1)).filter((i) => i >= 0);
    const seerAlive = s.roles.some((r, i) => r === "veggente" && s.alive[i]);
    return wolves.every((w) => w in s.kills) && (!seerAlive || s.seerDone);
  },
  dawn(s, now) {
    const { top } = tally(s.kills, s.n);
    const alive = s.alive.slice();
    const log = [...s.log];
    if (top.length) { const v = top[0]; alive[v] = false; log.push(`☀️ Giorno ${s.day}: stanotte è stato sbranato ${"{" + v + "}"} (${ROLE[s.roles[v]]}).`); }
    else log.push(`☀️ Giorno ${s.day}: stanotte non è morto nessuno.`);
    return lupus.check({ ...s, alive, log, phase: "day", kills: {}, votes: {}, deadline: now + DAY_MS });
  },
  dusk(s, now) {
    const { top } = tally(s.votes, s.n);
    const alive = s.alive.slice();
    const log = [...s.log];
    if (top.length === 1) { const v = top[0]; alive[v] = false; log.push(`⚖️ Il villaggio ha eliminato ${"{" + v + "}"} (${ROLE[s.roles[v]]}).`); }
    else log.push("⚖️ Pareggio nei voti: nessuno viene eliminato.");
    const next = lupus.check({ ...s, alive, log, votes: {} });
    if (next.phase === "end") return next;
    return { ...next, phase: "night", day: s.day + 1, seerDone: false, log: [...next.log, "Cala la notte… 🌙"], deadline: now + NIGHT_MS };
  },
  tick(s, now) {
    if (s.phase === "end" || now < s.deadline) return null;
    return s.phase === "night" ? lupus.dawn(s, now) : lupus.dusk(s, now);
  },
  drop(s, p) {
    const alive = s.alive.slice(); alive[p] = false;
    return lupus.check({ ...s, alive, log: [...s.log, `🚪 ${"{" + p + "}"} ha lasciato il villaggio (${ROLE[s.roles[p]]}).`] });
  },
  view(s, p) {
    const end = s.phase === "end";
    const role = p >= 0 ? s.roles[p] : null;
    const known = s.roles.map((r, i) => (end || !s.alive[i] || i === p || (role === "lupo" && r === "lupo") ? r : null));
    return {
      phase: s.phase, day: s.day, deadline: s.deadline, alive: s.alive, log: s.log.slice(-8), winner: s.winner,
      role, roles: known, playing: p >= 0,
      myVote: p in s.votes ? s.votes[p] : null, voted: Object.keys(s.votes).length,
      myKill: role === "lupo" ? s.kills[p] ?? null : null,
      packKills: role === "lupo" ? s.kills : null,
      seen: role === "veggente" ? s.seen : null, seerDone: role === "veggente" ? s.seerDone : null,
    };
  },
};

// ---------------------------------------------------------------- battaglia navale
const SEA = 8, FLEET = [4, 3, 3, 2, 2];
function placeFleet() {
  for (;;) {
    const used = new Set(), ships = [];
    let ok = true;
    for (const len of FLEET) {
      let placed = false;
      for (let tries = 0; tries < 200 && !placed; tries++) {
        const h = Math.random() < .5, r = rand(h ? SEA : SEA - len + 1), c = rand(h ? SEA - len + 1 : SEA);
        const cells = Array.from({ length: len }, (_, i) => (h ? r * SEA + c + i : (r + i) * SEA + c));
        // no touching ships, so the board reads clearly
        const near = (x) => { const xr = Math.floor(x / SEA), xc = x % SEA; for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const rr = xr + dr, cc = xc + dc; if (rr >= 0 && rr < SEA && cc >= 0 && cc < SEA && used.has(rr * SEA + cc)) return true; } return false; };
        if (cells.some(near)) continue;
        cells.forEach((x) => used.add(x)); ships.push(cells); placed = true;
      }
      if (!placed) { ok = false; break; }
    }
    if (ok) return ships;
  }
}
const navale = {
  name: "Battaglia navale", emoji: "🚢", min: 2, max: 2,
  rules: "Le navi sono già piazzate (puoi rimescolarle). A turno spari: se colpisci, spari ancora. Vince chi affonda tutta la flotta avversaria.",
  start: () => ({ phase: "setup", ships: [placeFleet(), placeFleet()], ready: [false, false], shots: [{}, {}], turn: rand(2), winner: null, last: null }),
  act(s, p, a) {
    if (s.phase === "setup") {
      if (a?.shuffle && !s.ready[p]) { const ships = s.ships.slice(); ships[p] = placeFleet(); return { ...s, ships }; }
      if (a?.ready) { const ready = s.ready.slice(); ready[p] = true; return { ...s, ready, phase: ready[0] && ready[1] ? "fire" : "setup" }; }
      return null;
    }
    if (s.phase !== "fire" || s.turn !== p || !Number.isInteger(a?.fire) || a.fire < 0 || a.fire >= SEA * SEA) return null;
    const o = 1 - p;
    if (a.fire in s.shots[o]) return null;
    const hit = s.ships[o].some((sh) => sh.includes(a.fire));
    const shots = s.shots.slice(); shots[o] = { ...shots[o], [a.fire]: hit };
    const allSunk = s.ships[o].every((sh) => sh.every((x) => shots[o][x]));
    return { ...s, shots, turn: hit ? p : o, last: { p, cell: a.fire, hit }, phase: allSunk ? "end" : "fire", winner: allSunk ? p : null };
  },
  drop: (s, p) => ({ ...s, phase: "end", winner: 1 - p }),
  view(s, p) {
    const sunk = (o) => s.ships[o].filter((sh) => sh.every((x) => s.shots[o][x])).flat();
    const me = p >= 0 ? p : 0, o = 1 - me;
    return {
      phase: s.phase, turn: s.turn, winner: s.winner, ready: s.ready, last: s.last, size: SEA, playing: p >= 0, me,
      myShips: p >= 0 ? s.ships[p].flat() : null, myShots: s.shots[me], oppShots: s.shots[o], oppSunk: sunk(o), mySunk: sunk(me),
      oppShips: s.phase === "end" ? s.ships[o].flat() : null,
    };
  },
};

// ---------------------------------------------------------------- dama (regole italiane semplificate)
const D = 8;
function damaStart() {
  const b = Array(64).fill(null);
  for (let r = 0; r < D; r++) for (let c = 0; c < D; c++) {
    if ((r + c) % 2 === 0) continue; // pieces on dark squares
    if (r < 3) b[r * D + c] = { p: 1, k: false };
    if (r > 4) b[r * D + c] = { p: 0, k: false };
  }
  return b;
}
function damaMoves(b, p, only = null) {
  const caps = [], steps = [];
  for (let i = 0; i < 64; i++) {
    const pc = b[i];
    if (!pc || pc.p !== p || (only !== null && i !== only)) continue;
    const r = Math.floor(i / D), c = i % D;
    const dirs = pc.k ? [[-1, -1], [-1, 1], [1, -1], [1, 1]] : p === 0 ? [[-1, -1], [-1, 1]] : [[1, -1], [1, 1]];
    for (const [dr, dc] of dirs) {
      const r1 = r + dr, c1 = c + dc, r2 = r + 2 * dr, c2 = c + 2 * dc;
      if (r1 < 0 || r1 >= D || c1 < 0 || c1 >= D) continue;
      const mid = b[r1 * D + c1];
      if (!mid) { if (only === null) steps.push({ from: i, to: r1 * D + c1 }); continue; }
      // a man can't capture a king (Italian rule)
      if (mid.p !== p && r2 >= 0 && r2 < D && c2 >= 0 && c2 < D && !b[r2 * D + c2] && (pc.k || !mid.k)) caps.push({ from: i, to: r2 * D + c2, cap: r1 * D + c1 });
    }
  }
  return caps.length ? caps : only !== null ? [] : steps;
}
const dama = {
  name: "Dama", emoji: "⚫", min: 2, max: 2,
  rules: "Dama italiana: si muove in diagonale, mangiare è obbligatorio e si può mangiare più volte di fila. Una pedina non può mangiare la dama.",
  start: () => ({ phase: "play", board: damaStart(), turn: 0, chain: null, winner: null, last: null }),
  act(s, p, a) {
    if (s.phase !== "play" || s.turn !== p) return null;
    const legal = damaMoves(s.board, p, s.chain);
    const mv = legal.find((m) => m.from === a?.from && m.to === a?.to);
    if (!mv) return null;
    const b = s.board.slice();
    const pc = { ...b[mv.from] };
    b[mv.from] = null;
    if (mv.cap !== undefined) b[mv.cap] = null;
    const row = Math.floor(mv.to / D);
    const promote = !pc.k && ((p === 0 && row === 0) || (p === 1 && row === D - 1));
    if (promote) pc.k = true;
    b[mv.to] = pc;
    const more = mv.cap !== undefined && !promote && damaMoves(b, p, mv.to).length > 0;
    const o = 1 - p;
    if (more) return { ...s, board: b, chain: mv.to, last: mv };
    const oppHas = b.some((x) => x && x.p === o) && damaMoves(b, o).length > 0;
    return { ...s, board: b, chain: null, turn: o, last: mv, phase: oppHas ? "play" : "end", winner: oppHas ? null : p };
  },
  drop: (s, p) => ({ ...s, phase: "end", winner: 1 - p }),
  view: (s, p) => ({ phase: s.phase, board: s.board, turn: s.turn, winner: s.winner, last: s.last, me: p, moves: p === s.turn && s.phase === "play" ? damaMoves(s.board, p, s.chain) : [], chain: s.chain }),
};

// ---------------------------------------------------------------- briscola
const SUITS = ["denari", "coppe", "spade", "bastoni"];
const POINTS = { 1: 11, 3: 10, 10: 4, 9: 3, 8: 2 };
const STRENGTH = [0, 10, 1, 9, 2, 3, 4, 5, 6, 7, 8]; // index = rank, higher wins
const briscola = {
  name: "Briscola", emoji: "🃏", min: 2, max: 2,
  rules: "Carte napoletane, tre in mano. Si prende con il seme di chi apre o con la briscola. Asso 11, Tre 10, Re 4, Cavallo 3, Fante 2: vince chi supera 60 punti.",
  start() {
    const deck = shuffle(SUITS.flatMap((s) => Array.from({ length: 10 }, (_, i) => ({ s, r: i + 1 }))));
    const hands = [deck.splice(0, 3), deck.splice(0, 3)];
    const trump = deck[deck.length - 1];
    return { phase: "play", deck, hands, trump, table: [], won: [[], []], turn: rand(2), lead: null, lastTrick: null, winner: null };
  },
  act(s, p, a) {
    if (s.phase !== "play" || s.turn !== p || !Number.isInteger(a?.play) || !s.hands[p][a.play]) return null;
    const hands = s.hands.map((h) => h.slice());
    const card = hands[p].splice(a.play, 1)[0];
    const table = [...s.table, { p, card }];
    if (table.length < 2) return { ...s, hands, table, turn: 1 - p };
    const [x, y] = table;
    const beats = (b, c) => (b.s === c.s ? STRENGTH[b.r] > STRENGTH[c.r] : b.s === s.trump.s);
    const w = beats(y.card, x.card) ? y.p : x.p;
    const won = s.won.map((h) => h.slice()); won[w].push(x.card, y.card);
    const deck = s.deck.slice();
    for (const q of [w, 1 - w]) if (deck.length) hands[q].push(deck.shift());
    const done = !hands[0].length && !hands[1].length;
    const pts = won.map((h) => h.reduce((t, c) => t + (POINTS[c.r] || 0), 0));
    return { ...s, hands, deck, won, table: [], turn: w, lastTrick: { cards: table, w }, phase: done ? "end" : "play", winner: done ? (pts[0] === pts[1] ? -1 : pts[0] > pts[1] ? 0 : 1) : null, points: done ? pts : null };
  },
  drop: (s, p) => ({ ...s, phase: "end", winner: 1 - p }),
  view: (s, p) => ({
    phase: s.phase, me: p, hand: p >= 0 ? s.hands[p] : null, oppCount: s.hands[p >= 0 ? 1 - p : 1].length, table: s.table, trump: s.trump,
    deckLeft: s.deck.length, turn: s.turn, lastTrick: s.lastTrick, winner: s.winner, points: s.points, taken: s.won.map((h) => h.length),
  }),
};

export const PARTY = { rps, impostore, quiz, ncc, lupus, navale, dama, briscola };
export const ROLES = ROLE;
export const PARTY_ORDER = ["impostore", "quiz", "ncc", "lupus", "rps", "navale", "dama", "briscola"];

// quick chat toys
export const EIGHTBALL = [
  "Sì, senza dubbio.", "Ci puoi contare.", "Direi di sì.", "Le stelle dicono di sì ✨", "Molto probabile.",
  "Chiedimelo dopo un caffè ☕", "Non posso dirlo ora.", "Concentrati e richiedi.", "Boh 🤷",
  "Non ci contare.", "Le mie fonti dicono di no.", "Molto improbabile.", "Assolutamente no.", "Neanche per sogno 😅",
];
export { shuffle };
