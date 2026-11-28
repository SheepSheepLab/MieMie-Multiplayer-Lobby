import assert from 'node:assert/strict';
import test from 'node:test';
import {fast, drawFastChoices, resolveDrawFastPlay, startDrawFast} from '../src/games/fast.mjs';

test('单张王既不能领出也不能跟单，合法的代牌组合和双王炸仍可出',()=>{
  for (const joker of [52,53]) {
    const match=startDrawFast(3);
    match.hands=[[0,joker],[1],[4]];
    const lead={kind:'single',rank:0,ranks:[0]};
    assert.deepEqual(drawFastChoices([joker],undefined,true),[]);
    assert.deepEqual(drawFastChoices([joker],lead),[]);
    assert.throws(()=>fast.play(match,0,{kind:'cards',cards:[joker]}),/不能单独出牌/);
    assert.equal(drawFastChoices([0,joker],undefined,true)[0].pattern.kind,'pair');
  }
  assert.equal(drawFastChoices([52,53],undefined,true)[0].pattern.kind,'rocket');
});

test('自动代牌用同一组手牌补出能接的顺子，领出时用最低合法顺子',()=>{
  const cards=[1,2,3,52,53];
  const match=startDrawFast(3);
  match.hands=[cards,[9],[10]];
  match.lead={seat:1,cards:[13,14,15,16,17],pattern:{kind:'straight',rank:4,ranks:[0,1,2,3,4]}};
  const expected={52:4,53:5};

  assert.deepEqual(resolveDrawFastPlay(cards,undefined).wildRanks,{52:0,53:4});
  assert.deepEqual(fast.view(match,0).hintWildRanks,expected);
  fast.play(match,0,{kind:'cards',cards});
  assert.deepEqual(match.lead.pattern.ranks,[1,2,3,4,5]);
  assert.deepEqual(match.lead.wildRanks,expected);
  assert.deepEqual(match.last.wildRanks,expected);
});

test('赖子自动补对 2 和炸弹，大小王单独合出自动判王炸',()=>{
  const pair=resolveDrawFastPlay([12,52],{kind:'pair',rank:2,ranks:[2,2]});
  assert.equal(pair.pattern.kind,'pair');
  assert.deepEqual(pair.wildRanks,{52:12});

  const bomb=resolveDrawFastPlay([3,52,53],{kind:'single',rank:12,ranks:[12]});
  assert.equal(bomb.pattern.kind,'bomb');
  assert.deepEqual(bomb.wildRanks,{52:3,53:3});

  const rocket=resolveDrawFastPlay([52,53],bomb.pattern);
  assert.equal(rocket.pattern.kind,'rocket');
  assert.deepEqual(rocket.wildRanks,{});
});

test('末轮领出者只剩一张王时，顺延到下一位还能领出的玩家',()=>{
  const match=startDrawFast(3);
  match.hands=[[52],[53],[1]];
  match.deck=[];
  match.turn=1;
  match.lead={seat:0,cards:[0],pattern:{kind:'single',rank:0,ranks:[0]}};
  assert.deepEqual(fast.view(match,1).hint,[]);
  fast.play(match,1,{kind:'pass'});
  fast.play(match,2,{kind:'pass'});
  assert.equal(match.turn,2);
  fast.play(match,2,{kind:'cards',cards:[1]});
  assert.deepEqual(match.outcome.winners,[2]);
});

test('恢复旧的两人桌时，各只剩一张王可用平局结束',()=>{
  const match=startDrawFast(3);
  match.hands=[[52],[53]];
  match.deck=[];
  match.turn=1;
  match.lead={seat:0,cards:[0],pattern:{kind:'single',rank:0,ranks:[0]}};
  fast.play(match,1,{kind:'pass'});
  assert.equal(match.turn,-1);
  assert.deepEqual(match.outcome,{winners:[],losers:[],points:[0,0],reason:'fast-blocked'});
});
