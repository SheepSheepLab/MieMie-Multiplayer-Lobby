import assert from 'node:assert/strict';
import test from 'node:test';
import {sevens} from '../src/games/sevens.mjs';
import {fast} from '../src/games/fast.mjs';
import {holdem} from '../src/games/holdem.mjs';
import {blackjack} from '../src/games/blackjack.mjs';

for (const game of [sevens, fast, holdem, blackjack]) {
  test(`${game.title}从三人起开局`, () => {
    assert.equal(game.minPlayers, 3);
    assert.throws(() => game.start(2, 1), /3 至 4 人/);
    assert.throws(() => game.start(5, 1), /3 至 4 人/);
    for (const count of [3,4]) {
      const match = game.start(count, 1);
      assert.equal((match.hands ?? match.holes).length, count);
    }
  });
}
