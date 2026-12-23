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

test('九种桌局按各自倍率、有上限和零和舍入，取消与和棋立即释放押注',()=>{
  for(const id of ['xiangqi','jieqi','sevens','landlord','fast','holdem','blackjack','sichuan','riichi']) {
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

test('超过十亿的本金从开桌到恢复都以 JSON 数字精确记录',()=>{
  const amount=3_002_399_751_580_329;
  const f=fixture([String(amount*2),String(amount*2)]);
  f.setTable({amount});
  f.send(0,'start');
  assert.equal(f.view(0).stake.locked,amount);
  f.send(1,'resign');
  const restored=Room.restore(JSON.parse(JSON.stringify(f.room.state)));
  assert.deepEqual(f.ids.map(id=>restored.state.rpMoney.accounts[id].balance),[amount*3,amount]);
  assert.equal(restored.state.rpMoney.transactions.length,1);
  assert.equal(f.view(1).stake.delta,-amount);
});

test('倍率和余额的边界按最小币种计算，不接受有损换算',()=>{
  const max=Number.MAX_SAFE_INTEGER;
  const unit=defineCurrency('铜','金=4503599627370495 铜');
  assert.equal(readMoney(status('2金 1铜'),unit).balance,max);
  assert.equal(formatMoney(max,unit),'2金 1铜');
  for(const text of ['2金 2铜','3金','9007199254740993铜'])
    assert.equal(readMoney(status(text),unit),null);
  assert.throws(()=>defineCurrency('铜','金=4503599627370496 银\n银=2 铜'),/精确/);
  assert.throws(()=>defineCurrency('铜','金=9007199254740993 铜'),/精确/);
  assert.equal(stakeSettings('xiangqi',{stake:{amount:max}}).max,max);
  assert.throws(()=>stakeSettings('landlord',{stake:{amount:2**49}}),/最高赔付/);
  for(const amount of [max+1,-1,0,1.5,Infinity,NaN,'100']) assert.throws(()=>stakeSettings('xiangqi',{stake:{amount}}));
});

test('总奖池超出安全范围时，仍能准确分配到各自安全的数值余额',()=>{
  const amount=Number.MAX_SAFE_INTEGER;
  const terms=stakeSettings('xiangqi',{stake:{amount}});
  assert.deepEqual(stakeDeltas(terms,{points:[-1,-1,17,17]},4),[-amount,-amount,amount,amount]);
  const shares=stakeDeltas(terms,{points:[-1,7,7]},3);
  assert.deepEqual(shares,[-amount,4503599627370496,4503599627370495]);
  assert.throws(()=>stakeDeltas(terms,{points:[-1,-1,1]},3),/精确/);
});

test('两人桌可结算到安全整数最大值，多一枚会在开打前提示',()=>{
  const max=Number.MAX_SAFE_INTEGER;
  const f=fixture([String(max-1),'1']);
  f.setTable({amount:1}); f.send(0,'start'); f.send(1,'resign');
  assert.deepEqual(f.balances(),[max,0]);
  const unsafe=fixture([String(max),'1']);
  unsafe.setTable({amount:1},false);
  assert.throws(()=>{for(const seat of [0,1]) unsafe.send(seat,'ready',{ready:true,acceptStake:true});unsafe.send(0,'start');},/超出安全整数/);
  assert.equal(unsafe.room.state.rpMoney,undefined);
});

test('currency definitions retain long names and more than nine units with deterministic rates',()=>{
  const names=Array.from('甲乙丙丁戊己庚辛壬癸子丑寅').map(name=>name+'纪念'.repeat(12)+'币');
  const lines=names.slice(1).map((name,i)=>name+'=10 '+names[i]);
  const currency=defineCurrency(names[0],lines.join('\n'));
  assert.equal(currency.units.length,names.length);
  assert.deepEqual(currency,defineCurrency(names[0],lines.reverse().join('\n')));
  const sum=readMoney(status('1'+names.at(-1)+' 1'+names[0]),currency).balance;
  assert.equal(sum,1000000000001);
  assert.equal(formatMoney(sum,currency),'1'+names.at(-1)+' 1'+names[0]);
});

test('揭棋逐着走满七回合后认输，大额本金只结算一次并按原整数恢复',()=>{
  const amount=1_234_567_891;
  const f=fixture(Array(2).fill(String(amount*2)));
  f.send(0,'open',{game:'jieqi',stake:{amount}});
  for(const seat of [0,1]) f.send(seat,'ready',{ready:true,acceptStake:true});
  f.send(0,'start');
  assert.throws(()=>f.send(0,'resign'),/七回合/);
  for(let ply=0;ply<14;ply++){
    const [from,to]=[[85,76],[4,13],[76,85],[13,4]][ply%4];
    f.send(ply%2,'play',{from,to});
  }
  assert.equal(f.view(0).match.ply,14);
  assert.throws(()=>f.send(1,'resign'),/轮到自己/);
  const prior=f.view(0);
  assert.equal(prior.stake.locked,amount);
  assert.equal(prior.match.secrets,undefined);
  f.send(0,'resign');
  assert.throws(()=>f.send(0,'resign',{},prior));
  refreshGameTable(f.room,f.roster(),Date.now());
  assert.equal(f.view(0).phase,'finished');
  assert.deepEqual(f.balances(),[amount,3*amount]);
  const restored=Room.restore(JSON.parse(JSON.stringify(f.room.state)));
  assert.equal(restored.state.rpMoney.transactions.length,1);
  assert.deepEqual(f.ids.map(id=>restored.state.rpMoney.accounts[id].balance),f.balances());
});

test('个人积分等币名按原名记账，同时支持枚和个作量词',()=>{
  for(const name of ['个人积分','枚','个','个性币','枚数券']) {
    const unit=defineCurrency(name);
    for(const n of [0,1,1_234_567_891]) {
      const written=writeMoney(status('0'),{balance:n,named:true,change:{delta:-5,reason:'牌桌结算'}},unit);
      assert.deepEqual(readMoney(written,unit),{balance:n,named:true,delta:-5,reason:'牌桌结算'},name);
    }
  }
  const regular=defineCurrency('铜','金=10铜');
  assert.equal(readMoney(status('3个金 8枚 铜'),regular).balance,38);
  // A unit starting with a measure word can coexist with the shorter unit.
  const pair=defineCurrency('积分','个积分=10积分');
  for(const n of [1,10,23])assert.equal(readMoney(status(formatMoney(n,pair)),pair).balance,n);
  assert.equal(readMoney(status('2个 积分'),pair).balance,2);
});

test('货币名称兼容多词、符号及组合文字，按原整数往返',()=>{
  for(const [base,other] of [['Gold Coin','Magic Crystal'],['₹','रुपया'],['🪙','✨'],['銀・貨','金・貨']]){
    const c=defineCurrency(base,'1 '+other+' = 100 '+base);
    for(const n of [0,1,250,1_234_567_891,Number.MAX_SAFE_INTEGER]) {
      const text=formatMoney(n,c);
      assert.deepEqual(readMoney(status(text),c),{balance:n,named:true,delta:null,reason:''});
    }
  }
  for(const text of ['<status>','金\n银','2金币','{{user}}','-2','1.5','金币=银币'])
    assert.throws(()=>defineCurrency(text));
});
test('正整数等价支持一比一的不同币名，最低单位仍按选定的名字写回',()=>{
  const exchange='1 代币 = 1 星币\n1 金币 = 100 代币';
  const c=defineCurrency('星币',exchange);
  assert.equal(formatMoney(201,c),'2金币 1星币');
  assert.equal(readMoney(status('1金币 10星币 20代币'),c).balance,130);
  assert.equal(readMoney(status('25代币 (+12代币 奖励)'),c).delta,12);
  assert.equal(defineCurrency('',exchange).base,'星币');
  for(const bad of ['代币=0星币','代币=-2星币','星币=1星币','甲=1乙\n乙=1甲','甲=1星币\n甲=2星币'])
    assert.throws(()=>defineCurrency('星币',bad));
});

test('等值币种从房主和来宾确认到结算和重进，保持金额、名称和隐私',()=>{
  const f=fixture(['4000000000个人积分','2050000000🪙','450个人积分'],3);
  const amount=1_000_000_001;
  f.setTable({amount,base:'个人积分',rates:'🪙 = 1 个人积分'});
  for(const seat of [0,1,2]){
    assert.deepEqual(f.view(seat).stake.currency,defineCurrency('个人积分','🪙=1个人积分'));
  }
  assert.equal(f.view(2).stake.mine,null);
  f.send(0,'start');
  f.send(1,'resign');
  const restored=Room.restore(JSON.parse(JSON.stringify(f.room.state)));
  const expected=[5_000_000_001,1_049_999_999];
  for(const seat of [0,1]){
    const wallet=restored.state.rpMoney;
    assert.equal(wallet.accounts[f.ids[seat]].balance,expected[seat]);
    assert.equal(readMoney(f.owned(seat).status,wallet.currency).balance,expected[seat]);
    assert.ok(f.owned(seat).status.includes(expected[seat]+'个人积分'));
  }
  assert.doesNotMatch(JSON.stringify(f.room.view(f.ids[2])),/5000000001|1049999999/);
  assert.equal(restored.state.rpMoney.transactions.length,1);
});
