import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deck52} from '../src/games/cards.mjs';
import {drawFastChoices,fast,startDrawFast} from '../src/games/fast.mjs';
import {games} from '../src/games/table.mjs';
import {computerMove} from '../src/games/table-assist.mjs';

const play=(match,seat,cards,wildRanks)=>fast.play(match,seat,{kind:'cards',cards,wildRanks});
const fixture=(hands,deck=[])=>({
  ...startDrawFast(hands.length),hands,deck,
});

test('跑得快初始发五张，庄家额外摸一张后首出，手牌和牌堆保密',()=>{
  for(const count of [3,4]){
    const match=startDrawFast(count,1,[...deck52(),52,53]);
    assert.deepEqual(match.hands.map(hand=>hand.length),[6,...Array(count-1).fill(5)]);
    assert.equal(new Set([...match.hands.flat(),...match.deck]).size,54);
    const view=fast.view(match,-1);
    assert.deepEqual(view.hand,[]);
    assert.equal(view.deck,undefined);
    assert.equal(view.deckCount,53-5*count);
    play(match,0,[0]);
    assert.equal(match.turn,1);
    assert.equal(match.hands[1].length,5);
    assert.equal(fast.view(match,0).hand.length,5);
  }
  assert.equal(games.fast.start(4,2).banker,1);
});

test('普通牌只接紧邻点数，持有可接牌也能过',()=>{
  const match=fixture([[0,9],[1,2,12],[2,8]],[11,14,16]);
  play(match,0,[0]);
  assert.deepEqual(fast.view(match,1).hint,[1]);
  assert.ok(fast.view(match,1).canPass);
  assert.throws(()=>play(match,1,[2]),/下一点/);
  play(match,1,[1]);
  play(match,2,[2]);
  assert.equal(match.deck.length,3);
  assert.equal(match.turn,0);
  const pair=fixture([[0,13,8],[1,14,2,15],[5,6]]);
  play(pair,0,[0,13]);
  assert.throws(()=>play(pair,1,[2,15]),/下一点/);
  play(pair,1,[1,14]);
});

test('三张、四张、五张依次变大，双王最大，王也可以补普通牌型',()=>{
  const match=fixture([[11,24,37,8],[1,14,27,40,3],[2,15,28,41,52,4]],[53]);
  play(match,0,[11,24,37]);
  assert.equal(match.last.pattern,'bomb');
  play(match,1,[1,14,27,40]);
  assert.throws(()=>play(match,2,[2,15,28]),/炸弹/);
  assert.throws(()=>play(match,2,[2,15,28,41,52],{52:1}),/炸弹/);
  play(match,2,[2,15,28,41,52]);
  assert.equal(match.lead.pattern.ranks.length,5);
  assert.deepEqual(match.lead.wildRanks,{52:2});
  const options=drawFastChoices([0,13,26,39,52,53],match.lead.pattern);
  assert.ok(options.some(play=>play.pattern.kind==='rocket'));
  assert.ok(options.some(play=>play.pattern.kind==='bomb'&&play.cards.length===6));
  const kings=fixture([[0,13,26,39,1],[52,53,11],[2,15,28,41,3]]);
  play(kings,0,[0,13,26,39]);
  play(kings,1,[52,53]);
  assert.equal(kings.last.pattern,'rocket');
  assert.throws(()=>play(kings,2,[2,15,28,41]),/炸弹/);
  assert.deepEqual(kings.bombed,[true,true,true]);
  const straight=fixture([[0,1,3,52,53],[15],[16]],[6]);
  play(straight,0,[0,1,3,52,53]);
  assert.equal(straight.last.pattern,'straight');
  assert.deepEqual(straight.outcome.winners,[0]);
});

test('跑得快超时领出时，双王必须一起出',()=>{
  const match=fixture([[52,53],[0],[1]]);
  const action=computerMove('fast',fast.view(match,0),0,false);
  assert.deepEqual(action,{kind:'cards',cards:[52,53]});
  fast.play(match,0,action);
  assert.equal(match.last.pattern,'rocket');
  assert.deepEqual(match.outcome.winners,[0]);
});

test('继续旧存档时保持原有的跳点与单张 2 规则',()=>{
  const match={...fixture([[0,9],[2,12],[7,10]]),rules:'draw-five'};
  play(match,0,[0]);play(match,1,[2]);
  assert.equal(fast.view(match,2).fastSequence,false);
  play(match,2,[7]);
  assert.equal(match.lead.pattern.rank,7);
});

test('先出完获胜，没出过牌和被炸叠加赔付',()=>{
  const match=fixture([[0,13,26,39],[3,4],[5,6,7]]);
  play(match,0,[0,13,26,39]);
  assert.deepEqual(match.outcome.winners,[0]);
  assert.deepEqual(match.outcome.points,[20,-8,-12]);
});

test('四人可以憋牌并重新跟牌，连续三家过牌才全桌各摸一张，最后出牌者领出',()=>{
  const match=fixture([[3,5,9],[4,10],[7,11],[8,12]],[13,14,15,16,17]);
  const pass=seat=>fast.play(match,seat,{kind:'pass'});
  assert.throws(()=>pass(0),/领出/);
  play(match,0,[3]); // A 出 6，B 出 7，C 和 D 有牌也可以过。
  play(match,1,[4]);
  assert.ok(fast.view(match,2).canPass);
  assert.equal(fast.view(match,2).hint.length,0);
  pass(2);pass(3);
  assert.equal(match.deck.length,5);
  play(match,0,[5]); // A 再出 8，重新计算连续过牌数。
  pass(1);pass(2);pass(3);
  assert.deepEqual(match.hands.map(hand=>hand.length),[2,2,3,3]);
  assert.deepEqual(match.deck,[17]);
  assert.equal(match.turn,0);
  assert.equal(match.lead,null);
  assert.equal(fast.view(match,0).canPass,false);
  play(match,0,[9]);play(match,1,[10]);pass(2);pass(3);pass(0);
  assert.equal(match.turn,1);
  assert.ok(match.hands[1].includes(17));
  assert.equal(match.deck.length,0);
  play(match,1,[17]);pass(2);pass(3);pass(0);
  assert.equal(match.turn,1);
  assert.deepEqual(match.hands[1],[14]);
});
