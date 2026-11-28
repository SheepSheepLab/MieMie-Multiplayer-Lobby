import {seedArchivedMahjongTable} from './archived-mahjong-table.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {lockStake,captureMoneyBaseline,defineCurrency,formatMoney,readMoney,replyWithMoney,stakeDeltas,stakeSettings,writeMoney} from '../src/games/rp-money.mjs';
import {Room} from '../src/room.mjs';
import {isGameAvailable,changeGameTable,gameTableView,refreshGameTable} from '../src/games/table.mjs';
import {tileSuit} from '../src/games/mahjong-shapes.mjs';

const status=value=>`<status>生命: 20\n💰持有金钱: ${value}\n背包: 咩咩</status>`;
const reply=(...values)=>'合写剧情。'+values.map((value,index)=>`<user${index}>${status(value)}</user${index}>`).join('');

function fixture(initial=['2000','1600'],count=2) {
  const room=Room.create({name:'甲'},'h','记账');
  const ids=[room.state.players[0].id,...['乙','丙','丁'].slice(0,count-1).map(name=>room.join({name},name))];
  for(const id of ids.slice(1)) room.ready(id,true);
  room.start('fixture',[]);
  const roster=()=>room.state.players.filter(Boolean);
  const view=seat=>gameTableView(room,roster(),ids[seat]);
  const send=(seat,action,fields={},prior=view(seat))=>changeGameTable(room,roster(),ids[seat],{
    action,tableId:prior?.id??null,revision:prior?.revision??0,round:prior?.round,window:prior?.match?.window,...fields,
  });
  const begin=()=>{
    for(const id of ids) room.action(id,{id:'move-'+id+'-'+room.state.round,round:room.state.round,content:'试验'});
    return room.beginGeneration();
  };
  const balances=()=>ids.map(id=>room.state.rpMoney?.accounts[id]?.balance??null);
  const setTable=(settings={amount:500},ready=true)=>{
    send(0,'open',{game:'xiangqi',stake:settings});
    if(ready) for(const seat of [0,1]) send(seat,'ready',{ready:true,acceptStake:true});
  };
  if(initial) room.commit(begin(),reply(...initial));
  return {room,ids,roster,view,send,begin,balances,setTable,owned:seat=>room.view(ids[seat]).results.at(-1)};
}

test('咩咩状态栏只替换单一金钱字段，识别全角、铜银金白金、逗号及正负收支',()=>{
  const unit=defineCurrency('铜币','1 白金币 = 10 金币\n1 金币 = 10 银币\n1 银币 = 10 铁币\n1 铁币 = 10 铜币');
  assert.equal(formatMoney(10890,unit),'1白金币 8银币 9铁币');
  const initial=status('１白金币 ８银币 ９铁币 （－３银币，买了地图）');
  assert.deepEqual(readMoney(initial,unit),{balance:10890,named:true,delta:-300,reason:'买了地图'});
  assert.match(writeMoney(initial,{balance:10590,named:true,change:{delta:-300,reason:'牌桌结算'}},unit),
    /生命: 20\n💰持有金钱: 1白金币 5银币 9铁币 \(-3银币 牌桌结算\)\n背包: 咩咩/u);
  assert.equal(readMoney(status('1,210 (+20 赚到)'),unit).balance,1210);
  assert.equal(readMoney(status('1,21'),unit),null);
  assert.equal(readMoney(status('16纸钞'),unit),null);
  assert.equal(readMoney('<status>持有金钱: 10\n当前金钱: 12</status>',unit),null);
  assert.equal(defineCurrency('','1 金币=100 银币').base,'银币');
  assert.throws(()=>defineCurrency('','1 金币=100 银币\n1 银币=100 金币'),/最小币种/);
  assert.throws(()=>defineCurrency('铜币','1 金币=100 银币'),/同一最小币种/);
});

