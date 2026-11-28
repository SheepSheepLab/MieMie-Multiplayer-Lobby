import {checkPokerTableSize, deck52, randomBelow, rankOf, shuffle} from './cards.mjs';

const bet = 10;
const indices = rows => rows.map((_,i)=>i);
const clockwise = (dealer,count) => Array.from({length:count},(_,i)=>(dealer+i+1)%count);
const joker = card => card===52||card===53;
const ace = card => rankOf(card)===11;
const ten = card => joker(card)||[7,8,9,10].includes(rankOf(card));
const lowValue = card => joker(card)?0:ace(card)?1:rankOf(card)===12?2:Math.min(10,rankOf(card)+3);
const promotes = new Set(['five','sevens','jokers']);
export const blackjackNames = Object.freeze({
  ordinary:'普通点数',jack:'杰克',five:'五小龙',sevens:'七小龙',jokers:'双王',bust:'爆牌',
  'five-bust':'第五张爆牌',retired:'退出本局',
});

export function scoreBlackjack(cards,opening=false) {
  const low = cards.reduce((sum,card)=>sum+lowValue(card),0);
  const flexible = cards.filter(card=>ace(card)||joker(card)).length;
  const extra = Math.min(flexible,Math.max(0,Math.floor((21-low)/10)))*10;
  const total = low+extra;
  const result = (kind,multiplier) => ({kind,multiplier,total,soft:extra>0});
  if (low>21) return cards.length===5?result('five-bust',5):result('bust',1);
  if (opening&&cards.length===2) {
    if (cards.every(joker)) return result('jokers',10);
    if (cards.some(ace)&&cards.some(ten)) return result('jack',2);
  }
  if (cards.length===3&&cards.every(card=>rankOf(card)===4)) return result('sevens',7);
  if (cards.length===5) return result('five',5);
  return result('ordinary',1);
}

export function rollForDealer(count,die=()=>randomBelow(6)+1) {
  let tied = Array.from({length:count},(_,i)=>i);
  const dice = [];
  while (tied.length>1) {
    const rolls = tied.map(seat=>({seat,value:die()}));
    dice.push(rolls);
    const highest = Math.max(...rolls.map(roll=>roll.value));
    tied = rolls.filter(roll=>roll.value===highest).map(roll=>roll.seat);
  }
  return {dealer:tied[0],dice};
}

const handFor = (cards=[],canJack=true) => ({cards,wager:bet,opening:canJack,done:false,retired:false});
const draw = match => match.deck[match.cursor++];
const scoreHand = hand => scoreBlackjack(hand.cards,hand.opening);
const openedSpecial = score => score.kind==='jack'||score.kind==='jokers';
const busted = score => score.kind==='bust'||score.kind==='five-bust';

function qualify(match,seat,score) {
  if (match.nextDealer===null&&promotes.has(score.kind)) match.nextDealer=seat;
}

function settleHand(hand,player,dealer) {
  if (dealer.kind==='jokers') return -10;
  if (dealer.kind==='jack') {
    if (player.kind==='jokers') return 10;
    if (player.kind==='jack') return 0;
    if (hand.challenged) return player.kind==='five'?5:-5;
    return -2;
  }
  if (openedSpecial(player)) return player.multiplier;
  if (busted(player)) return -player.multiplier;
  if (busted(dealer)) return Math.max(player.multiplier,dealer.multiplier);
  if (player.multiplier!==dealer.multiplier) {
    return player.multiplier>dealer.multiplier ? player.multiplier : -dealer.multiplier;
  }
  if (player.multiplier>1||player.total===dealer.total) return 0;
  return player.total>dealer.total ? 1 : -1;
}

function finish(match) {
  let dealerScore=scoreBlackjack(match.dealerCards,true);
  const hasUnresolved = match.hands.flat().some(hand=>{
    const score=scoreHand(hand);
    return !hand.retired&&!busted(score)&&!openedSpecial(score);
  });
  if (!openedSpecial(dealerScore)&&hasUnresolved) {
    while (dealerScore.kind==='ordinary'&&dealerScore.total<17) {
      match.dealerCards.push(draw(match));
      dealerScore=scoreBlackjack(match.dealerCards,false);
    }
    qualify(match,match.dealer,dealerScore);
  }
  match.breakdown = match.hands.map(hands=>hands.map(hand=>{
    const score=scoreHand(hand);
    const delta=(hand.retired?-1:settleHand(hand,score,dealerScore))*hand.wager;
    return {kind:hand.retired?'retired':score.kind,total:score.total,wager:hand.wager,delta};
  }));
  const points = match.breakdown.map(hands=>hands.reduce((sum,hand)=>sum+hand.delta,0));
  points[match.dealer]=points.reduce((total,value)=>total-value,0);
  match.outcome = {
    winners:indices(points).filter(seat=>points[seat]>0),losers:indices(points).filter(seat=>points[seat]<0),
    points, reason:'blackjack', nextDealer:match.nextDealer??match.dealer,
    dealerChange:match.nextDealer!==null&&match.nextDealer!==match.dealer,
  };
  match.turn=-1;
  match.handIndex=-1;
}

