import {seedArchivedMahjongTable} from './archived-mahjong-table.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {doraTile,keepsRiichiShape,riichiWaits,scoreRiichi} from '../src/games/riichi-score.mjs';
import {playRiichi,riichi,startRiichi} from '../src/games/riichi.mjs';
import {Room} from '../src/room.mjs';
import {changeGameTable,gameTableView} from '../src/games/table.mjs';

const seats=[0,1,2,3];
const good=[0,1,2,3,4,5,9,10,11,19,20,13,13];
const sum=list=>list.reduce((total,value)=>total+value,0);
const group=(kind,tile,source=0)=>({kind,tile,source,tiles:Array(kind==='pon'?3:4).fill(tile)});
function fixture(hands,extra={}) {
  return Object.assign(startRiichi({dealer:0}),{
    hands:hands.map(hand=>[...hand]),drawn:hands[0].at(-1),live:[21,16,17,18,19,20],dead:Array(14).fill(8),
    early:false,draws:[1,1,1,1],
  },extra);
}

test('立直按能取得最高分的牌型解释，平和边张区别、七对子固定 25 符',()=>{
  const value=tile=>scoreRiichi([...good,tile],[],{tile,wind:28});
  assert.deepEqual(riichiWaits(good,[]),[18,21]);
  assert.equal(value(18).value,3900);
  assert.equal(value(18).fu,30);
  assert.equal(value(18).tags.some(tag=>tag.key==='pinfu'),true);
  assert.equal(value(20),null);
  const edge=scoreRiichi([...good,18],[],{tile:20,wind:28});
  assert.equal(edge.han,2);
  assert.equal(edge.value,2600);
  const pair=scoreRiichi([0,0,1,1,3,3,5,5,9,9,13,13,31,31],[],{tile:31,wind:29});
  assert.equal(pair.fu,25);
  assert.equal(pair.value,1600);
  const dealer=scoreRiichi([...good,18],[],{tile:18,self:true,reach:1});
  assert.equal(dealer.fu,20);
  assert.equal(dealer.han,5);
  assert.equal(dealer.value,12000);
});

test('宝牌按万筒条和两组字牌循环，同一宝牌可累计，单有宝牌不构成和牌役种',()=>{
  assert.deepEqual([8,17,26,30,33].map(doraTile),[0,9,18,27,31]);
  const meld={kind:'chi',tile:0,tiles:[0,1,2]};
  const open=[3,4,5,10,11,12,20,21,22,28,28];
  assert.equal(scoreRiichi(open,[meld],{tile:28,wind:29,indicators:[27,27]}),null);
  const score=scoreRiichi([...good,18],[],{tile:18,wind:28,reach:1,indicators:[8,8],ura:[12]});
  assert.deepEqual(score.tags.slice(-2),[{key:'dora',han:2},{key:'ura',han:2}]);
  assert.equal(score.limit,'baiman');
});

test('国士、九莲、字一色与大四喜役满分开累计，荣和补刻不算四暗刻',()=>{
  const orphans=[0,8,9,17,18,26,27,28,29,30,31,32,33];
  assert.deepEqual(riichiWaits(orphans,[]),orphans);
  assert.equal(scoreRiichi([...orphans,0],[],{tile:0,wind:28}).value,32000);
  const gates=[0,0,0,1,2,3,4,5,6,7,8,8,8,4];
  assert.equal(scoreRiichi(gates,[],{tile:4}).tags.some(tag=>tag.key==='chuuren'),true);
  const honors=[27,27,27,28,28,28,29,29,29,30,30,30,31,31];
  const ron=scoreRiichi(honors,[],{tile:30,wind:29});
  assert.deepEqual(ron.tags.map(tag=>tag.key),['tsuuiisou','daisuushii']);
  assert.equal(ron.value,64000);
  assert.equal(scoreRiichi(honors,[],{tile:31,wind:29}).yakuman,3);
});

