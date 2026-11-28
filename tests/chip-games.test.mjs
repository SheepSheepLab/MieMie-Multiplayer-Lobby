import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cardAt, deck52} from '../src/games/cards.mjs';
import {bestHoldem, holdem, playHoldem, startHoldem} from '../src/games/holdem.mjs';
import {blackjack, playBlackjack, rollForDealer, scoreBlackjack, startBlackjack} from '../src/games/blackjack.mjs';
import {Room} from '../src/room.mjs';
import {changeGameTable, gameTableView, refreshGameTable} from '../src/games/table.mjs';

const c = (value,suit=0)=>cardAt(suit,value===2?12:value-3);
function rig(...first) {
  assert.equal(new Set(first).size,first.length);
  return [...first,...[...deck52(),52,53].filter(card=>!first.includes(card))];
}
const points = match=>match.outcome?.points;

function blackjackWithThirdJack(guestFirst,dealerFirst,guestSecond,dealerSecond,...draws) {
  return startBlackjack(3,{dealer:0,deck:rig(guestFirst,c(14,3),dealerFirst,guestSecond,c(12,3),dealerSecond,...draws)});
}

test('德州三人按钮翻牌前先动，翻牌后小盲先动，能比较 A2345 和踢脚',()=>{
  const match=startHoldem(3,1,deck52());
  assert.equal(match.small,1);
  assert.equal(match.big,2);
  assert.equal(match.turn,0);
  assert.deepEqual(match.holes,[[2,5],[0,3],[1,4]]);
  playHoldem(match,0,{kind:'call'});
  playHoldem(match,1,{kind:'call'});
  playHoldem(match,2,{kind:'check'});
  assert.equal(match.stage,'flop');
  assert.equal(match.turn,1);
  assert.deepEqual(bestHoldem([c(14),c(2,1),c(3,2),c(4,3),c(5,1),c(13),c(13,1)]),[4,5]);
  assert.deepEqual(bestHoldem([c(11),c(11,1),c(7,2),c(4,3),c(14),c(10),c(8,1)]),[1,11,14,10,8]);
});

test('三人德州全下按主池和边池各自判牌，筹码守恒且牌库不进入来宾视图',()=>{
  const deck=rig(c(13),c(12),c(14),c(13,1),c(12,1),c(14,1),
    c(3,2),c(2),c(7,1),c(9,2),c(8,2),c(11,3),c(6,3),c(4));
  const match=startHoldem(3,1,deck,[20,50,100]);
  assert.deepEqual(holdem.view(match,-1).hand,[]);
  assert.ok(!('deck' in holdem.view(match,0)));
  playHoldem(match,0,{kind:'all-in'});
  playHoldem(match,1,{kind:'all-in'});
  assert.equal(holdem.view(match,2).options.canRaise,false);
  playHoldem(match,2,{kind:'call'});
  assert.deepEqual(points(match),[40,10,-50]);
  assert.deepEqual(match.outcome.pots.map(pot=>[pot.amount,pot.winners]),[[60,[0]],[60,[1]]]);
  assert.equal(holdem.view(match,-1).revealed.length,3);
});

test('德州短全下单次不重开加注，累计达到完整加注幅度时重开',()=>{
  function begin(stacks){
    const match=startHoldem(4,1,deck52(),stacks);
    playHoldem(match,3,{kind:'call'});
    playHoldem(match,0,{kind:'raise',amount:4});
    playHoldem(match,1,{kind:'call'});
    playHoldem(match,2,{kind:'all-in'});
    return match;
  }
  const short=begin([100,100,5,100]);
  playHoldem(short,3,{kind:'call'});
  assert.equal(short.turn,0);
  assert.equal(holdem.view(short,0).options.canRaise,false);
  assert.throws(()=>playHoldem(short,0,{kind:'raise',amount:7}),/不可再加注/);
  const cumulative=begin([100,100,5,6]);
  playHoldem(cumulative,3,{kind:'all-in'});
  assert.equal(holdem.view(cumulative,0).options.canRaise,true);
  assert.equal(holdem.view(cumulative,0).options.min,8);
});

test('德州平分余筹从按钮左手起，弃牌者不会被摊牌',()=>{
  const deck=rig(c(3),c(4),c(5),c(6),c(7),c(8),c(9),
    c(10,1),c(11,1),c(12,1),c(9,2),c(13,1),c(10,2),c(14,1));
  const match=startHoldem(3,1,deck);
  playHoldem(match,0,{kind:'raise',amount:5});
  playHoldem(match,1,{kind:'call'});
  playHoldem(match,2,{kind:'call'});
  playHoldem(match,1,{kind:'raise',amount:2});
  playHoldem(match,2,{kind:'fold'});
  playHoldem(match,0,{kind:'call'});
  while(!match.outcome) playHoldem(match,match.turn,{kind:'check'});
  assert.deepEqual(points(match),[2,3,-5]);
  assert.deepEqual(match.revealed.map(entry=>entry.seat),[0,1]);
});