test('八种桌局按各自倍率、有上限和零和舍入，取消与和棋立即释放押注',()=>{
  for(const id of ['xiangqi','sevens','landlord','fast','holdem','blackjack','sichuan','riichi']) {
    const terms=stakeSettings(id,{stake:{amount:101}});
    const result=stakeDeltas(terms,{points:[-10_000,-123,241,9882],reason:'settled'},4);
    assert.ok(result[0]<0&&result[1]<0&&result[2]+result[3]>0);
    assert.ok(-result[0]<=terms.max&&-result[1]<=terms.max);
    assert.equal(result.reduce((sum,delta)=>sum+delta,0),0);
    assert.deepEqual(stakeDeltas(terms,{reason:'abandoned'},4),[0,0,0,0]);
  }
  const blackjack=stakeSettings('blackjack',{stake:{amount:500}});
  assert.deepEqual(stakeDeltas(blackjack,{reason:'blackjack',points:[-150,0,100,50]},4),[-7500,0,5000,2500]);
  assert.deepEqual(stakeDeltas(stakeSettings('holdem',{stake:{amount:100}}),{reason:'showdown',points:[80,-80]},2),[80,-80]);
});

test('首次缺少状态栏的桌局可以开普通桌，押注明确同意且拒绝零余额、格式错或上限不足',()=>{
  const empty=fixture(null);
  empty.setTable({amount:100},false);
  assert.throws(()=>empty.send(0,'ready',{ready:true,acceptStake:true}),/缺少/);
  const broke=fixture(['0','99']);
  broke.setTable({amount:100},false);
  assert.throws(()=>broke.send(0,'ready',{ready:true}),/确认/);
  for(const seat of [0,1]) assert.throws(()=>broke.send(seat,'ready',{ready:true,acceptStake:true}),/余额不足/);
  assert.equal(broke.room.state.rpMoney,undefined);
  broke.send(0,'close');
  broke.send(0,'open',{game:'xiangqi'});
  broke.send(0,'ready',{ready:true});broke.send(1,'ready',{ready:true});
  broke.send(0,'start');
  assert.equal(broke.view(0).phase,'playing');
});

test('正在生成时结算一次，迟到回复只能用明确剧情差额，私人余额与旁观隔离',()=>{
  const {room,ids,view,send,begin,balances,setTable,owned}=fixture(['2000','1600','742'],3);
  const attempt=begin();
  setTable();
  send(0,'start');
  assert.deepEqual(balances(),[2000,1600,null]);
  assert.equal(view(0).stake.locked,500);
  assert.equal(view(2).stake.mine,null);
  const before=view(1);
  send(1,'resign');
  assert.deepEqual(balances(),[2500,1100,null]);
  assert.match(owned(0).status,/2500 \(\+500 中国象棋牌桌结算\)/);
  assert.match(owned(1).status,/1100 \(-500 中国象棋牌桌结算\)/);
  assert.doesNotMatch(JSON.stringify(room.view(ids[2])),/中国象棋牌桌结算/);
  assert.throws(()=>send(1,'resign',{},before),/桌局已更新/);
  const result=room.commit(attempt,reply('2020 (+20 拾到硬币)','1600','742'));
  assert.deepEqual(balances(),[2520,1100,null]);
  assert.match(owned(0).status,/2520 \(\+20 拾到硬币\)/);
  assert.match(owned(1).status,/1100 \(-500 中国象棋牌桌结算\)/);
  assert.equal(room.state.rpMoney.transactions.length,1);
  assert.match(replyWithMoney(result),/2520/);
  assert.match(result.raw,/2020/);
});

test('剧情不能花掉锁定的金额，认输结算的存档写入失败后可完整重试',()=>{
  const {room,send,begin,balances,setTable}=fixture();
  setTable({amount:1500});
  send(0,'start');
  assert.equal(captureMoneyBaseline(room.state)[room.state.players[0].id].reserve,1500);
  room.commit(begin(),reply('1200 (-800 装备)','1590 (-10 面包)'));
  assert.deepEqual(balances(),[2000,1590]);
  room.save=state=>{if(state.gameTable.phase==='finished') throw Error('模拟保存失败');};
  assert.throws(()=>send(1,'resign'),/模拟保存失败/);
  assert.equal(room.state.gameTable.phase,'playing');
  assert.deepEqual(balances(),[2000,1590]);
  assert.equal(room.state.rpMoney.transactions.length,0);
  room.save=()=>{};
  send(1,'resign');
  assert.deepEqual(balances(),[3500,90]);
});

