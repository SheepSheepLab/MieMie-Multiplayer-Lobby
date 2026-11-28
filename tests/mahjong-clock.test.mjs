import {seedArchivedMahjongTable} from './archived-mahjong-table.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Room} from '../src/room.mjs';
import {gameTableView,games,refreshGameTable} from '../src/games/table.mjs';
import {startSichuan} from '../src/games/sichuan.mjs';
import {startRiichi} from '../src/games/riichi.mjs';
import {tileWall} from '../src/games/mahjong-shapes.mjs';

function table(game) {
  const room=Room.create({name:'房主'},'host','麻将计时测试');
  for(let seat=1;seat<4;seat++)room.join({name:'玩家 '+seat},'guest-'+seat);
  const players=()=>room.state.players.filter(Boolean);
  seedArchivedMahjongTable(room,game);
  const read=(seat=0)=>gameTableView(room,players(),players()[seat].id);
  const refresh=now=>refreshGameTable(room,players(),now);
  return {room,read,refresh};
}

test('川麻换三张和定缺各有房主计时，掉线暂停并保留已提交的选择',()=>{
  const {room,read,refresh}=table('sichuan');
  room.state.gameTable.match=startSichuan({wall:tileWall(27),exchange:true});
  const exchange={kind:'exchange',tiles:read().match.hand.slice(0,3)};
  games.sichuan.play(room.state.gameTable.match,0,exchange,100000);
  assert.equal(refresh(100000),115000);
  room.disconnect(room.state.players[1].id);
  refresh(105000);
  assert.equal(read().turnDeadline,null);
  room.join({name:'玩家 1'},'guest-1');
  assert.equal(refresh(110000),120000);
  assert.deepEqual(read().match.submitted,[true,false,false,false]);
  refresh(120000);
  assert.equal(read().match.stage,'lack');
  assert.equal(refresh(120000),135000);
  refresh(135000);
  assert.equal(read().match.stage,'discard');
  assert.ok(read().match.lack.every(Number.isInteger));
  assert.equal(refresh(135000),165000);
  assert.deepEqual(read().match.rivers,[[],[],[],[]]);
});

for(const game of ['sichuan','riichi'])test(game+' 摸切限时 30 秒、掉线暂停且不同步摸到的暗牌',()=>{
  const {room,read,refresh}=table(game);
  const state=game==='sichuan'?startSichuan({wall:tileWall(27)}):startRiichi({dealer:0,deck:tileWall(34)});
  if(game==='sichuan')for(let seat=0;seat<4;seat++)games.sichuan.play(state,seat,{kind:'lack',suit:1},100000);
  room.state.gameTable.match=state;
  const tile=state.drawn;
  assert.equal(refresh(100000),130000);
  assert.equal(read().turnDeadline,130000);
  assert.equal(read(1).match.drawn,null);
  room.disconnect(room.state.players[1].id);
  refresh(110000);
  assert.equal(read().turnDeadline,null);
  room.join({name:'玩家 1'},'guest-1');
  assert.equal(refresh(120000),140000);
  assert.equal(refresh(139999),140000);
  assert.equal(read().match.last,null);
  refresh(140000);
  assert.deepEqual(read().match.last,{kind:'discard',seat:0,tile});
  assert.equal(read().match.rivers[0].at(-1),tile);
  refresh(140000);
  assert.equal(read().match.rivers[0].length,1);
});

for(const game of ['sichuan','riichi'])test(game+' 超时后遵守定缺或副露的出牌限制',()=>{
  const {room,read,refresh}=table(game);
  const state=game==='sichuan'?startSichuan({wall:tileWall(27)}):startRiichi({dealer:0,deck:tileWall(34)});
  if(game==='sichuan')for(let seat=0;seat<4;seat++)games.sichuan.play(state,seat,{kind:'lack',suit:0},100000);
  else {
    state.hands[0].pop();
    state.drawn=null;
    state.banned=[0];
  }
  room.state.gameTable.match=state;
  const legal=read().match.options.find(option=>option.kind==='discard').tiles;
  assert.ok(legal.length&&!legal.includes(state.drawn));
  refresh(100000);
  refresh(130000);
  assert.ok(legal.includes(read().match.rivers[0].at(-1)));
});
