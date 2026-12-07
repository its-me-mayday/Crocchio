// Two-player board games played inside a chat message. Pure state logic, no DOM.
export const GAMES = {
  tris: { name: "Tris", emoji: "⭕", cols: 3, rows: 3, need: 3, gravity: false },
  forza4: { name: "Forza 4", emoji: "🔴", cols: 7, rows: 6, need: 4, gravity: true },
};

export const DRAW = -2;

export function newGame(kind, creator) {
  const g = GAMES[kind];
  return { kind, players: [creator], board: Array(g.cols * g.rows).fill(-1), turn: 0, winner: null, line: null, moves: 0 };
}

// Returns the next state, or null if the move is not allowed.
export function applyMove(state, target, playerIdx) {
  const g = GAMES[state.kind];
  if (!g || state.players.length < 2 || state.winner !== null || playerIdx !== state.turn) return null;
  let cell = -1;
  if (g.gravity) {
    const col = target;
    if (!Number.isInteger(col) || col < 0 || col >= g.cols) return null;
    for (let row = g.rows - 1; row >= 0; row--) {
      if (state.board[row * g.cols + col] === -1) { cell = row * g.cols + col; break; }
    }
  } else if (Number.isInteger(target) && target >= 0 && target < g.cols * g.rows && state.board[target] === -1) {
    cell = target;
  }
  if (cell < 0) return null;

  const board = state.board.slice();
  board[cell] = playerIdx;
  const moves = state.moves + 1;
  const line = winningLine(board, g, cell);
  const winner = line ? playerIdx : moves === g.cols * g.rows ? DRAW : null;
  return { ...state, board, moves, turn: 1 - playerIdx, winner, line, last: cell };
}

function winningLine(board, g, cell) {
  const who = board[cell];
  const r0 = Math.floor(cell / g.cols), c0 = cell % g.cols;
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
    const line = [cell];
    for (const s of [1, -1]) {
      let r = r0 + dr * s, c = c0 + dc * s;
      while (r >= 0 && r < g.rows && c >= 0 && c < g.cols && board[r * g.cols + c] === who) {
        line.push(r * g.cols + c);
        r += dr * s; c += dc * s;
      }
    }
    if (line.length >= g.need) return line;
  }
  return null;
}

// Sanitize a game state that came over the network.
export function cleanGame(s, cleanPlayer) {
  if (!s || typeof s !== "object" || !GAMES[s.kind]) return null;
  const g = GAMES[s.kind];
  const size = g.cols * g.rows;
  if (!Array.isArray(s.board) || s.board.length !== size) return null;
  const players = (Array.isArray(s.players) ? s.players : []).slice(0, 2).map(cleanPlayer).filter(Boolean);
  if (!players.length) return null;
  const board = s.board.map((v) => (v === 0 || v === 1 ? v : -1));
  const moves = board.filter((v) => v !== -1).length;
  const winner = s.winner === 0 || s.winner === 1 || s.winner === DRAW ? s.winner : null;
  const line = Array.isArray(s.line) ? s.line.filter((i) => Number.isInteger(i) && i >= 0 && i < size).slice(0, 7) : null;
  return { kind: s.kind, players, board, turn: s.turn === 1 ? 1 : 0, winner, line, moves, last: Number.isInteger(s.last) ? s.last : undefined };
}
