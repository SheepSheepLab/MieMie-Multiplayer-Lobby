import assert from 'node:assert/strict';
import test from 'node:test';
import {drawFastChoices, fast, startDrawFast} from '../src/games/fast.mjs';

const rank = (rank, count) => Array.from({length:count}, (_,suit) => rank+13*suit);
const lead = (kind, point, count) => ({kind,rank:point,ranks:Array(count).fill(point)});
const canPlay = (cards, pattern) => drawFastChoices(cards,pattern,true).length > 0;

for (const [kind,count] of [['single',1],['pair',2]]) {
  test(`跑得快 ${kind} 的 2 可跳接任意较小点数，提示和出牌判定一致`, () => {
    const match=startDrawFast(3);
    const lower=rank(2,count);
    const twos=rank(12,count);
    match.hands=[twos,[4],[6]];
    match.lead={seat:1,cards:lower,pattern:lead(kind,2,count)};
    assert.deepEqual(fast.view(match,0).hint,twos);
    assert.equal(canPlay(rank(11,count),match.lead.pattern),false);
    assert.equal(canPlay(rank(3,count),match.lead.pattern),true);
    assert.equal(canPlay(twos,lead(kind,12,count)),false);
    fast.play(match,0,{kind:'cards',cards:twos});
    assert.equal(match.lead.pattern.rank,12);
    assert.deepEqual(match.outcome.winners,[0]);
  });
}

test('炸弹先比张数，同张数以 2 最大，单张 2 和对 2 只压对应牌型', () => {
  const twos=rank(12,3);
  const threeAces=lead('bomb',11,3);
  assert.equal(canPlay(twos,threeAces),true);
  assert.equal(canPlay(rank(11,3),lead('bomb',12,3)),false);
  assert.equal(canPlay(rank(0,4),lead('bomb',12,3)),true);
  assert.equal(canPlay(twos,lead('bomb',0,4)),false);
  assert.equal(canPlay(rank(12,1),lead('pair',2,2)),false);
  assert.equal(canPlay(rank(12,2),lead('single',2,1)),false);
  assert.equal(canPlay(rank(12,1),threeAces),false);
  assert.equal(canPlay([52,53],lead('bomb',12,4)),true);
  assert.equal(canPlay(rank(12,4),lead('rocket',14,2)),false);
});
