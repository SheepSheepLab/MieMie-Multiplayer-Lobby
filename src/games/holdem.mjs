import {checkPokerTableSize, deck52, rankOf, shuffle, suitOf} from './cards.mjs';

const blinds = [1,2];
const stages = ['preflop','flop','turn','river'];
const indices = values => values.map((_,i)=>i);
const sum = values => values.reduce((total,value)=>total+value,0);
const after = (seat,count) => Array.from({length:count},(_,i)=>(seat+i+1)%count);
const pokerRank = card => rankOf(card)===12 ? 2 : rankOf(card)+3;
export const rankNames = ['高牌','一对','两对','三条','顺子','同花','葫芦','四条','同花顺'];

function straightHigh(ranks) {
  const values = [...new Set(ranks)];
  if (values.length!==5) return 0;
  if (values.join(',')==='14,5,4,3,2') return 5;
  return values[0]-values[4]===4 ? values[0] : 0;
}

function fiveCards(cards) {
  const ranks = cards.map(pokerRank).sort((a,b)=>b-a);
  const flush = cards.every(card=>suitOf(card)===suitOf(cards[0]));
  const straight = straightHigh(ranks);
  const multiples = [...new Set(ranks)].map(rank=>[ranks.filter(r=>r===rank).length,rank])
    .sort((a,b)=>b[0]-a[0]||b[1]-a[1]);
  const [[n,first],[m,second]=[]] = multiples;
  if (flush&&straight) return [8,straight];
  if (n===4) return [7,first,second];
  if (n===3&&m===2) return [6,first,second];
  if (flush) return [5,...ranks];
  if (straight) return [4,straight];
  if (n===3) return [3,...multiples.map(([,rank])=>rank)];
  if (n===2) return [m===2?2:1,...multiples.map(([,rank])=>rank)];
  return [0,...ranks];
}

function compareRank(a,b) {
  for (let i=0;i<Math.max(a.length,b.length);i++) {
    if (a[i]!==b[i]) return (a[i]??0)-(b[i]??0);
  }
  return 0;
}

export function bestHoldem(cards) {
  if (cards.length!==7) throw Error('摊牌需要两张手牌和五张公共牌');
  let best = [];
  for (let a=0;a<cards.length;a++) for (let b=a+1;b<cards.length;b++) {
    const rank = fiveCards(cards.filter((_,i)=>i!==a&&i!==b));
    if (compareRank(rank,best)>0) best=rank;
  }
  return best;
}

function takeChips(match,seat,amount) {
  const paid = Math.min(amount,match.stacks[seat]);
  match.stacks[seat]-=paid;
  match.put[seat]+=paid;
  match.paid[seat]+=paid;
  return paid;
}

const liveSeats = match => indices(match.stacks).filter(seat=>!match.folded[seat]);
const fundedSeats = match => liveSeats(match).filter(seat=>match.stacks[seat]>0);
const price = (match,seat) => fundedSeats(match).length>1 ? match.price
  : Math.max(match.put[seat],...liveSeats(match).map(i=>match.put[i]));

function options(match,seat) {
  if (match.outcome||seat!==match.turn||match.folded[seat]||!match.stacks[seat]) return null;
  const required = price(match,seat)-match.put[seat];
  const cappedCall = Math.min(required,match.stacks[seat]);
  const max = match.put[seat]+match.stacks[seat];
  const canRaise = fundedSeats(match).length>1&&max>match.price
    &&(match.acted[seat]===null||match.price-match.acted[seat]>=match.raiseSize);
  return {call:cappedCall,check:required===0,canRaise,min:match.price+match.raiseSize,max,
    canAllIn:canRaise||max<=price(match,seat)};
}

function needsAction(match,seat) {
  if (match.folded[seat]||!match.stacks[seat]) return false;
  if (match.put[seat]<price(match,seat)) return true;
  return fundedSeats(match).length>1&&match.acted[seat]===null;
}

function showdown(match) {
  const seats = liveSeats(match);
  const contested = seats.length>1;
  const ranked = new Map(contested ? seats.map(seat=>[seat,bestHoldem([...match.holes[seat],...match.board])]) : []);
  const payouts = match.paid.map(()=>0);
  const pots = [];
  let previous = 0;
  const levels = [...new Set(match.paid.filter(Boolean))].sort((a,b)=>a-b);
  for (const level of levels) {
    const contributors = indices(match.paid).filter(seat=>match.paid[seat]>=level);
    const amount = (level-previous)*contributors.length;
    const eligible = contributors.filter(seat=>!match.folded[seat]);
    if (contributors.length===1||!eligible.length) {
      for (const seat of contributors) payouts[seat]+=level-previous;
    } else {
      let winners = eligible;
      if (contested) {
        const rankedSeats = [...eligible].sort((a,b)=>compareRank(ranked.get(b),ranked.get(a)));
        winners = rankedSeats.filter(seat=>compareRank(ranked.get(seat),ranked.get(rankedSeats[0]))===0);
      }
      winners = after(match.button,match.stacks.length).filter(seat=>winners.includes(seat));
      const each = Math.floor(amount/winners.length), extra = amount%winners.length;
      winners.forEach((seat,i)=>{ payouts[seat]+=each+(i<extra?1:0); });
      pots.push({amount,winners,eligible});
    }
    previous=level;
  }
  const points = payouts.map((payout,seat)=>payout-match.paid[seat]);
  match.stacks = match.stacks.map((stack,i)=>stack+payouts[i]);
  match.revealed = contested ? seats.map(seat=>({seat,cards:match.holes[seat],category:ranked.get(seat)[0]})) : [];
  match.outcome = {
    winners:indices(points).filter(seat=>points[seat]>0),losers:indices(points).filter(seat=>points[seat]<0),
    reason:contested?'showdown':'uncontested',points,pots,
  };
  match.turn = -1;
}

