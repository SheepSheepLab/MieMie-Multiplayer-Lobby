const width = 9;
const squares = 90;
const backRank = 'rnbakabnr';

export const otherSide = side => side === 'r' ? 'b' : 'r';
const file = square => square % width;
const rank = square => Math.floor(square / width);
const squareAt = (x, y) => y * width + x;
const ownBank = (side, y) => side === 'r' ? y >= 5 : y <= 4;
const palace = (side, x, y) => x >= 3 && x <= 5 && (side === 'r' ? y >= 7 : y <= 2);
const validSquare = value => Number.isInteger(value) && value >= 0 && value < squares;
const sideOf = (board, square) => board[square]?.[0];
const typeOf = (board, square) => board[square]?.[1];

export function initialBoard() {
  const board = Array(squares).fill(null);
  for (const side of ['b', 'r']) {
    const home = side === 'b' ? 0 : 9;
    const forward = side === 'b' ? 1 : -1;
    [...backRank].forEach((piece, x) => { board[squareAt(x, home)] = side + piece + x; });
    for (const x of [1, 7]) board[squareAt(x, home + 2 * forward)] = side + 'c' + x;
    for (const x of [0, 2, 4, 6, 8]) board[squareAt(x, home + 3 * forward)] = side + 'p' + x;
  }
  return board;
}

function interveningPieces(board, from, to) {
  const step = rank(from) === rank(to) ? Math.sign(to - from) : Math.sign(to - from) * width;
  let count = 0;
  for (let p = from + step; p !== to; p += step) if (board[p]) count++;
  return count;
}

export function pieceReaches(board, from, to, rules = {}) {
  if (from === to || !board[from] || sideOf(board, from) === sideOf(board, to)) return false;
  const side = sideOf(board, from);
  const x = file(from), y = rank(from), tx = file(to), ty = rank(to);
  const dx = tx - x, dy = ty - y, ax = Math.abs(dx), ay = Math.abs(dy);
  switch (typeOf(board, from)) {
    case 'k':
      if (ax === 0 && typeOf(board, to) === 'k') return interveningPieces(board, from, to) === 0;
      return ax + ay === 1 && palace(side, tx, ty);
    case 'a':
      return ax === 1 && ay === 1 && (rules.crossRiver && !rules.covered?.[board[from]] || palace(side, tx, ty));
    case 'b':
      return ax === 2 && ay === 2 && (rules.crossRiver && !rules.covered?.[board[from]] || ownBank(side, ty)) && !board[squareAt(x + dx / 2, y + dy / 2)];
    case 'n':
      if (ax === 2 && ay === 1) return !board[squareAt(x + Math.sign(dx), y)];
      if (ax === 1 && ay === 2) return !board[squareAt(x, y + Math.sign(dy))];
      return false;
    case 'r':
      return (ax === 0 || ay === 0) && interveningPieces(board, from, to) === 0;
    case 'c':
      return (ax === 0 || ay === 0) && interveningPieces(board, from, to) === (board[to] ? 1 : 0);
    case 'p':
      if (ax === 0 && dy === (side === 'r' ? -1 : 1)) return true;
      return ay === 0 && ax === 1 && !ownBank(side, y);
    default:
      return false;
  }
}

export function inCheck(board, side, rules = {}) {
  const general = board.findIndex(piece => piece?.startsWith(side + 'k'));
  if (general < 0) return true;
  return board.some((piece, from) => piece?.[0] === otherSide(side) && pieceReaches(board, from, general, rules));
}

export function moveBoard(board, from, to) {
  const next = board.slice();
  next[to] = next[from];
  next[from] = null;
  return next;
}

export function isLegalMove(board, from, to, rules = {}) {
  return typeOf(board, to) !== 'k' && pieceReaches(board, from, to, rules)
    && !inCheck(moveBoard(board, from, to), sideOf(board, from), rules);
}

const isLegal = isLegalMove;
const moved = moveBoard;

export function legalTargets(board, side, from, rules = {}) {
  if (!validSquare(from) || sideOf(board, from) !== side) return [];
  return board.flatMap((_, to) => isLegal(board, from, to, rules) ? [to] : []);
}

function hasLegalMove(board, side) {
  return board.some((piece, from) => piece?.[0] === side && board.some((_, to) => isLegal(board, from, to)));
}

const positionKey = (board, turn) => turn + board.map(piece => piece?.slice(0, 2) ?? '--').join('');