function advance(match) {
  for (const seat of clockwise(match.dealer,match.hands.length)) {
    const index=match.hands[seat].findIndex(hand=>!hand.done);
    if (index>=0) { match.turn=seat;match.handIndex=index;return; }
  }
  finish(match);
}

export function startBlackjack(count, options={}) {
  checkPokerTableSize(count);
  const {deck=shuffle([...deck52(),52,53]),die}=options;
  const {dealer,dice} = options.dealer==null?rollForDealer(count,die):{dealer:options.dealer,dice:[]};
  const match = {
    deck,cursor:0,dealer,dice,dealerCards:[],hands:Array.from({length:count},(_,seat)=>seat===dealer?[]:[handFor()]),
    turn:-1,handIndex:-1,nextDealer:null,outcome:null,breakdown:[],ply:0,last:null,dealerJack:false,
  };
  const order = clockwise(dealer,count);
  for (let round=0;round<2;round++) for (const seat of order) {
    if (seat===dealer) match.dealerCards.push(draw(match));
    else match.hands[seat][0].cards.push(draw(match));
  }
  for (const seat of order) {
    const cards=seat===dealer?match.dealerCards:match.hands[seat][0].cards;
    const score=scoreBlackjack(cards,true);
    qualify(match,seat,score);
    if (seat!==dealer&&openedSpecial(score)) match.hands[seat][0].done=true;
  }
  const opening=scoreBlackjack(match.dealerCards,true);
  match.dealerJack=opening.kind==='jack';
  if (opening.kind==='jokers') finish(match);
  else advance(match);
  return match;
}

function movesFor(match,seat) {
  if(match.outcome||match.turn!==seat||match.handIndex<0) return [];
  if(match.dealerJack) return ['challenge','concede'];
  const hand=match.hands[seat][match.handIndex];
  const actions=['hit','stand'];
  if (hand.cards.length===2) {
    actions.push('double');
    if (match.hands[seat].length===1&&rankOf(hand.cards[0])===rankOf(hand.cards[1])) actions.push('split');
  }
  return actions;
}

function checkDraw(match, hand, seat, lock) {
  const score = scoreHand(hand);
  qualify(match,seat,score);
  // A player at 21 may still attempt a five-card dragon. Split aces and doubles stop immediately.
  hand.done = lock||score.kind!=='ordinary';
}

export function playBlackjack(match,seat,move) {
  if (!movesFor(match,seat).includes(move.kind)) throw Error('当前不能执行这项操作');
  const hand=match.hands[seat][match.handIndex];
  if (move.kind==='challenge') {
    hand.challenged=true;
    for(let i=0;i<3;i++) hand.cards.push(draw(match));
    checkDraw(match,hand,seat,true);
  } else if (move.kind==='split') {
    const splitAces=ace(hand.cards[0]);
    match.hands[seat]=hand.cards.map(card=>handFor([card,draw(match)],false));
    match.hands[seat].forEach(hand=>checkDraw(match,hand,seat,splitAces));
  } else if (move.kind==='stand'||move.kind==='concede') hand.done=true;
  else {
    if (move.kind==='double') hand.wager*=2;
    hand.cards.push(draw(match));
    checkDraw(match,hand,seat,move.kind==='double');
  }
  match.ply++;
  match.last={seat,kind:move.kind};
  advance(match);
  return match;
}

function withdraw(match,seats) {
  for (const seat of seats) match.hands[seat].forEach(hand=>{
    if (!hand.done) { hand.done=true; hand.retired=!match.dealerJack; }
  });
  match.ply++;
  match.last={seat:seats[0],kind:'withdraw'};
  advance(match);
  return match;
}

export const blackjack = Object.freeze({
  id:'blackjack',title:'21 点',minPlayers:3,maxPlayers:4,
  start(count,_round,{previous,previousPlayers,players}={}) {
    const owner=previousPlayers?.[previous?.outcome?.nextDealer];
    const seat=owner==null?-1:players.indexOf(owner);
    return startBlackjack(count,{dealer:seat>=0?seat:null});
  },
  play:playBlackjack,withdraw,outcome:match=>match.outcome,
  view(match,viewer) {
    const complete=!!match.outcome, isDealer=viewer===match.dealer;
    const dealerVisible=complete||match.dealerJack||isDealer;
    return {
      family:'blackjack',stage:'cards',turn:match.turn,ply:match.ply,last:match.last,
      dealer:match.dealer,dealerCards:dealerVisible?match.dealerCards:match.dealerCards.slice(0,1),dice:match.dice,dealerJack:match.dealerJack,
      handIndex:match.handIndex, counts:match.hands.map(hands=>hands.map(hand=>hand.cards.length)),
      ...(isDealer&&!complete?{exposedHands:match.hands.map(hands=>hands.map(hand=>{
        // After a split each hand still contains one of the two original cards.
        const hidden=hand.opening?2:1;
        return {hidden,cards:hand.cards.slice(hidden)};
      }))}:{}),
      ...(viewer>=0?{handSeat:viewer}:{}),
      hands:viewer>=0?match.hands[viewer].map(hand=>({cards:hand.cards,wager:hand.wager,done:hand.done,score:scoreHand(hand)})):[],
      options:movesFor(match,viewer), breakdown:complete?match.breakdown:[],
      dealerScore:dealerVisible?scoreBlackjack(match.dealerCards,true):null,
    };
  },
});
