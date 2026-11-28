import {cardAt, checkPokerTableSize, checkSelection, deal, deck52, rankOf, remaining, shuffle, suitOf} from './cards.mjs';

const first = cardAt(0,4);
export const sevensRankOrder = Object.freeze([11, 12, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
export const sevensRankPosition = rank => (rank + 2) % 13 - 1;
const seven = sevensRankPosition(rankOf(first));
const ace = sevensRankPosition(11);
const king = sevensRankPosition(10);
const pointValue = card => sevensRankPosition(rankOf(card)) + 2;

export function sevensLaneState(lane, rank) {
  const position = sevensRankPosition(rank);
  if (!lane) return position === seven ? 'open' : 'empty';
  // Older saves recorded a played ace at the right end as high === 12.
  if (position >= lane.low && position <= lane.high || position === -1 && lane.high === 12) return 'played';
  if (lane.sealed) return 'sealed';
  return position === lane.low - 1 || position === lane.high + 1 ? 'open' : 'empty';
}

const penaltyFor = cards => cards.reduce((total, card) => total + 1 + pointValue(card), 0);

/** @param {{eligible: number[], hand: number[], canCover: boolean}} view
 * @returns {{kind: 'cards' | 'cover', cards: number[]} | null}
 */
export function sevensTimeoutAction({eligible, hand, canCover}) {
  const cards = eligible.length ? eligible : canCover ? hand : [];
  if (!cards.length) return null;
  if (eligible.length) {
    const largest = [...cards].sort((a,b) => pointValue(b) - pointValue(a) || a - b)[0];
    return {kind:'cards', cards:[largest]};
  }
  const smallest = [...cards].sort((a,b) => pointValue(a) - pointValue(b) || a - b)[0];
  return {kind:'cover', cards:[smallest]};
}

export function legalSevens(match, player) {
  if (player !== match.turn || match.outcome) return [];
  return match.hands[player].filter(card=>{
    if (match.ply === 0) return card === first;
    return sevensLaneState(match.lanes[suitOf(card)], rankOf(card)) === 'open';
  });
}

export function startSevens(count, deck = shuffle(deck52())) {
  checkPokerTableSize(count);
  const hands = deal(deck, count);
  return {
    hands, covered:hands.map(()=>[]), lanes:Array(4).fill(null), turn:hands.findIndex(hand=>hand.includes(first)),
    ply:0, last:null, outcome:null,
  };
}

function finish(match) {
  const penalties = match.covered.map(penaltyFor);
  const best = Math.min(...penalties);
  const points = penalties.map(penalty=>best-penalty);
  const winners = points.flatMap((score,seat)=>score===0?[seat]:[]);
  const losers = points.flatMap((score,seat)=>score<0?[seat]:[]);
  const pool = losers.reduce((total,seat)=>total-points[seat],0);
  winners.forEach((seat,index) => {
    points[seat] = Math.floor(pool/winners.length) + Number(index < pool%winners.length);
  });
  return {winners,losers,points,penalties,coveredCounts:match.covered.map(cards=>cards.length),reason:'sevens-penalty'};
}

export function playSevens(match, player, move) {
  if (match.turn !== player || match.outcome) throw Error('还没轮到你');
  if (move.kind !== 'cards' && move.kind !== 'cover') throw Error('请选择出牌或扣牌');
  const choices = legalSevens(match, player);
  const hand = match.hands[player];
  checkSelection(hand, move.cards);
  if (move.cards.length !== 1) throw Error('每次只能出或扣一张牌');
  const [card] = move.cards;
  if (move.kind === 'cover') {
    if (choices.length) throw Error('还有牌可以接，不能扣牌');
    match.covered[player].push(card);
    match.last = {seat:player,kind:'cover'};
  } else {
    if (!choices.includes(card)) throw Error('请打出可接到牌列上的一张牌');
    const suit = suitOf(card), position = sevensRankPosition(rankOf(card));
    const lane = match.lanes[suit];
    const low = Math.min(position,lane?.low??position);
    const high = Math.max(position,lane?.high??position);
    const sealsRemainder = (position === ace && high < king) || (position === king && low > ace);
    match.lanes[suit] = {low,high,...(sealsRemainder ? {sealed:true} : {})};
    match.last = {seat:player,kind:'cards',cards:[card]};
  }
  match.hands[player] = remaining(hand, move.cards);
  match.ply++;
  const count = match.hands.length;
  const next = Array.from({length:count},(_,index)=>(player+index+1)%count)
    .find(seat=>match.hands[seat].length);
  match.turn = next ?? -1;
  if (next === undefined) match.outcome = finish(match);
  return match;
}

export const sevens = Object.freeze({
  id:'sevens', title:'憋七', minPlayers:3, maxPlayers:4,
  start:count=>startSevens(count), play:playSevens, outcome:match=>match.outcome,
  view(match,viewer) {
    const choices = legalSevens(match, viewer);
    const hand = match.hands[viewer]??[];
    return {
      turn:match.turn, ply:match.ply, last:match.last, lanes:match.lanes, stage:'cards',
      counts:match.hands.map(hand=>hand.length), hand,
      hint:choices.slice(0,1), eligible:choices, canPass:false,
      canCover:viewer===match.turn&&hand.length>0&&!choices.length,
      coveredCounts:match.covered.map(cards=>cards.length), myPenalty:viewer<0?undefined:penaltyFor(match.covered[viewer]??[]),
    };
  },
});
