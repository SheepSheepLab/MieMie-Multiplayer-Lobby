import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Room} from '../src/room.mjs';
import {cardAt, deck52} from '../src/games/cards.mjs';
import {fast, landlord, playClimbing, startFast, startLandlord} from '../src/games/climbing.mjs';
import {identify, suggestPlay} from '../src/games/climbing-patterns.mjs';
import {legalSevens, playSevens, sevens, sevensLaneState, startSevens} from '../src/games/sevens.mjs';
import {changeGameTable, games, gameTableView, refreshGameTable} from '../src/games/table.mjs';

const cards = (...ranks) => {
  const copies = new Map();
  return ranks.map(rank=>{
    const suit = copies.get(rank)??0;
    copies.set(rank,suit+1);
    return rank>=13 ? rank+39 : cardAt(suit,rank);
  });
};

test('斗地主牌型区分飞机、四带、炸弹与火箭，比较同型及相同长度', () => {
  const kind = ranks => identify(cards(...ranks),'landlord')?.kind;
  assert.equal(kind([0,0,0,1,1,1,6,6]),'plane-ones');
  assert.equal(kind([0,0,0,1,1,1,6,6,9,9]),'plane-pairs');
  assert.equal(kind([0,0,0,0,4,8]),'quad-two');
  assert.equal(kind([0,0,0,0,4,4]),undefined);
  assert.equal(kind([0,0,0,1,1,1,13,14]),undefined);
  assert.equal(kind([8,9,10,11,12]),undefined);
  assert.equal(kind([13,14]),'rocket');
  const lead = identify(cards(0,1,2,3,4),'landlord');
  assert.equal(identify(cards(1,2,3,4,5,6),'landlord',lead),null);
  assert.equal(identify(cards(8,8,8,8),'landlord',lead).kind,'bomb');
  assert.equal(identify(cards(2,2,2,2),'landlord',identify(cards(13,14),'landlord')),null);
});

test('叫分、全员不叫重发、明示底牌及地主春天的零和积分', () => {
  let match = startLandlord(0,[...deck52(),52,53]);
  assert.equal(landlord.view(match,0).hand.length,17);
  assert.deepEqual(landlord.view(match,0).bottom,[]);
  for (let i=0;i<3;i++) match=playClimbing(match,i,{kind:'bid',points:0});
  assert.equal(match.turn,1);
  assert.equal(match.ply,3);
  assert.equal(match.last.kind,'redeal');
  match=playClimbing(match,1,{kind:'bid',points:2});
  assert.throws(()=>playClimbing(match,2,{kind:'bid',points:1}),/叫分/);
  match=playClimbing(match,2,{kind:'bid',points:3});
  assert.deepEqual(match.hands.map(hand=>hand.length),[17,17,20]);
  assert.equal(landlord.view(match,-1).bottom.length,3);
  match.hands[2]=cards(4,4,4,4);
  match=playClimbing(match,2,{kind:'cards',cards:match.hands[2]});
  assert.deepEqual(landlord.outcome(match),{
    winners:[2],losers:[0,1],reason:'shed',points:[-12,-12,24],multiplier:12,spring:true,
  });
});

test('跑得快可选 2、3、4 人，首出规则、有大必压及下家报单', () => {
  for (const count of [2,3,4]) {
    const match = startFast(count);
    assert.deepEqual(match.hands.map(hand=>hand.length),Array(count).fill(count===4?13:16));
    assert.equal(new Set(match.hands.flat()).size, match.hands.flat().length);
    assert.throws(()=>fast.play(match,match.turn,{kind:'pass'}),/不能过牌/);
    assert.throws(()=>fast.play(match,match.turn,{kind:'cards',cards:[match.hands[match.turn].find(c=>c!==match.firstCard)]}),/首出/);
  }
  const match = startFast(2);
  Object.assign(match,{turn:1, firstCard:null, hands:[cards(3),cards(4,8,10)]});
  match.lead={seat:0,cards:cards(2),pattern:identify(cards(2),'fast')};
  assert.deepEqual(suggestPlay(match.hands[1],'fast',match.lead.pattern,null,cards(10)[0]),cards(10));
  assert.throws(()=>fast.play(match,1,{kind:'pass'}),/有牌能压/);
  assert.throws(()=>fast.play(match,1,{kind:'cards',cards:cards(4)}),/报单/);
});

test('憋七首出黑桃七，接相邻张，无可出才扣牌', () => {
  const match = startSevens(3,deck52());
  assert.deepEqual(legalSevens(match,match.turn),[cardAt(0,4)]);
  assert.throws(()=>playSevens(match,match.turn,{kind:'cover',cards:[cardAt(0,4)]}),/接/);
  playSevens(match,match.turn,{kind:'cards',cards:[cardAt(0,4)]});
  assert.deepEqual(match.lanes[0],{low:5,high:5});
  const choices = legalSevens(match,match.turn);
  assert.ok(choices.every(c=>[cardAt(0,3),cardAt(0,5),cardAt(3,4),cardAt(1,4),cardAt(2,4)].includes(c)));
});