function advance(match,from) {
  for (;;) {
    if (liveSeats(match).length<=1) { showdown(match);return; }
    const next = after(from,match.stacks.length).find(seat=>needsAction(match,seat));
    if (next!==undefined) { match.turn=next;return; }
    const street = stages.indexOf(match.stage)+1;
    if (street===stages.length) { showdown(match);return; }
    match.stage=stages[street];
    match.cursor++; // Burn one card before each community-card deal.
    const count = street===1?3:1;
    match.board.push(...match.deck.slice(match.cursor,match.cursor+count));
    match.cursor+=count;
    match.put.fill(0);
    match.acted.fill(null);
    match.price=0;
    match.raiseSize=blinds[1];
    from=match.button;
  }
}

/** @param {number} count @param {number} [round] @param {number[]} [deck] @param {number[]} [initial] */
export function startHoldem(count,round=1,deck=shuffle(deck52()),initial) {
  checkPokerTableSize(count);
  const button = (round-1)%count;
  const small = (button+1)%count, big=(small+1)%count;
  const holes = Array.from({length:count},()=>[]);
  let cursor=0;
  const order = after(button,count);
  for (let deal=0;deal<2;deal++) for (const seat of order) holes[seat].push(deck[cursor++]);
  const match = {
    deck,cursor,holes,button,small,big,stage:'preflop',board:[],turn:0,ply:0,last:null,
    stacks:[...(initial??Array(count).fill(100))],put:Array(count).fill(0),paid:Array(count).fill(0),acted:Array(count).fill(null),
    folded:Array(count).fill(false),price:blinds[1],raiseSize:blinds[1],outcome:null,revealed:[],
  };
  takeChips(match,small,blinds[0]);
  takeChips(match,big,blinds[1]);
  advance(match,big);
  return match;
}

export function playHoldem(match,seat,move) {
  const moves=options(match,seat);
  if (!moves) throw Error('还没轮到你下注');
  const {kind}=move;
  let chips=0;
  if (kind==='fold') match.folded[seat]=true;
  else if (kind==='check'&&moves.check) { /* No wager. */ }
  else if (kind==='call'&&moves.call>0) chips=takeChips(match,seat,moves.call);
  else if (kind==='raise'||kind==='all-in') {
    const to=kind==='all-in'?moves.max:move.amount;
    if (kind==='all-in'&&moves.canAllIn&&to<=price(match,seat)) chips=takeChips(match,seat,match.stacks[seat]);
    else {
      if (!moves.canRaise||!Number.isSafeInteger(to)||to>moves.max||to<=match.price
          ||to<moves.min&&to!==moves.max) throw Error('加注金额不合法或本轮不可再加注');
      const increase=to-match.price;
      chips=takeChips(match,seat,to-match.put[seat]);
      if (increase>=match.raiseSize) match.raiseSize=increase;
      match.price=to;
    }
  } else throw Error('当前不能这样下注');
  match.acted[seat]=match.price;
  match.last={seat,kind,chips};
  match.ply++;
  advance(match,seat);
  return match;
}

function withdraw(match, seats) {
  const folding=seats.filter(seat=>!match.folded[seat]&&match.stacks[seat]>0);
  folding.forEach(seat=>{ match.folded[seat]=true; });
  if (!folding.length) return match;
  match.ply++;
  match.last = {seat:folding[0],kind:'fold',chips:0};
  // Keep the current turn when a waiting player disconnects and another call is still due.
  advance(match,(match.turn-1+match.stacks.length)%match.stacks.length);
  return match;
}

export const holdem = Object.freeze({
  id:'holdem',title:'德州扑克',minPlayers:3,maxPlayers:4,
  start:(count,round)=>startHoldem(count,round),play:playHoldem,withdraw,outcome:match=>match.outcome,
  view(match,viewer) {
    return {
      family:'holdem', stage:match.stage, turn:match.turn, ply:match.ply, last:match.last, board:match.board,
      button:match.button, small:match.small, big:match.big, stacks:match.stacks, put:match.put, folded:match.folded,
      pot:sum(match.paid), hand:match.holes[viewer]??[], options:options(match,viewer),revealed:match.revealed,
    };
  },
});