test('德州独赢时不摊牌，未被跟注的筹码退回',()=>{
  const match=startHoldem(3,1,deck52(),[100,50,100]);
  playHoldem(match,0,{kind:'all-in'});
  playHoldem(match,1,{kind:'fold'});
  playHoldem(match,2,{kind:'fold'});
  assert.deepEqual(points(match),[3,-1,-2]);
  assert.deepEqual(match.revealed,[]);
  assert.deepEqual(match.stacks,[103,49,98]);
});

test('21 点掷骰最大者坐庄，相同点数仅并列者重掷',()=>{
  const values=[6,6,4,2,5];
  assert.deepEqual(rollForDealer(3,()=>values.shift()),{
    dealer:1,dice:[[{seat:0,value:6},{seat:1,value:6},{seat:2,value:4}],[{seat:0,value:2},{seat:1,value:5}]],
  });
});

test('21 点 A 和大小王择优，A 加王直接杰克，庄家杰克遇杰克和局、遇双王输',()=>{
  for (const card of [c(10),c(11,1),c(12,2),c(13,3),52,53]) {
    assert.equal(scoreBlackjack([c(14,2),card],true).kind,'jack');
  }
  assert.equal(scoreBlackjack([c(14),52,c(5)],false).total,16);
  assert.equal(scoreBlackjack([c(14),52,c(5)],false).soft,true);
  const openingHand=blackjackWithThirdJack(c(14),c(5),52,c(8));
  assert.deepEqual(points(openingHand),[-40,20,20]);
  assert.equal(openingHand.outcome.nextDealer,0);
  const dealerWins=startBlackjack(3,{dealer:0,deck:rig(52,c(11),c(14),53,c(7),c(10,1))});
  playBlackjack(dealerWins,2,{kind:'concede'});
  assert.deepEqual(points(dealerWins),[-80,100,-20]);
  assert.equal(dealerWins.outcome.nextDealer,1);
  const twoJacks=blackjackWithThirdJack(c(14,1),c(14),c(13,1),c(10));
  assert.deepEqual(points(twoJacks),[0,0,0]);
  const dealerJokers=blackjackWithThirdJack(c(8),52,c(10),53);
  assert.deepEqual(points(dealerJokers),[200,-100,-100]);
});

test('庄家首发杰克，挑战一次补三张，成功与爆牌分别加减五倍',()=>{
  const opening=[c(2),c(5),c(14),c(3),c(5,1),52,c(4),c(5,3),c(6),c(4,1),c(4,2),c(4,3)];
  const match=startBlackjack(3,{dealer:0,deck:rig(...opening)});
  assert.deepEqual(blackjack.view(match,1).options,['challenge','concede']);
  assert.equal(blackjack.view(match,2).dealerScore.kind,'jack');
  assert.throws(()=>playBlackjack(match,1,{kind:'hit'}),/不能执行/);
  playBlackjack(match,1,{kind:'challenge'});
  assert.equal(match.hands[1][0].cards.length,5);
  playBlackjack(match,2,{kind:'challenge'});
  assert.deepEqual(points(match),[0,50,-50]);
  assert.equal(match.outcome.nextDealer,1);
  const sweep=startBlackjack(3,{dealer:0,deck:rig(...opening)});
  playBlackjack(sweep,1,{kind:'concede'});
  playBlackjack(sweep,2,{kind:'concede'});
  assert.deepEqual(points(sweep),[40,-20,-20]);
  assert.equal(sweep.outcome.nextDealer,0);
});

test('庄家首发杰克时，同桌杰克、双王、五小龙逐人结算',()=>{
  const match=startBlackjack(4,{dealer:0,deck:rig(c(14,1),52,c(2),c(14),c(10,1),53,c(3),c(10),c(4),c(5),c(6))});
  assert.equal(match.turn,3);
  assert.deepEqual(blackjack.view(match,1).options,[]);
  assert.deepEqual(blackjack.view(match,2).options,[]);
  playBlackjack(match,3,{kind:'challenge'});
  assert.deepEqual(points(match),[-150,0,100,50]);
  assert.deepEqual(match.breakdown.slice(1).map(([hand])=>hand.kind),['jack','jokers','five']);
  assert.equal(match.outcome.nextDealer,2);
});