test('憋七 A 在最左端，K 在最右端，两端封列且旧存档仍可读取', () => {
  const ace = cardAt(0,11), two = cardAt(0,12), king = cardAt(0,10);
  const match = startSevens(3,deck52());
  Object.assign(match,{ply:5,turn:0,hands:[[ace,two,king],[],[]]});
  match.lanes[0] = {low:1,high:10};
  assert.deepEqual(legalSevens(match,0),[two,king]);
  const kingPlayed = structuredClone(match);
  playSevens(kingPlayed,0,{kind:'cards',cards:[king]});
  assert.deepEqual(kingPlayed.lanes[0],{low:1,high:11,sealed:true});
  assert.deepEqual(legalSevens(kingPlayed,0),[]);
  playSevens(match,0,{kind:'cards',cards:[two]});
  assert.deepEqual(legalSevens(match,0),[ace,king]);
  playSevens(match,0,{kind:'cards',cards:[ace]});
  assert.deepEqual(match.lanes[0],{low:-1,high:10,sealed:true});
  assert.equal(sevensLaneState(match.lanes[0],10),'sealed');
  const savedLane = {low:5,high:12};
  assert.equal(sevensLaneState(savedLane,11),'played');
  assert.equal(sevensLaneState(savedLane,10),'played');
  assert.equal(sevensLaneState(savedLane,12),'empty');
  assert.equal(sevensLaneState(savedLane,3),'open');
});

test('各桌可从开局完整走到结算，提示每次都能作为合法牌提交', () => {
  for(const game of [sevens,landlord,fast,games.fast]) {
    for(let count=game.minPlayers;count<=game.maxPlayers;count++) {
      for(let round=1;round<=20;round++) {
        let match=game.start(count,round);
        const original=new Set(match.hands.flat());
        for(let step=0;!game.outcome(match)&&step<250;step++) {
          const actor=match.turn, view=game.view(match,actor);
          const move=view.stage==='bid'?{kind:'bid',points:view.bids.includes(1)?1:0}
            : view.hint.length?{kind:'cards',cards:view.hint}:view.canCover?{kind:'cover',cards:view.hand.slice(0,1)}:{kind:'pass'};
          match=game.play(match,actor,move);
          assert.equal(new Set(match.hands.flat()).size,match.hands.flat().length);
        }
        const outcome=game.outcome(match);
        assert.equal(outcome?.reason,game===sevens?'sevens-penalty':'shed',game.id+' did not finish');
        assert.equal(outcome.points.reduce((sum,score)=>sum+score,0),0);
        assert.equal(outcome.points.length,count);
        const dealt=game===games.fast?count*5+1:game===landlord?51:game===fast&&count!==4?16*count:52;
        assert.equal(original.size,dealt);
      }
    }
  }
});

test('桌局视图隔离手牌，来宾重连续原手牌，候席玩家下一局入座', () => {
  const room=Room.create({name:'房主'},'host','纸牌测试');
  const host=room.state.players[0].id;
  const guest=room.join({name:'来宾'},'guest');
  const third=room.join({name:'三号'},'third');
  const roster=()=>room.state.players.filter(Boolean);
  const view=actor=>gameTableView(room,roster(),actor);
  const send=(actor,action,fields={})=>changeGameTable(room,roster(),actor,{
    action,tableId:view(actor)?.id??null,revision:view(actor)?.revision??0,...fields,
  });
  send(host,'open',{game:'fast'});
  send(host,'ready',{ready:true});send(guest,'ready',{ready:true});send(third,'ready',{ready:true});
  send(host,'start');
  const watcher=room.join({name:'观众'},'watcher');
  refreshGameTable(room,roster(),900);
  const own = view(guest).match.hand;
  assert.equal(own.length,5);
  assert.ok(view(host).match.hand.every(card=>!own.includes(card)));
  const spectator = view(watcher).match;
  assert.deepEqual(spectator.hand,[]);
  for(const name of ['hands','bottom','deck']) assert.ok(!Object.hasOwn(spectator,name));
  room.disconnect(guest);
  refreshGameTable(room,roster(),1000);
  room.join({name:'来宾'},'guest');
  refreshGameTable(room,roster(),2000);
  assert.deepEqual(view(guest).match.hand,own);
  send(guest,'resign');
  assert.equal(view(watcher).mySeat,3);
  assert.deepEqual(view(watcher).match.hand,[]);
  assert.deepEqual(view(guest).match.hand,[]);
});
