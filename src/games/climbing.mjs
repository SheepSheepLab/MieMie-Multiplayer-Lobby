import {cardAt, checkSelection, deal, deck52, rankOf, remaining, shuffle, sortHand} from './cards.mjs';
import {identify, suggestPlay} from './climbing-patterns.mjs';

const next = (count,seat) => (seat+1)%count;
const firstFast = cardAt(3,0);
const maxBid = 3;
const fastDeck = count => deck52().filter(card=>count===4 || card!==cardAt(0,11)&&(rankOf(card)!==12||card===cardAt(0,12)));

export function startLandlord(first, deck = shuffle([...deck52(),52,53]), ply = 0) {
  return {
    variant:'landlord', stage:'bid', hands:deal(deck,3,17), bottom:deck.slice(51), turn:first, first, ply,
    bid:0, bidder:null, bidCount:0, landlord:null, lead:null, passes:0, last:null, power:1,
    played:[0,0,0], bonuses:[0,0,0], outcome:null,
  };
}

export function startFast(count, deck = shuffle(fastDeck(count))) {
  const hands = deal(deck,count,count===4?13:16);
  const first = hands.flat().includes(firstFast) ? firstFast : sortHand(hands.flat())[0];
  return {
    variant:'fast', stage:'cards', hands, turn:hands.findIndex(hand=>hand.includes(first)),
    firstCard:first, ply:0, lead:null, passes:0, last:null, played:hands.map(()=>0),
    bonuses:hands.map(()=>0), power:1, outcome:null,
  };
}

function bid(match, player, move) {
  if (move.kind !== 'bid' || !Number.isInteger(move.points) || move.points < 0 || move.points > maxBid
    || move.points > 0 && move.points <= match.bid) throw Error('请选择更高的叫分或不叫');
  if (move.points > 0) {
    match.bid = move.points;
    match.bidder = player;
  }
  match.bidCount++;
  match.ply++;
  match.last = {seat:player,kind:'bid',value:move.points};
  if (match.bid !== maxBid && match.bidCount < 3) {
    match.turn = next(3,player);
    return match;
  }
  if (match.bidder === null) {
    const fresh = startLandlord(next(3,match.first), undefined, match.ply);
    fresh.last = {seat:player,kind:'redeal'};
    return fresh;
  }
  match.landlord = match.bidder;
  match.turn = match.landlord;
  match.stage = 'cards';
  match.hands[match.landlord] = sortHand([...match.hands[match.landlord],...match.bottom]);
  return match;
}

function landlordOutcome(match, winner, reason) {
  const {landlord, played} = match;
  const landlordWon = winner === landlord;
  const spring = reason === 'shed' && (landlordWon ? played.every((count,index)=>index===landlord||count===0)
    : played[landlord] === 1);
  const multiplier = match.bid * match.power * (spring ? 2 : 1);
  const points = played.map((_,seat)=>(seat===landlord?2:-1)*multiplier*(landlordWon?1:-1));
  return {
    winners:points.flatMap((score,seat)=>score>0?[seat]:[]),
    losers:points.flatMap((score,seat)=>score<0?[seat]:[]),
    reason, points, multiplier, spring,
  };
}

function awardBomb(match) {
  if (match.variant!=='fast' || match.lead?.pattern.kind!=='bomb') return;
  match.bonuses = match.bonuses.map((score,seat)=>score+(seat===match.lead.seat?5*(match.hands.length-1):-5));
}

function fastOutcome(match, winner) {
  const points = match.hands.map((hand,seat)=>-hand.length*(match.played[seat]===0?2:1));
  points[winner] = -points.reduce((sum,points)=>sum+points,0);
  return {
    winners:[winner], losers:points.flatMap((score,seat)=>score<0?[seat]:[]), reason:'shed',
    points:points.map((score,seat)=>score+match.bonuses[seat]),
  };
}

function topSingle(match, seat) {
  return match.variant==='fast' && match.firstCard==null && match.hands[next(match.hands.length,seat)].length===1
    ? sortHand(match.hands[seat]).at(-1) : undefined;
}

