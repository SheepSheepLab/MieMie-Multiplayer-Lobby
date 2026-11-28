import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Room} from '../src/room.mjs';
import {changeGameTable, disconnectGraceMs, gameTableView, refreshGameTable} from '../src/games/table.mjs';
import {initialBoard, inCheck, legalTargets, playXiangqi, startXiangqi, xiangqi} from '../src/games/xiangqi.mjs';

const sq = (x,y) => y*9+x;
const compose = (...pieces) => {
  const board = Array(90).fill(null);
  board[sq(4,0)] = 'bk4';
  board[sq(4,9)] = 'rk4';
  board[sq(4,5)] = 'rp4';
  for (const [piece,x,y] of pieces) board[sq(x,y)] = piece;
  return board;
};

test('川麻和日麻从正常目录开桌时各设四个桌位', () => {
  for (const game of ['sichuan','riichi']) {
    const room=Room.create({name:'房主'},'host','游戏室');
    const players=room.state.players.filter(Boolean);
    changeGameTable(room,players,players[0].id,{action:'open',game,tableId:null,revision:0});
    assert.equal(room.state.gameTable.game,game);
    assert.equal(room.state.gameTable.seats.length,4);
    assert.equal(room.state.gameTable.seats.filter(Boolean).length,1);
  }
});

test('象棋棋子遵守蹩马腿、塞象眼、炮架、过河和将帅照面', () => {
  const board = initialBoard();
  assert.equal(board.filter(Boolean).length,32);
  assert.deepEqual(legalTargets(board,'r',sq(1,9)),[sq(0,7),sq(2,7)]);
  board[sq(1,8)] = 'rp1';
  assert.deepEqual(legalTargets(board,'r',sq(1,9)),[]);
  const elephants = compose(['bp4',4,3],['rb2',4,5],['rp3',3,6]);
  assert.deepEqual(legalTargets(elephants,'r',sq(4,5)),[sq(6,7)]);
  const cannon = compose(['rc1',0,6],['bp0',0,3],['br0',0,0]);
  assert.ok(legalTargets(cannon,'r',sq(0,6)).includes(sq(0,0)));
  assert.ok(!legalTargets(cannon,'r',sq(0,6)).includes(sq(0,3)));
  assert.ok(!legalTargets(cannon,'r',sq(0,6)).includes(sq(0,2)));
  const pawn = compose(['rp0',0,4]);
  assert.deepEqual(legalTargets(pawn,'r',sq(0,4)),[sq(0,3),sq(1,4)]);
  const facing = compose(['rr0',4,5]);
  assert.ok(!legalTargets(facing,'r',sq(4,5)).includes(sq(3,5)));
  facing[sq(4,5)] = null;
  assert.ok(inCheck(facing,'r') && inCheck(facing,'b'));
});

test('象棋区分将死与困毙，不允许行棋后自身受将', () => {
  const checkmate = startXiangqi(compose(['rr0',3,1],['rr8',5,1],['rn1',2,2]));
  assert.deepEqual(playXiangqi(checkmate,'r',sq(3,1),sq(4,1)).outcome,{winner:'r',reason:'mate'});
  const stalemate = startXiangqi(compose(['rr0',3,2],['rr8',5,3],['rn1',2,0]));
  assert.deepEqual(playXiangqi(stalemate,'r',sq(5,3),sq(5,2)).outcome,{winner:'r',reason:'stalemate'});
  assert.throws(()=>playXiangqi(checkmate,'b',sq(4,0),sq(3,0)),/轮到/);
  const pinned = startXiangqi(compose(['br0',4,2],['rr0',4,5]));
  assert.throws(()=>playXiangqi(pinned,'r',sq(4,5),sq(5,5)),/不能走/);
});

test('象棋保存红黑双方吃子，旧存档从棋盘补齐', () => {
  const opened=startXiangqi(compose(['rr0',0,5],['bp0',0,3],['br8',8,2],['rp8',8,6]));
  const red=playXiangqi(opened,'r',sq(0,5),sq(0,3));
  assert.deepEqual(xiangqi.view(red).captures,['bp']);
  const black=playXiangqi(red,'b',sq(8,2),sq(8,6));
  assert.deepEqual(xiangqi.view(black).captures,['bp','rp']);
  assert.deepEqual(opened.captures,[]);
  const old=startXiangqi();
  old.board[sq(0,9)]=null;
  delete old.captures;
  assert.deepEqual(xiangqi.view(old).captures,['rr']);
});