test('21 点七小龙得七倍、五小龙得五倍，先出特殊牌的人下一局坐庄',()=>{
  const match=startBlackjack(3,{dealer:0,deck:rig(c(7),c(2,3),c(10),c(7,1),c(3,3),c(8),
    c(7,2),c(2,2),c(3,2),c(4,2))});
  assert.equal(blackjack.view(match,1).dealerCards.length,1);
  assert.deepEqual(blackjack.view(match,-1).hands,[]);
  playBlackjack(match,1,{kind:'hit'});
  for(let i=0;i<3;i++) playBlackjack(match,2,{kind:'hit'});
  assert.deepEqual(points(match),[-120,70,50]);
  assert.equal(match.outcome.nextDealer,1);
  assert.equal(match.outcome.dealerChange,true);
  const next=blackjack.start(3,2,{previous:match,previousPlayers:['a','b','c'],players:['a','d','b']});
  assert.equal(next.dealer,2);
  assert.deepEqual(next.dice,[]);
});

test('21 点庄家看到自己的底牌和闲家的补牌，闲家起手牌在分牌后仍保密',()=>{
  const initial=[c(5),c(6),c(5,1),c(10),c(4),c(7)];
  const match=blackjackWithThirdJack(...initial);
  assert.deepEqual(blackjack.view(match,0).dealerCards,[initial[1],initial[3]]);
  assert.deepEqual(blackjack.view(match,0).exposedHands[1],[{hidden:2,cards:[]}]);
  assert.deepEqual(blackjack.view(match,1).dealerCards,[initial[1]]);
  assert.equal(blackjack.view(match,-1).exposedHands,undefined);
  playBlackjack(match,1,{kind:'split'});
  assert.deepEqual(blackjack.view(match,0).exposedHands[1],[{hidden:1,cards:[initial[4]]},{hidden:1,cards:[initial[5]]}]);
  assert.equal(blackjack.view(match,1).exposedHands,undefined);
});

test('第五张爆牌罚五倍，适用于闲家和庄家，筹码不叠乘',()=>{
  const player=blackjackWithThirdJack(c(5),c(10),c(5,1),c(8),c(4),c(4,1),c(4,2));
  for(let i=0;i<3;i++) playBlackjack(player,1,{kind:'hit'});
  assert.deepEqual(points(player),[30,-50,20]);
  assert.equal(player.breakdown[1][0].kind,'five-bust');
  assert.equal(player.outcome.dealerChange,false);
  const dealer=blackjackWithThirdJack(c(10),c(2),c(9),c(3),c(4),c(6),c(8));
  playBlackjack(dealer,1,{kind:'stand'});
  assert.deepEqual(points(dealer),[-70,50,20]);
  assert.equal(blackjack.view(dealer,-1).dealerScore.kind,'five-bust');
});

test('同一局两名闲家都出五小龙时，庄位归先到五张的人',()=>{
  const match=startBlackjack(3,{dealer:0,deck:rig(c(2),c(2,1),c(10),c(3),c(3,1),c(8),
    c(4),c(5),c(6),c(4,1),c(5,1),c(6,1))});
  for(const player of [1,2]) for(let i=0;i<3;i++) playBlackjack(match,player,{kind:'hit'});
  assert.deepEqual(points(match),[-100,50,50]);
  assert.equal(match.outcome.nextDealer,1);
});

test('21 点分牌不算杰克，加倍只补一张，庄家软 17 停牌',()=>{
  const split=blackjackWithThirdJack(c(14,1),c(10),c(14,2),c(8),52,c(7));
  playBlackjack(split,1,{kind:'split'});
  assert.deepEqual(points(split),[-30,10,20]);
  assert.equal(split.breakdown[1][0].kind,'ordinary');
  const double=blackjackWithThirdJack(c(5),c(14),c(6),c(6,1),c(10));
  playBlackjack(double,1,{kind:'double'});
  assert.deepEqual(points(double),[-40,20,20]);
  assert.equal(double.dealerCards.length,2);
  assert.equal(double.hands[1][0].cards.length,3);
});

test('德州三人桌来宾离线超时自动弃牌，另两人仍可行动',()=>{
  const room=Room.create({name:'房主'},'host','桌');
  const host=room.state.players[0].id;
  const a=room.join({name:'甲'},'a'), b=room.join({name:'乙'},'b');
  const roster=()=>room.state.players.filter(Boolean);
  const view=id=>gameTableView(room,roster(),id);
  const send=(id,action,fields={})=>changeGameTable(room,roster(),id,{action,...fields,
    tableId:view(id)?.id??null,revision:view(id)?.revision??0});
  send(host,'open',{game:'holdem'});
  for(const id of [host,a,b]) send(id,'ready',{ready:true});
  send(host,'start');
  room.disconnect(a);
  assert.equal(refreshGameTable(room,roster(),1000),61000);
  assert.throws(()=>send(host,'play',{kind:'call'}),/当前不能出手/);
  refreshGameTable(room,roster(),61001);
  assert.equal(view(host).phase,'playing');
  assert.deepEqual(view(host).withdrawn,[1]);
  assert.equal(view(host).match.folded[1],true);
  send(host,'play',{kind:'call'});
  send(b,'play',{kind:'check'});
  assert.equal(view(host).match.stage,'flop');
});