// House rule: count new threats to the same unprotected piece after each ply.
// A legal recapture or an exchange offer exempts the attack.
function chaseTargets(previous, board, side) {
  const opponent = otherSide(side);
  const enemies = board.flatMap((piece, pos) => piece?.[0] === opponent ? [pos] : []);
  const attackers = board.flatMap((piece, pos) => piece?.[0] === side && !['k', 'p'].includes(piece[1]) ? [pos] : []);
  return enemies.flatMap(target => {
    const type = typeOf(board, target);
    if (type === 'k' || type === 'p' && ownBank(opponent, rank(target))) return [];
    const chased = attackers.some(from => {
      if (!isLegal(board, from, target) || isLegal(board, target, from)) return false;
      if (isLegal(previous, previous.indexOf(board[from]), previous.indexOf(board[target]))) return false;
      const capture = moved(board, from, target);
      return !enemies.some(guard => guard !== target && isLegal(capture, guard, target));
    });
    return chased ? [board[target]] : [];
  });
}

function repeatedCycle(history) {
  const end = history.length - 1;
  for (let period = 4; period * 3 <= end; period += 2) {
    const start = end - period * 3;
    if (history[start].key !== history[end].key) continue;
    if (history.slice(start, end - period + 1).every((entry, i) => entry.key === history[start + i + period].key)) {
      return history.slice(end - period * 3 + 1);
    }
  }
  return null;
}

function repetitionOutcome(cycle) {
  const allMoves = side => cycle.filter(move => move.side === side);
  const red = allMoves('r'), black = allMoves('b');
  const redChecks = red.every(move => move.check), blackChecks = black.every(move => move.check);
  if (redChecks !== blackChecks) return {winner: redChecks ? 'b' : 'r', reason: 'perpetual-check'};
  if (redChecks) return {winner: null, reason: 'repetition'};
  const chasing = moves => moves[0].chases.some(target => moves.every(move => move.chases.includes(target)));
  const redChases = chasing(red), blackChases = chasing(black);
  if (redChases !== blackChases) return {winner: redChases ? 'b' : 'r', reason: 'perpetual-chase'};
  return {winner: null, reason: 'repetition'};
}

export function capturedXiangqiPieces(match) {
  if (match.captures) return match.captures;
  // Old saves contain standard piece IDs and can reconstruct known captures.
  const remaining=new Set(match.board.filter(Boolean));
  return initialBoard().filter(piece=>piece&&!remaining.has(piece)).map(piece=>piece.slice(0,2));
}

export function startXiangqi(board = initialBoard(), turn = 'r') {
  return {
    board, turn, captures: [], ply: 0, check: inCheck(board, turn), last: null,
    quietPlies: 0, drawOffer: null, outcome: null,
    history: [{key: positionKey(board, turn)}],
  };
}

export function playXiangqi(match, side, from, to) {
  if (match.outcome || match.turn !== side) throw Error('还没轮到你走棋');
  if (!validSquare(from) || !validSquare(to) || sideOf(match.board, from) !== side || !isLegal(match.board, from, to))
    throw Error('这步棋不能走');
  const previous = match.board;
  const captured = previous[to];
  const captures = capturedXiangqiPieces(match);
  const board = moved(previous, from, to);
  const turn = otherSide(side);
  const check = inCheck(board, turn);
  const entry = {key: positionKey(board, turn), side, check, chases: captured || check ? [] : chaseTargets(previous, board, side)};
  const history = captured ? [entry] : [...match.history, entry];
  const quietPlies = captured ? 0 : match.quietPlies + 1;
  let outcome = null;
  if (!hasLegalMove(board, turn)) outcome = {winner: side, reason: check ? 'mate' : 'stalemate'};
  else if (board.every(piece => !piece || ['k', 'a', 'b'].includes(piece[1]))) outcome = {winner: null, reason: 'material'};
  else {
    const cycle = repeatedCycle(history);
    if (cycle) outcome = repetitionOutcome(cycle);
    else if (quietPlies >= 60) outcome = {winner: null, reason: 'no-capture'};
  }
  return {
    board, turn, check, captures:captured?[...captures,captured.slice(0,2)]:captures, ply: match.ply + 1, last: {from, to, captured}, quietPlies, history, outcome,
    drawOffer: match.drawOffer === side ? side : null,
  };
}

export const xiangqi = Object.freeze({
  id: 'xiangqi',
  title: '中国象棋',
  minPlayers: 2,
  maxPlayers: 2,
  start: () => startXiangqi(),
  play: (match, index, move) => playXiangqi(match, index === 0 ? 'r' : 'b', move.from, move.to),
  view(match) {
    const {board,turn,check,ply,last,quietPlies,drawOffer}=match;
    return {board,turn,check,ply,last,quietPlies,drawOffer,captures:capturedXiangqiPieces(match)};
  },
  outcome: match => match.outcome && {
    winners: match.outcome.winner ? [match.outcome.winner === 'r' ? 0 : 1] : [],
    losers: match.outcome.winner ? [match.outcome.winner === 'r' ? 1 : 0] : [],
    reason: match.outcome.reason,
  },
});