test('立直后只可摸切，保留牌型和听牌的暗杠才可执行，并公开新增宝牌指示',()=>{
  const hand=[0,1,2,2,2,2,3,4,9,10,11,19,20,20];
  const locked=[0,1,2,3,4,5,9,10,11,18,18,18,18,13];
  assert.equal(keepsRiichiShape(hand,[],2),false);
  assert.equal(keepsRiichiShape(locked,[],18),true);
  const match=fixture([locked,[],[],[]],{drawn:18,riichi:[1,0,0,0]});
  assert.throws(()=>playRiichi(match,0,{kind:'discard',tile:13}),/不能执行/);
  playRiichi(match,0,{kind:'closed',tile:18});
  assert.equal(match.kans,1);
  assert.equal(match.live.length,5);
  assert.equal(riichi.view(match,-1).indicators.length,2);
  assert.deepEqual(riichi.view(match,2).melds[0][0].tiles,[null,18,18,null]);
});

test('放弃荣和后的立直振听持续到下一次摸牌之后，仍允许自摸',()=>{
  const match=fixture([[18,2,3,6,7,8,9,10,12,14,15,17,23,24],good,[],[]],
    {riichi:[0,1,0,0]});
  playRiichi(match,0,{kind:'discard',tile:18},1000);
  assert.deepEqual(riichi.view(match,1).options.map(action=>action.kind),['ron','pass']);
  assert.equal(riichi.view(match,-1).drawn,null);
  playRiichi(match,1,{kind:'pass'},1001);
  assert.equal(riichi.view(match,1).furiten,true);
  assert.ok(riichi.view(match,1).options.some(action=>action.kind==='tsumo'));
  playRiichi(match,1,{kind:'tsumo'});
  assert.equal(match.handResult.seat,1);
  assert.equal(match.nextHand.dealer,1);
  assert.equal(sum(match.points),120000);
});

test('自己河中有任一听牌即振听，多家荣和按座次优先，未被采用的手牌保密',()=>{
  const hosts=[18,2,3,6,7,8,9,10,12,14,15,17,23,24];
  const close=fixture([hosts,good,good,[]]);
  close.past[1]=[21];
  playRiichi(close,0,{kind:'discard',tile:18});
  assert.equal(riichi.view(close,1).furiten,true);
  assert.equal(riichi.view(close,1).options.some(action=>action.kind==='ron'),false);
  playRiichi(close,2,{kind:'ron'});
  playRiichi(close,1,{kind:'pass'});
  assert.deepEqual(riichi.view(close,-1).revealed.map(row=>row.seat),[2]);
  const both=fixture([hosts,good,good,[]]);
  playRiichi(both,0,{kind:'discard',tile:18});
  playRiichi(both,2,{kind:'ron'});
  assert.equal(both.phase,'claim');
  playRiichi(both,1,{kind:'ron'});
  assert.equal(both.handResult.seat,1);
  assert.deepEqual(riichi.view(both,2).revealed.map(row=>row.seat),[1]);
});

test('吃牌只能吃上家，吃后禁止现物及食替，公开副露再转回普通摸牌',()=>{
  const match=fixture([[0,5,7,8,8,10,12,15,16,18,22,24,25,26],[1,2,3,6,8,10,13,14,15,17,18,22,23],[1,2],[]]);
  playRiichi(match,0,{kind:'discard',tile:0});
  assert.equal(riichi.view(match,2).options.some(action=>action.kind==='chi'),false);
  playRiichi(match,1,{kind:'chi',tile:0});
  assert.deepEqual(riichi.view(match,2).melds[1][0].tiles,[0,1,2]);
  assert.throws(()=>playRiichi(match,1,{kind:'discard',tile:3}),/不能执行/);
  playRiichi(match,1,{kind:'discard',tile:6});
  assert.equal(match.turn,2);
});

test('加杠被抢时保留原碰牌、少开的宝牌指示仍保密，15 秒内荣和优先',()=>{
  const match=fixture([[18,2,3,6,7,8,9,10,12,14,15],good,[],[]]);
  match.melds[0]=[group('pon',18)];
  playRiichi(match,0,{kind:'upgrade',tile:18},100);
  assert.equal(riichi.tick(match,15099,false),15100);
  assert.equal(riichi.view(match,1).pending.kind,'upgrade');
  playRiichi(match,1,{kind:'ron'});
  assert.equal(match.handResult.score.tags.some(tag=>tag.key==='chankan'),true);
  assert.equal(match.melds[0][0].kind,'pon');
  assert.equal(riichi.view(match,-1).indicators.length,1);
  assert.deepEqual(riichi.view(match,-1).handResult.ura,[]);
});