test('掉线释放、和棋不动款，重 Roll 和分支都接续同一已结算的余额',()=>{
  const {room,ids,roster,view,send,begin,balances,setTable,owned}=fixture();
  setTable();
  send(0,'start');
  send(0,'draw');
  send(1,'draw');
  assert.deepEqual(balances(),[2000,1600]);
  assert.equal(view(0).stake.delta,0);
  for(const seat of [0,1]) send(seat,'ready',{ready:true,acceptStake:true});
  send(0,'start');
  room.disconnect(ids[1]);
  assert.equal(refreshGameTable(room,roster(),100),60100);
  refreshGameTable(room,roster(),60100);
  refreshGameTable(room,roster(),60101);
  assert.deepEqual(balances(),[2500,1100]);
  assert.equal(room.state.rpMoney.transactions.length,2);
  const first=owned(0);
  room.commit(begin(),reply('2510 (+10 剧情)','1110 (+10 剧情)'));
  const reroll={id:'reroll',kind:'reroll',resultId:owned(0).id};
  room.state.operation=reroll;
  room.commit(room.beginReroll(reroll),reply('2500','3100 (+2000 重写)'));
  assert.deepEqual(balances(),[2510,1110]);
  const branch={id:'fork',kind:'branch',resultId:first.id};
  room.state.operation=branch;
  room.commitBranch(branch,{});
  assert.match(owned(0).moneyOrigin,/2500/);
  assert.match(owned(0).status,/2510/);
  assert.equal(owned(0).moneyBranch,branch.id);
  const reopened=Room.restore(structuredClone(room.state));
  assert.equal(reopened.state.rpMoney.accounts[ids[1]].balance,1110);
  assert.equal(reopened.state.rpMoney.transactions.length,2);
});

test('八种实际桌局的出牌、终局或认输均通过同一存档结算且排除重复处理',()=>{
  for(const [game,count] of Object.entries({xiangqi:2,sevens:3,landlord:3,fast:4,holdem:3,blackjack:3,sichuan:4,riichi:4})){
    const {room,ids,roster,view,send,balances}=fixture(Array(count).fill('100000'),count);
    const stake={amount:100};
    if(isGameAvailable(game)){
      send(0,'open',{game,stake});
      for(const [seat] of ids.entries())send(seat,'ready',{ready:true,acceptStake:true});
      send(0,'start');
    }else{
      seedArchivedMahjongTable(room,game);
      const table=room.state.gameTable;
      table.stake=stakeSettings(game,{stake},room.state.rpMoney?.currency);
      lockStake(room.state,table);
    }
    for(let step=0;view(0).phase==='playing'&&step<1600;step++){
      const match=view(0).match;
      if(game==='xiangqi'){send(1,'resign');continue;}
      if(game==='holdem'){send(match.turn,'play',{kind:'fold'});continue;}
      if(game==='blackjack'){
        const choice=view(match.turn).match.options;
        send(match.turn,'play',{kind:choice.includes('concede')?'concede':'stand'});
        continue;
      }
      if(match.family){
        const seats=ids.map((_,seat)=>view(seat).match);
        const seat=seats.findIndex(state=>state.options.length);
        assert.ok(seat>=0);
        const {options,hand}=seats[seat];
        const action=options.find(move=>['ron','tsumo','hu','continue'].includes(move.kind))
          ??options.find(move=>['riichi','pon','open','closed','upgrade','chi'].includes(move.kind))
          ??options[0];
        const suit=[0,1,2].reduce((best,entry)=>hand.filter(tile=>tileSuit(tile)===entry).length<
          hand.filter(tile=>tileSuit(tile)===best).length?entry:best,0);
        send(seat,'play',{kind:action.kind,tile:action.tiles?.[step%action.tiles.length]??action.tile,suit});
        continue;
      }
      const seat=match.turn;
      const prompt=view(seat).match;
      if(prompt.stage==='bid') send(seat,'play',{kind:'bid',points:Math.max(...prompt.bids)});
      else send(seat,'play',prompt.hint.length?{kind:'cards',cards:prompt.hint}:prompt.canCover?{kind:'cover',cards:prompt.hand.slice(0,1)}:{kind:'pass'});
    }
    assert.equal(view(0).phase,'finished',game);
    assert.equal(room.state.rpMoney.transactions.length,1,game);
    assert.equal(balances().reduce((sum,amount)=>sum+amount,0),100000*count,game);
    assert.ok(balances().every(amount=>amount>=0));
    refreshGameTable(room,roster(),10000);
    assert.equal(room.state.rpMoney.transactions.length,1,game);
  }
});
