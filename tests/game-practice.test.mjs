import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Room} from '../src/room.mjs';
import {availableGameIds,games,changeGameTable,gameTableView,refreshGameTable} from '../src/games/table.mjs';
import {computerMove} from '../src/games/table-assist.mjs';

for(const game of availableGameIds)test(game+' 单人练习桌补位、自动行棋和席位隔离',()=>practice(game));

function practice(game){
  const room=Room.create({name:'练习者'},'host','练习室');
  const people=()=>room.state.players.filter(Boolean);
  const host=people()[0].id;
  const view=()=>gameTableView(room,people(),host);
  const send=(action,fields={})=>changeGameTable(room,people(),host,{action,...fields,tableId:view()?.id??null,round:view()?.round,revision:view()?.revision??0});
  send('open',{game,aiFill:true,exchange:true});
  assert.equal(view().seats.length,games[game].maxPlayers);
  assert.ok(view().seats.slice(1).every(seat=>seat.ready&&seat.online));
  send('ready',{ready:true});send('start');
  // Dealer draws are automatic. Opening blackjack ends that seat's hand
  // immediately, even if the human then needs three or more actions.
  const pending=new Set();
  if(game==='blackjack'&&view().phase==='playing'){
    room.state.gameTable.match.hands.forEach((hands,seat)=>{
      if(seat!==0&&hands.some(hand=>!hand.done))pending.add(seat);
    });
  }
  let now=Date.now(), steps=0, aiActed=false;
  while(view().phase==='playing'&&steps++<2200){
    const before=view().match.ply;
    const deadline=refreshGameTable(room,people(),now);
    const match=room.state.gameTable.match;
    if(match.ply!==before){
      if(game==='blackjack'){
        assert.ok(match.last.seat>0,'电脑不得代替房主操作');
        pending.delete(match.last.seat);
      }
      aiActed=true;
      continue;
    }
    if(view().phase!=='playing')break;
    const move=computerMove(game,view().match,0,true);
    if(move){send('play',move);continue;}
    assert.ok(deadline!==null,game+' 待操作的 AI 需要唤醒');
    now=deadline;
  }
  assert.equal(view().phase,'finished');
  if(game==='blackjack'){
    assert.deepEqual([...pending],[],'所有需要操作的电脑席位都应实际行动');
    assert.ok(room.state.gameTable.match.hands.flat().every(hand=>hand.done)||room.state.gameTable.match.dealerCards.every(card=>card>=52));
  }else assert.ok(aiActed||room.state.gameTable.match.ply<3);
  assert.equal(people().length,1);
  const newcomer=room.join({name:'新队友'},'guest');refreshGameTable(room,people(),now);
  assert.ok(view().seats.some(seat=>seat.id===newcomer));
  assert.ok(!room.state.rpMoney?.transactions?.length);
  send('replay');
  assert.equal(view().seats.find(seat=>seat.id===host).ready,true);
  assert.equal(view().phase,'finished','真人新席未准备时留在结算');
  return {aiActed,match:room.state.gameTable.match};
}

for(const seed of [20,133])test('21 点练习桌末手及起手杰克 #'+seed,t=>{
  let word=seed;
  t.mock.method(crypto,'getRandomValues',values=>{
    for(let i=0;i<values.length;i++)values[i]=word=(Math.imul(word,1664525)+1013904223)>>>0;
    return values;
  });
  const {aiActed,match}=practice('blackjack');
  assert.equal(match.ply,3);
  if(seed===20){
    assert.equal(aiActed,true);
    assert.equal(match.last.seat,1);
  }else{
    assert.equal(aiActed,false);
    assert.equal(match.dealer,2);
    for(const seat of [1,3])assert.equal(match.breakdown[seat][0].kind,'jack');
  }
});