test('开门大三元最后一组的供牌者承担自摸全额并承担本场加点',()=>{
  const match=fixture([[33,1,2,4,5,7,8,10,13,16,18,22,23,24],[33,33,12,13,14,20,20],[],[]],{honba:1});
  match.melds[1]=[group('pon',31),group('pon',32)];
  playRiichi(match,0,{kind:'discard',tile:33});
  playRiichi(match,1,{kind:'pon'});
  assert.equal(match.pao[1].daisangen,0);
  match.drawn=20;
  playRiichi(match,1,{kind:'tsumo'});
  assert.deepEqual(match.handResult.delta,[-32300,32300,0,0]);
});

test('东风场保持押棒、流局罚符、听牌连庄与东四最终守恒',()=>{
  const match=fixture([[2,3,6,7,8,9,10,12,14,15,17,23,24,26],good,[],[]],
    {live:[],kyoku:4,pool:[3],points:[30000,30000,30000,29000]});
  playRiichi(match,0,{kind:'discard',tile:26});
  assert.deepEqual(match.handResult.tenpai,[false,true,false,false]);
  assert.equal(match.outcome.reason,'riichi-east');
  assert.deepEqual(match.outcome.points,[-1000,3000,-1000,-1000]);
  assert.equal(sum(match.outcome.points),0);
  assert.deepEqual(riichi.view(match,-1).revealed.map(row=>row.seat),[1]);
  const sticks=fixture([[...good,7],[],[],[]],{early:true});
  playRiichi(sticks,0,{kind:'riichi',tile:7});
  assert.deepEqual(sticks.pool,[0]);
  assert.equal(sticks.riichi[0],2);
  assert.equal(sticks.points[0],29000);
});

test('正常联机桌有四座、允许同窗口继续下一手、重放和跨手指令失败',()=>{
  const room=Room.create({name:'東'},'host','日麻');
  const players=[room.state.players[0].id,...['南','西','北'].map(name=>room.join({name},name))];
  const roster=()=>room.state.players.filter(Boolean);
  const view=index=>gameTableView(room,roster(),players[index]);
  const send=(index,action,fields={},state=view(index))=>changeGameTable(room,roster(),players[index],{
    action,tableId:state?.id??null,revision:state?.revision??0,round:state?.round,window:state?.match?.window,...fields,
  });
  seedArchivedMahjongTable(room,'riichi');
  const before=view(0);
  assert.equal(before.match.kyoku,1);
  const seeded=fixture([[...good,18],[],[],[]]);
  room.state.gameTable.match=seeded;
  send(0,'play',{kind:'tsumo'});
  const settlement=seats.map(view);
  assert.equal(settlement[0].match.stage,'between');
  seats.forEach(seat=>send(seat,'play',{kind:'continue'},settlement[seat]));
  assert.equal(view(0).match.kyoku,1);
  assert.equal(view(0).match.honba,1);
  assert.throws(()=>send(0,'play',{kind:'continue'},settlement[0]),/桌局已更新/);
});

test('十二场随机东风桌均能从逐手出牌和确认走到最终名次且点数守恒',()=>{
  for(let game=0;game<12;game++) {
    const match=startRiichi();
    let recorded=0;
    for(let play=0;!match.outcome&&play<1600;play++) {
      const views=seats.map(seat=>riichi.view(match,seat));
      const seat=views.findIndex(view=>view.options.length);
      assert.notEqual(seat,-1);
      const {options}=views[seat];
      const action=options.find(option=>['ron','tsumo','continue'].includes(option.kind))
        ??options.find(option=>['riichi','pon','chi','closed','open','upgrade'].includes(option.kind))
        ??options[0];
      const tile=action.tiles?.[(game+play)%action.tiles.length]??action.tile;
      playRiichi(match,seat,{kind:action.kind,tile});
      assert.equal(sum(match.points)+1000*match.pool.length,120000);
      assert.ok(match.kans<=4);
      if(match.handResult&&!recorded) {
        assert.equal(riichi.view(match,-1).hand.length,0);
        recorded++;
      }
    }
    assert.equal(match.outcome?.reason,'riichi-east');
    assert.equal(sum(match.outcome.points),0);
  }
});
