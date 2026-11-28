import {cardAt, checkSelection, deal, deck52, rankOf, remaining, shuffle, suitOf} from './cards.mjs';

import {sevensLaneState, sevensRankPosition} from './sevens.mjs';

const first = cardAt(3,4);

export function legalSevens(match, player) {
  if (player !== match.turn || match.outcome) return [];
  return match.hands[player].filter(card=>{
    if (match.ply === 0) return card === first;
    return sevensLaneState(match.lanes[suitOf(card)], rankOf(card)) === 'open';
  });
}

export function startSevens(count, deck = shuffle(deck52())) {
  const hands = deal(deck, count);
  return {
    hands, lanes:Array(4).fill(null), turn:hands.findIndex(hand=>hand.includes(first)),
    ply:0, last:null, outcome:null,
  };
}

export function playSevens(match, player, move) {
  if (match.turn !== player || match.outcome) throw Error('还没轮到你');
  const choices = legalSevens(match, player);
  if (move.kind === 'pass') {
    if (choices.length) throw Error('还有牌可以接');
    match.last = {seat:player,kind:'pass'};
  } else if (move.kind === 'cards') {
    checkSelection(match.hands[player], move.cards);
    const card = move.cards[0];
    if (move.cards.length !== 1 || !choices.includes(card)) throw Error('请打出可接到牌列上的一张牌');
    const suit = suitOf(card), position = sevensRankPosition(rankOf(card));
    const lane = match.lanes[suit];
    match.lanes[suit] = {low:Math.min(position,lane?.low??position),high:Math.max(position,lane?.high??position)};
    match.hands[player] = remaining(match.hands[player], move.cards);
    match.last = {seat:player,kind:'cards',cards:[card]};
    if (!match.hands[player].length) {
      const points = match.hands.map(hand=>-hand.length);
      points[player] = -points.reduce((sum,score)=>sum+score,0);
      match.outcome = {winners:[player],losers:points.flatMap((score,i)=>score<0?[i]:[]),points,reason:'shed'};
    }
  } else {
    throw Error('不支持的牌桌操作');
  }
  match.ply++;
  match.turn = (player + 1) % match.hands.length;
  return match;
}

export const sevens = Object.freeze({
  id:'sevens', title:'憋七', minPlayers:2, maxPlayers:4,
  start:count=>startSevens(count), play:playSevens, outcome:match=>match.outcome,
  view(match,viewer) {
    const choices = legalSevens(match, viewer);
    return {
      turn:match.turn, ply:match.ply, last:match.last, lanes:match.lanes, stage:'cards',
      counts:match.hands.map(hand=>hand.length), hand:match.hands[viewer]??[],
      hint:choices.slice(0,1), eligible:choices, canPass:viewer===match.turn&&!choices.length,
    };
  },
});
