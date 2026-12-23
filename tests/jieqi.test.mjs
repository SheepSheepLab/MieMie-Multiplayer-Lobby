import assert from 'node:assert/strict';
import {test} from 'node:test';
import {jieqi,jieqiTargets,playJieqi,startJieqi} from '../src/games/jieqi.mjs';
import {Room} from '../src/room.mjs';
import {changeGameTable,gameTableView,refreshGameTable} from '../src/games/table.mjs';

const sq=(x,y)=>y*9+x;
const plain=()=>({...startJieqi(x=>x),board:Array(90).fill(null),covered:{},secrets:{},
  threats:{r:{},b:{}}});
function compose(pieces) {
  const match=plain();
  match.board[4]='bk4';match.board[85]='rk85';match.board[49]='rp49';
  for(const [position,piece] of pieces)match.board[position]=piece;
  return match;
}

test('揭棋只公开位置兵种与归属，暗子首走翻开，暗子被吃后才公开身份',()=>{
  const m=startJieqi(items=>items.slice().reverse());
  assert.equal(Object.keys(m.secrets).length,30);
  assert.equal(jieqi.view(m).secrets,undefined);
  assert.equal(Object.keys(jieqi.view(m).covered).length,30);
  const targets=jieqiTargets(jieqi.view(m),'r',54);
  assert.deepEqual(targets,[45]);
  const actual=m.secrets[m.board[54]];
  const moved=playJieqi(m,'r',54,45);
  assert.equal(moved.board[45],actual);
  assert.equal(moved.covered[actual],undefined);
  assert.equal(Object.keys(m.secrets).length,30);
  const capture=compose([[27,'bp27'],[54,'rr54']]);
  capture.covered.bp27=true;capture.secrets.bp27='ba27';
  assert.ok(!JSON.stringify(jieqi.view(capture)).includes('ba27'));
  const after=playJieqi(capture,'r',54,27);
  assert.equal(after.last.captured,'ba27');
  assert.deepEqual(jieqi.view(after).captures,['ba']);
  assert.equal(jieqi.view(after).secrets,undefined);
});

test('揭棋的明士明象可过河，将帅保留九宫，象眼继续有效',()=>{
  const m=compose([[48,'ra48'],[46,'rb46']]);
  assert.ok(jieqiTargets(m,'r',48).includes(40));
  assert.ok(jieqiTargets(m,'r',46).includes(30));
  m.board[38]='rp36';assert.ok(!jieqiTargets(m,'r',46).includes(30));
  assert.ok(jieqiTargets(m,'r',85).every(to=>Math.floor(to/9)>=7&&to%9>=3&&to%9<=5));
});

test('揭棋第七次同子长将长捉禁着，40整回合无吃子判和',()=>{
  const m=compose([[18,'rr18'],[29,'bn29']]);
  m.threats.r.b29={attacker:'r18',count:6};
  assert.ok(!jieqiTargets(m,'r',18).includes(27));
  m.threats.r.b29.count=5;
  assert.ok(jieqiTargets(m,'r',18).includes(27));
  const check=compose([[9,'rr9']]);
  check.threats.r.b4={attacker:'r9',count:6};
  assert.ok(!jieqiTargets(check,'r',9).includes(0));
  check.threats.r.b4.count=5;
  assert.ok(jieqiTargets(check,'r',9).includes(0));
  const q=compose([[73,'rn73']]);q.quietPlies=79;
  assert.equal(playJieqi(q,'r',73,54).outcome.reason,'jieqi-no-capture');
});

test('揭棋服务端认输与提和限制、私有身份和超时暂停',()=>{
  const room=Room.create({name:'房主'},'test','揭棋验收');
  const a=room.state.players[0].id,b=room.join({name:'来宾'},'guest');
  const players=()=>room.state.players.filter(Boolean);
  const send=(id,action,fields={})=>changeGameTable(room,players(),id,{
    tableId:room.state.gameTable?.id??null,revision:room.state.gameTable?.revision??0,action,...fields,
  });
  send(a,'open',{game:'jieqi'});send(a,'ready',{ready:true});send(b,'ready',{ready:true});send(a,'start');
  assert.throws(()=>send(a,'resign'),/七回合/);
  assert.throws(()=>send(a,'draw'),/七回合/);
  assert.equal(gameTableView(room,players(),b).match.secrets,undefined);
  const m=room.state.gameTable.match;
  m.ply=14;
  assert.throws(()=>send(b,'resign'),/轮到自己/);
  send(a,'draw');
  const now=room.state.gameTable.chessClock.freeUntil-30000;
  room.state.players[1].online=false;
  refreshGameTable(room,players(),now+1000);
  assert.equal(room.state.gameTable.chessClock.freeUntil,null);
  assert.equal(room.state.gameTable.chessClock.freeLeft,29000);
  room.state.players[1].online=true;
  assert.equal(refreshGameTable(room,players(),now+2000),now+211000);
  assert.equal(room.state.gameTable.chessClock.freeUntil,now+31000);
  refreshGameTable(room,players(),now+211000);
  assert.equal(room.state.gameTable.result.reason,'timeout');
});

test('揭棋连续实走同一目标，前六次可走，第七次拦截，换着后重新计数',()=>{
  for(const [target,pieces,moves] of [
    ['b4',[[9,'rr9']],[[9,0],[4,13],[0,9],[13,4]]],
    ['b29',[[9,'rr9'],[29,'bn29']],[[9,27],[29,12],[27,9],[12,29]]],
  ]){
    let m=compose(pieces);
    for(let i=0;i<12;i++){
      const [from,to]=moves[i%4];
      assert.ok(jieqiTargets(jieqi.view(m),m.turn,from).includes(to));
      m=playJieqi(m,m.turn,from,to);
      assert.equal(m.threats.r[target].count,1+Math.floor(i/2));
    }
    const [from,to]=moves[0],before=structuredClone(m);
    assert.ok(!jieqiTargets(jieqi.view(m),'r',from).includes(to));
    assert.throws(()=>playJieqi(m,'r',from,to),/长将长捉/);
    assert.deepEqual(m,before);
    m=playJieqi(m,'r',85,76);
    assert.equal(m.threats.r[target],undefined);
    m=playJieqi(m,'b',4,3);
    m=playJieqi(m,'r',from,to);
    assert.equal(m.threats.r[target].count,1);
  }
});
