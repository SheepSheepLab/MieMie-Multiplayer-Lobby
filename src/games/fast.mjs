import {checkPokerTableSize, checkSelection, deal, deck52, rankOf, remaining, shuffle, sortHand} from './cards.mjs';
import {fast as legacy} from './climbing.mjs';

const two=12;
const groupKinds=['single','pair','triple','bomb'];
const inputRanks=length=>Array.from({length},(_,rank)=>rank);
const [singles,pairs,triples,bombs]=groupKinds.map((kind,index)=>inputRanks(13).map(rank=>({
  kind,rank,ranks:Array(index+1).fill(rank),
})));
const straights=inputRanks(8).flatMap(index=>{
  const length=index+5;
  return inputRanks(two-length+1).map(start=>({
    kind:'straight',rank:start+length-1,ranks:inputRanks(length).map(offset=>start+offset),
  }));
});
const patterns=[...singles,...pairs,...triples,...straights,...bombs];
const extendedBombs=[5,6].flatMap(size=>inputRanks(13).map(rank=>({kind:'bomb',rank,ranks:Array(size).fill(rank)})));
const sequencePatterns=[
  ...singles,...pairs,...straights,
  ...triples.map(pattern=>({...pattern,kind:'bomb'})),
  ...bombs,
  ...extendedBombs,
];
const rocket={kind:'rocket',rank:14,ranks:[13,14]};
const joker=card=>card>=52;
const next=(count,seat)=>(seat+1)%count;
const canLead=hand=>hand.length>1||hand.length===1&&!joker(hand[0]);

function outranks(pattern,lead,sequence) {
  if (!lead) return true;
  if (sequence) {
    if (lead.kind==='rocket') return false;
    if (pattern.kind==='rocket') return true;
    if (pattern.kind==='bomb') {
      if (lead.kind!=='bomb') return true;
      const difference=pattern.ranks.length-lead.ranks.length;
      return difference>0||difference===0&&pattern.rank>lead.rank;
    }
    const sameShape=pattern.kind===lead.kind&&pattern.ranks.length===lead.ranks.length;
    const topTwo=(pattern.kind==='single'||pattern.kind==='pair')&&pattern.rank===two&&lead.rank<two;
    return sameShape&&(topTwo||pattern.rank===lead.rank+1);
  }
  if (lead.kind==='single'&&lead.rank===two) return false;
  if (pattern.kind==='single'&&pattern.rank===two) return true;
  if (pattern.kind==='bomb'&&lead.kind!=='bomb') return true;
  return pattern.kind===lead.kind&&pattern.ranks.length===lead.ranks.length&&pattern.rank>lead.rank;
}

function fill(hand,pattern,assigned) {
  const natural=hand.filter(card=>!joker(card)), wild=hand.filter(joker).sort((a,b)=>a-b);
  const picked=[], needed=[];
  for (const rank of pattern.ranks) {
    const index=natural.findIndex(card=>rankOf(card)===rank);
    if (index===-1) needed.push(rank);
    else picked.push(...natural.splice(index,1));
  }
  if (needed.length>wild.length||(assigned&&needed.length!==wild.length)) return null;
  /** @type {Record<number, number>} */
  const resolved={};
  for (const card of wild.slice(0,needed.length)) {
    const value=assigned?.[card];
    if (value!=null) {
      const index=needed.indexOf(value);
      if (index===-1) return null;
      resolved[card]=value;
      needed.splice(index,1);
    }
  }
  for (const card of wild.slice(0,Object.keys(resolved).length+needed.length)) {
    if (!Object.hasOwn(resolved,card)) resolved[card]=needed.shift();
    picked.push(card);
  }
  return {cards:sortHand(picked),wildRanks:resolved,pattern};
}

function draw(match,seat) {
  if (match.deck.length) match.hands[seat]=sortHand([...match.hands[seat],match.deck.shift()]);
}

export function startDrawFast(count, round=1, deck=shuffle([...deck52(),52,53])) {
  checkPokerTableSize(count);
  const hands=deal(deck,count,5), banker=(round-1)%count;
  const match={
    rules:'draw-five-sequence',stage:'cards',hands,deck:deck.slice(count*5),banker,turn:banker,
    played:hands.map(()=>0),bombed:hands.map(()=>false),ply:0,last:null,lead:null,passes:0,outcome:null,
  };
  draw(match,banker);
  return match;
}

function finish(match,winner) {
  const points=match.hands.map((hand,seat)=>-hand.length*(match.played[seat]===0?2:1)*(match.bombed[seat]?2:1));
  points[winner]=-points.reduce((total,score)=>total+score,0);
  return {winners:[winner],losers:points.flatMap((score,seat)=>score<0?[seat]:[]),reason:'shed',points};
}