test('重复循环区分和棋、单方长将和单方长捉，达到自然限着判和', () => {
  function cycle(match, moves) {
    for(let repeat=0;repeat<3;repeat++) {
      for(const [fx,fy,tx,ty] of moves) match = playXiangqi(match,match.turn,sq(fx,fy),sq(tx,ty));
    }
    return match.outcome;
  }
  assert.deepEqual(cycle(startXiangqi(),[[1,9,2,7],[1,0,2,2],[2,7,1,9],[2,2,1,0]]),
    {winner:null,reason:'repetition'});
  assert.deepEqual(cycle(startXiangqi(compose(['rr8',4,1]),'b'),[[4,0,3,0],[4,1,3,1],[3,0,4,0],[3,1,4,1]]),
    {winner:'b',reason:'perpetual-check'});
  assert.deepEqual(cycle(startXiangqi(compose(['rr0',0,2],['bn1',3,2]),'b'),[[3,2,2,4],[0,2,0,4],[2,4,3,2],[0,4,0,2]]),
    {winner:'b',reason:'perpetual-chase'});
  const longMatch = {...startXiangqi(),quietPlies:59};
  assert.deepEqual(playXiangqi(longMatch,'r',sq(1,9),sq(2,7)).outcome,{winner:null,reason:'no-capture'});
});

function tableFixture(game='xiangqi',full=true) {
  const room = Room.create({name:'房主'},'host','棋桌测试');
  const host = room.state.players[0].id;
  const first = room.join({name:'甲'},'first');
  const second = full?room.join({name:'乙'},'second'):null;
  const third = full?room.join({name:'丙'},'third'):null;
  const players = () => room.state.players.filter(Boolean);
  const change = (actor, action, fields={}, now) => changeGameTable(room,players(),actor,{
    action, tableId:room.state.gameTable?.id??null, revision:room.state.gameTable?.revision??0, ...fields,
  },now);
  const view = actor => gameTableView(room,players(),actor);
  change(host,'open',{game});
  return {room,host,first,second,third,players,change,view};
}

test('擂台要求双方准备，拒绝旁观者和回放，败方与最早排队观众换位', () => {
  const {host,first,second,third,change,view} = tableFixture();
  assert.throws(()=>change(host,'start'),/准备/);
  assert.deepEqual(view(host).seats.map(player=>player.id),[host,first]);
  assert.deepEqual(view(host).spectators.map(player=>player.id),[second,third]);
  assert.equal(view(host).arena,false);
  assert.throws(()=>change(second,'arena',{enabled:true}),/房主/);
  change(host,'arena',{enabled:true});
  change(host,'ready',{ready:true});
  assert.throws(()=>change(host,'start'),/准备/);
  change(first,'ready',{ready:true});
  change(host,'start');
  const revision = view(host).revision;
  assert.throws(()=>change(second,'play',{from:sq(0,6),to:sq(0,5)}),/不能出手/);
  change(host,'play',{from:sq(0,6),to:sq(0,5)});
  assert.throws(()=>change(host,'play',{revision,from:sq(0,6),to:sq(0,5)}),/已更新/);
  change(first,'resign');
  assert.equal(view(second).mySeat,1);
  assert.deepEqual(view(host).spectators.map(player=>player.id),[third,first]);
  assert.deepEqual(view(host).result.rotation,[{out:first,in:second}]);
  assert.ok(view(host).seats.every(place=>!place.ready));
  assert.ok(!JSON.stringify(view(first)).includes('offlineSince'));
  assert.ok(!('history' in view(first).match));
});

test('棋手掉线暂停，原凭据接续，角色接管者不能继承进行中的桌位', () => {
  const {room,host,first,players,change,view} = tableFixture();
  change(host,'ready',{ready:true});
  change(first,'ready',{ready:true});
  change(host,'start',{},0);
  room.disconnect(first);
  assert.equal(refreshGameTable(room,players(),1000),1000+disconnectGraceMs);
  assert.throws(()=>change(host,'play',{from:sq(0,6),to:sq(0,5)}),/不能出手/);
  room.join({name:'甲'},'first');
  assert.equal(refreshGameTable(room,players(),1500),210500);
  change(host,'play',{from:sq(0,6),to:sq(0,5)},1550);
  assert.equal(view(first).match.ply,1);
  room.player(first).actionOwner = 'new-credential';
  assert.equal(refreshGameTable(room,players(),1600),null);
  assert.equal(view(first).mySeat,-1);
  assert.deepEqual(view(host).result.winners,[0]);
});

test('掉线超时判负，恢复房主存档时给原棋手新的重连时间', () => {
  const {room,host,first,players,change,view} = tableFixture();
  change(host,'ready',{ready:true});
  change(first,'ready',{ready:true});
  change(host,'start');
  room.disconnect(first);
  refreshGameTable(room,players(),1000);
  assert.equal(refreshGameTable(room,players(),200000,true),200000+disconnectGraceMs);
  assert.equal(view(host).phase,'playing');
  refreshGameTable(room,players(),200000+disconnectGraceMs);
  assert.equal(view(host).result.reason,'disconnect');
});

