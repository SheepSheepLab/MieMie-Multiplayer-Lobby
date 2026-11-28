import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Room} from '../src/room.mjs';
import {availableGameIds,games,changeGameTable,gameTableView,refreshGameTable} from '../src/games/table.mjs';
import {computerMove} from '../src/games/table-assist.mjs';

for(const game of availableGameIds)test(game+' 单人练习桌补位、自动行棋和席位隔离',()=>{
  const room=Room.create({name:'练习者'},'host','练习室');
  const people=()=>room.state.players.filter(Boolean);
  const host=people()[0].id;
  const view=()=>gameTableView(room,people(),host);
  const send=(action,fields={})=>changeGameTable(room,people(),host,{action,...fields,tableId:view()?.id??null,round:view()?.round,revision:view()?.revision??0});
  send('open',{game,aiFill:true,exchange:true});
  assert.equal(view().seats.length,games[game].maxPlayers);
  assert.ok(view().seats.slice(1).every(seat=>seat.ready&&seat.online));
  send('ready',{ready:true});send('start');
  let now=Date.now(), steps=0, aiActed=false;
  while(view().phase==='playing'&&steps++<2200){
    const before=view().match.ply;
    const deadline=refreshGameTable(room,people(),now);
    if(view().phase!=='playing')break;
    if(view().match.ply!==before){aiActed=true;continue;}
    const move=computerMove(game,view().match,0,true);
    if(move){send('play',move);continue;}
    assert.ok(deadline!==null,game+' 待操作的 AI 需要唤醒');
    now=deadline;
  }
  assert.equal(view().phase,'finished');
  assert.ok(aiActed||room.state.gameTable.match.ply<3);
  assert.equal(people().length,1);
  const newcomer=room.join({name:'新队友'},'guest');refreshGameTable(room,people(),now);
  assert.ok(view().seats.some(seat=>seat.id===newcomer));
  assert.ok(!room.state.rpMoney?.transactions?.length);
  send('replay');
  assert.equal(view().seats.find(seat=>seat.id===host).ready,true);
  assert.equal(view().phase,'finished','真人新席未准备时留在结算');
});