export function climbingHint(match, seat) {
  if (match.outcome || match.stage!=='cards' || match.turn!==seat) return [];
  return suggestPlay(match.hands[seat], match.variant, match.lead?.pattern, match.firstCard, topSingle(match,seat));
}

export function playClimbing(match, player, move) {
  if (match.turn !== player || match.outcome) throw Error('还没轮到你');
  if (match.stage==='bid') return bid(match,player,move);
  if (move.kind === 'pass') {
    if (!match.lead) throw Error('领出时不能过牌');
    if (match.variant==='fast' && climbingHint(match,player).length) throw Error('有牌能压，不能过牌');
    match.passes++;
    match.last = {seat:player,kind:'pass'};
    if (match.passes === match.hands.length-1) {
      awardBomb(match);
      match.turn = match.lead.seat;
      match.lead = null;
      match.ply++;
      return match;
    }
  } else if (move.kind === 'cards') {
    const hand = match.hands[player], cards = move.cards;
    checkSelection(hand,cards);
    if (match.firstCard!=null && !cards.includes(match.firstCard)) throw Error('首出须带指定的牌');
    const pattern = identify(cards,match.variant,match.lead?.pattern);
    if (!pattern) throw Error(match.lead?'牌型不符或压不过上手':'请选择合法牌型');
    const high = topSingle(match,player);
    if (cards.length === 1 && high!=null && rankOf(high)>rankOf(cards[0])) throw Error('下家报单，请用最大单张或出组合牌');
    match.firstCard = null;
    match.lead = {seat:player,cards:sortHand(cards),pattern};
    match.last = {seat:player,kind:'cards',cards:match.lead.cards,pattern:pattern.kind};
    match.passes = 0;
    match.played[player]++;
    if (pattern.kind==='bomb'||pattern.kind==='rocket') match.power *= 2;
    match.hands[player] = remaining(hand,cards);
    if (!match.hands[player].length) {
      awardBomb(match);
      match.outcome = match.variant==='landlord' ? landlordOutcome(match,player,'shed') : fastOutcome(match,player);
    }
  } else {
    throw Error('不支持的牌桌操作');
  }
  match.turn = next(match.hands.length,player);
  match.ply++;
  return match;
}

function view(match, viewer) {
  const turn = match.turn===viewer && !match.outcome;
  const hint = turn ? climbingHint(match,viewer) : [];
  const bids = turn && match.stage==='bid' ? [0,...[1,2,3].filter(value=>value>match.bid)] : [];
  return {
    turn:match.turn, ply:match.ply, stage:match.stage, last:match.last, counts:match.hands.map(hand=>hand.length),
    hand:match.hands[viewer]??[], hint, bids, lead:match.lead, firstCard:match.firstCard??null,
    canPass:turn&&!!match.lead&&(match.variant==='landlord'||!hint.length),
    ...(match.variant==='landlord'?{
      bid:match.bid, multiplier:match.bid*match.power, landlord:match.landlord,
      bottom:match.landlord===null?[]:match.bottom,
    }:{bonuses:match.bonuses}),
  };
}

export const landlord = Object.freeze({
  id:'landlord', title:'斗地主', minPlayers:3, maxPlayers:3,
  start:(_count,round)=>startLandlord((round-1)%3), play:playClimbing, view, outcome:match=>match.outcome,
  forfeit(match, losers, reason) {
    if (match.landlord==null && losers.length<3) return {winners:[],losers:[],reason:'cancelled'};
    const sides = new Set(losers.map(seat=>seat===match.landlord));
    if (sides.size!==1) return {winners:[],losers:[],reason:'abandoned'};
    const winner = sides.has(true) ? next(3,match.landlord) : match.landlord;
    return landlordOutcome(match,winner,reason);
  },
});

export const fast = Object.freeze({
  id:'fast', title:'跑得快', minPlayers:2, maxPlayers:4,
  start:count=>startFast(count), play:playClimbing, view, outcome:match=>match.outcome,
});