function nextLeader(match, first) {
  const count=match.hands.length;
  for (let offset=0;offset<count;offset++) {
    const seat=(first+offset)%count;
    if (canLead(match.hands[seat])) return seat;
  }
  match.outcome={winners:[],losers:[],points:match.hands.map(()=>0),reason:'fast-blocked'};
  return -1;
}

function playDrawFast(match,seat,move) {
  if (match.outcome||match.turn!==seat) throw Error('还没轮到你');
  const hand=match.hands[seat],sequence=match.rules==='draw-five-sequence';
  let nextSeat=next(match.hands.length,seat);
  if (move.kind==='pass') {
    const lead=match.lead;
    if (!lead&&canLead(hand)) throw Error('领出时不能过牌');
    const roundEnded=!lead||++match.passes===match.hands.length-1;
    match.last={kind:'pass',seat,roundEnded};
    if (roundEnded) {
      const leader=lead?.seat??seat;
      for(let i=0;lead&&i<match.hands.length&&match.deck.length;i++) draw(match,(leader+i)%match.hands.length);
      match.lead=null;
      match.passes=0;
      nextSeat=nextLeader(match,leader);
    }
  } else {
    if (move.kind!=='cards') throw Error('不支持的牌桌操作');
    checkSelection(hand,move.cards);
    const jokers=move.cards.filter(joker), wildRanks=move.wildRanks??{};
    if (move.cards.length===1&&jokers.length) throw Error('大小王不能单独出牌');
    if (typeof wildRanks!=='object'||Array.isArray(wildRanks)||!Object.entries(wildRanks).every(([card,rank])=>
      jokers.includes(Number(card))&&Number.isInteger(rank)&&rank>=0&&rank<=two)) throw Error('赖子点数无效');
    const play=resolveDrawFastPlay(move.cards,match.lead?.pattern,sequence,wildRanks);
    if (!play) throw Error(sequence?'请接同型下一点、同型的 2 或更大的炸弹':'牌型不符或压不过上手');
    match.lead={...play,seat};
    match.passes=0;
    match.played[seat]++;
    match.hands[seat]=remaining(hand,move.cards);
    const kind=play.pattern.kind;
    if (kind==='bomb'||kind==='rocket') match.bombed=match.bombed.map((hit,index)=>hit||index!==seat);
    match.last={seat,kind:'cards',cards:play.cards,pattern:kind,wildRanks:play.wildRanks};
    if (!match.hands[seat].length) match.outcome=finish(match,seat);
  }
  match.ply++;
  match.turn=nextSeat;
  return match;
}

function view(match,seat) {
  const acting=match.turn===seat&&!match.outcome, hand=match.hands[seat]??[];
  const fastSequence=match.rules==='draw-five-sequence';
  const hint=acting?playChoices(hand,match.lead?.pattern,false,{},fastSequence).next().value:null;
  return {
    stage:match.stage,turn:match.turn,ply:match.ply,last:match.last,counts:match.hands.map(cards=>cards.length),
    hand,hint:hint?.cards??[],hintWildRanks:hint?.wildRanks??{},canPass:acting&&(!!match.lead||!canLead(hand)),
    lead:match.lead,fastSequence,deckCount:match.deck.length,banker:match.banker,
  };
}

export const fast=Object.freeze({
  ...legacy,
  minPlayers:3,
  start:(count,round)=>startDrawFast(count,round),
  play:(match,seat,move)=>match.deck?playDrawFast(match,seat,move):legacy.play(match,seat,move),
  view:(match,seat)=>match.deck?view(match,seat):legacy.view(match,seat),
});

function* playChoices(hand,lead,exact,wildRanks,sequence) {
  const bothKings=sequence&&hand.includes(52)&&hand.includes(53);
  if (bothKings&&exact&&hand.length===2) {
    if (outranks(rocket,lead,sequence)) yield {cards:[52,53],wildRanks:{},pattern:rocket};
    return;
  }
  for (const pattern of sequence?sequencePatterns:patterns) {
    if (pattern.ranks.length>hand.length||exact&&pattern.ranks.length!==hand.length||!outranks(pattern,lead,sequence)) continue;
    const play=fill(hand,pattern,exact?wildRanks:null);
    if (!play) continue;
    if (play.cards.length===1&&joker(play.cards[0])) continue;
    if (bothKings&&play.cards.length===2&&play.cards.every(joker)) continue;
    yield play;
  }
  if (bothKings&&!exact&&outranks(rocket,lead,sequence)) yield {cards:[52,53],wildRanks:{},pattern:rocket};
}

export function resolveDrawFastPlay(cards,lead,sequence=true,wildRanks={}) {
  return playChoices(cards,lead,true,wildRanks,sequence).next().value;
}

// List distinct playable patterns for the table's cycling hint control.
export function drawFastChoices(hand,lead,exact=false,wildRanks={},sequence=true){
  return [...playChoices(hand,lead,exact,wildRanks,sequence)];
}