test('弹性人数桌自动安排下一局座位，局中加入和重连不会改变本局席位',()=>{
  const {room,host,first,players,change,view}=tableFixture('sevens',false);
  assert.equal(view(host).seats.length,3);
  assert.throws(()=>change(host,'arena',{enabled:true}),/在线观众/);
  change(host,'ready',{ready:true});
  change(first,'ready',{ready:true});
  assert.throws(()=>change(host,'start'),/入座并准备/);
  const second=room.join({name:'乙'},'second');
  refreshGameTable(room,players(),900);
  change(second,'ready',{ready:true});
  change(host,'start');
  const fourth=room.join({name:'丙'},'fourth');
  refreshGameTable(room,players(),1000);
  assert.equal(view(host).seats.length,3);
  assert.equal(view(fourth).waiting,true);
  assert.deepEqual(view(host).spectators,[]);
  assert.throws(()=>change(host,'arena',{enabled:true}),/在线观众/);
  change(host,'resign');
  assert.equal(view(host).seats.length,4);
  assert.equal(view(fourth).mySeat,3);
  room.leave(first);
  refreshGameTable(room,players(),1100);
  assert.deepEqual(view(host).seats.map(place=>place.id),[host,fourth,second]);
  assert.equal(view(second).mySeat,2);
});

test('固定人数桌出现在线观众才可开启擂台，观众可在空出座位时自动补位',()=>{
  const {room,host,first,players,change,view}=tableFixture('landlord',false);
  assert.equal(view(host).seats.length,3);
  assert.equal(view(host).seats[2],null);
  const second=room.join({name:'乙'},'second');
  const third=room.join({name:'丙'},'third');
  refreshGameTable(room,players(),1000);
  assert.equal(view(second).mySeat,2);
  assert.equal(view(third).mySeat,-1);
  change(host,'arena',{enabled:true});
  room.disconnect(third);
  refreshGameTable(room,players(),1100);
  assert.deepEqual(view(host).spectators,[]);
  assert.throws(()=>change(host,'arena',{enabled:false}),/在线观众/);
  room.join({name:'丙'},'third');
  refreshGameTable(room,players(),1200);
  assert.equal(view(host).arena,true);
  room.leave(first);
  refreshGameTable(room,players(),1300);
  assert.equal(view(third).mySeat,1);
  assert.deepEqual(view(host).spectators,[]);
});

test('多席可同时准备，过期准备消息不能跨到下一局',()=>{
  const {host,first,second,third,change,view}=tableFixture('sevens');
  const {revision,round}=view(host);
  for(const player of [host,first,second,third])change(player,'ready',{ready:true,revision,round});
  assert.equal(view(host).seats.every(seat=>seat.ready),true);
  change(host,'start');
  assert.throws(()=>change(first,'ready',{ready:false,revision,round}),/已更新/);
});

test('再来一局是每席的准备票，最后一个来宾可触发下一局，旧票不会开第三局',()=>{
  const {room,host,first,change,view,players}=tableFixture('xiangqi',false);
  change(host,'ready',{ready:true});change(first,'ready',{ready:true});change(host,'start');
  change(first,'resign');
  const {id,revision,round}=view(host);
  const replay=actor=>changeGameTable(room,players(),actor,{action:'replay',tableId:id,revision,round});
  replay(host);assert.equal(view(host).phase,'finished');assert.equal(view(host).seats[0].ready,true);
  replay(first);assert.equal(view(host).round,2);assert.equal(view(host).phase,'playing');
  assert.throws(()=>replay(first));
  change(first,'resign');change(first,'leave-seat');
  refreshGameTable(room,players(),Date.now());
  assert.equal(view(first).mySeat,-1);
  assert.ok(players().find(p=>p.id===first)?.online);
});

for(const game of ['xiangqi','jieqi'])test(game+' 每步 30 秒后累计扣双方各自的 180 秒，用尽判负',()=>{
  const {room,host,first,players,change,view}=tableFixture(game,false);
  change(host,'ready',{ready:true});
  change(first,'ready',{ready:true});
  change(host,'start',{},100000);
  assert.deepEqual(view(host).chessClock,{freeUntil:130000,bank:[180000,180000],freeLeft:null});
  change(host,'play',{from:sq(0,6),to:sq(0,5)},140000);
  assert.deepEqual(view(first).chessClock,{freeUntil:170000,bank:[170000,180000],freeLeft:null});
  change(first,'play',{from:sq(0,3),to:sq(0,4)},159000);
  change(host,'play',{from:sq(2,6),to:sq(2,5)},210000);
  change(first,'play',{from:sq(2,3),to:sq(2,4)},220000);
  assert.deepEqual(view(first).chessClock.bank,[149000,180000]);
  assert.equal(refreshGameTable(room,players(),398999),399000);
  assert.equal(refreshGameTable(room,players(),399000),null);
  assert.equal(view(host).result.reason,'timeout');
  assert.deepEqual(view(host).result.winners,[1]);
  assert.equal(view(host).chessClock,undefined);
});
