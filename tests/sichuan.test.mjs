import {seedArchivedMahjongTable} from './archived-mahjong-table.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Room} from '../src/room.mjs';
import {tileSuit,tileWall} from '../src/games/mahjong-shapes.mjs';
import {sichuanScore,sichuanWaits} from '../src/games/sichuan-score.mjs';
import {playSichuan,sichuan,startSichuan} from '../src/games/sichuan.mjs';
import {changeGameTable,gameTableView,refreshGameTable} from '../src/games/table.mjs';

const sum=points=>points.reduce((a,b)=>a+b,0);
const waiting=[0,1,2,3,4,5,6,7,8,9,10,11,12];
const seededState=(hands,extra={})=>Object.assign(startSichuan(),{
  hands,wall:[17,19,21],lack:[2,2,2,2],phase:'discard',turn:0,drawn:hands[0].at(-1),
},extra);

test('四川血战和牌先清缺，七对和清一色叠加封顶，暗杠不当作全求人',()=>{
  assert.equal(sichuanScore([...waiting,12],[],0),null);
  assert.equal(sichuanScore([...waiting,12],[],2).points,1);
  const seven=[0,0,0,0,1,1,2,2,3,3,4,4,5,5];
  const score=sichuanScore(seven,[],2,{self:true});
  assert.equal(score.points,9);
  assert.deepEqual(score.tags.map(tag=>tag.key),['pairs','pure','roots']);
  assert.equal(sichuanWaits(waiting,[],2).some(wait=>wait.tile===12),true);
  const groups=[0,1,2,3].map(tile=>({kind:'pon',tiles:[tile,tile,tile]}));
  assert.equal(sichuanScore([4,4],groups,2).tags.some(tag=>tag.key==='single-wait'),true);
  groups[0]={kind:'closed',tiles:[0,0,0,0]};
  assert.equal(sichuanScore([4,4],groups,2).tags.some(tag=>tag.key==='single-wait'),false);
});

test('定缺是同时选择，版本落后时只允许同一窗口内的合法应答，下一阶段拒绝迟到请求',()=>{
  const room=Room.create({name:'甲'},'host','牌局');
  const players=[room.state.players[0].id,...['乙','丙','丁'].map(name=>room.join({name},name))];
  const roster=()=>room.state.players.filter(Boolean);
  const view=id=>gameTableView(room,roster(),id);
  const cmd=(index,action,fields={},prior=view(players[index]))=>changeGameTable(room,roster(),players[index],{
    action,tableId:prior?.id??null,revision:prior?.revision??0,round:prior?.round,window:prior?.match?.window,...fields,
  });
  seedArchivedMahjongTable(room,'sichuan',{exchange:true});
  const initial=players.map(view);
  assert.deepEqual(initial.map(state=>state.match.hand.length),[14,13,13,13]);
  assert.equal(Object.hasOwn(initial[0].match,'wall'),false);
  assert.deepEqual(initial[0].match.hand,view(players[0]).match.hand);
  for(const [seat,t] of initial.entries()) {
    const hand=t.match.hand;
    const first=[0,1,2].map(suit=>hand.filter(tile=>tileSuit(tile)===suit)).find(tiles=>tiles.length>=3);
    cmd(seat,'play',{kind:'exchange',tiles:first.slice(0,3)},t);
    if(seat===0) assert.throws(()=>cmd(seat,'play',{kind:'exchange',tiles:first.slice(0,3)},t),/不能执行/);
  }
  assert.deepEqual(room.state.gameTable.match.hands.flat().sort((a,b)=>a-b),initial.flatMap(t=>t.match.hand).sort((a,b)=>a-b));
  const choosing=players.map(view);
  cmd(0,'play',{kind:'lack',suit:0},choosing[0]);
  assert.deepEqual(view(players[1]).match.lack,[null,null,null,null]);
  assert.equal(view(players[0]).match.choice,0);
  for(const seat of [1,2,3]) cmd(seat,'play',{kind:'lack',suit:seat%3},choosing[seat]);
  assert.deepEqual(view(players[1]).match.lack,[0,1,2,0]);
  assert.throws(()=>cmd(0,'play',{kind:'lack',suit:1},choosing[0]),/桌局已更新/);
  const before=view(players[1]).match.hand;
  room.disconnect(players[1]);refreshGameTable(room,roster(),5000);
  assert.equal(view(players[1]).seats[1].offlineUntil,65000);
  assert.equal(room.join({name:'乙'},'乙'),players[1]);
  refreshGameTable(room,roster(),5010);
  assert.deepEqual(view(players[1]).match.hand,before);
});

test('四川麻将一炮两响，两家都可和，余下玩家继续，下一局为点炮者',()=>{
  const other=[0,1,2,3,4,5,6,7,8,12,14,15,16];
  const hands=[[12,13,13,14,14,15,15,16,16,17,17,17,11,11],waiting,other,tileWall(27).slice(70,83)];
  const match=seededState(hands);
  playSichuan(match,0,{kind:'discard',tile:12},1);
  assert.deepEqual(sichuan.view(match,1).options.map(o=>o.kind),['hu','pass']);
  playSichuan(match,2,{kind:'hu'},2);
  assert.equal(match.phase,'claim');
  assert.deepEqual(sichuan.view(match,2).options,[]);
  playSichuan(match,1,{kind:'hu'},3);
  assert.equal(match.turn,3);
  assert.deepEqual(match.wins.map(win=>win.seat),[1,2]);
  assert.equal(match.hands[3].length,14);
  assert.deepEqual(sichuan.view(match,-1).hand,[]);
  assert.equal(sum(match.points),0);
  sichuan.withdraw(match,[3]);
  assert.equal(match.outcome.nextDealer,0);
});

test('抢加杠先应牌，限时遇掉线暂停，和牌后原碰牌保持三张',()=>{
  const match=seededState([[12,13,13,14,14,15,15,16,16,17,17],waiting,[],[]]);
  match.melds[0].push({kind:'pon',tile:12,tiles:[12,12,12],source:3});
  playSichuan(match,0,{kind:'upgrade',tile:12},500);
  assert.equal(match.phase,'claim');
  assert.equal(sichuan.tick(match,1000,true),null);
  assert.equal(sichuan.view(match,1).pending.until,null);
  assert.equal(sichuan.tick(match,6000,false),20500);
  playSichuan(match,1,{kind:'hu'},6001);
  assert.equal(match.wins[0].score.tags.some(tag=>tag.key==='rob'),true);
  assert.equal(match.melds[0][0].tiles.length,3);
  assert.equal(match.gangs.length,0);
  assert.equal(sum(match.points),0);
});

test('暗杠支付与流局退杠和查叫均为零和，其他视角不发送暗杠牌面',()=>{
  const match=seededState([[13,13,13,13,0,0,2,4,6,8,10,12,14,16],waiting,[],[18]],{wall:[26]});
  playSichuan(match,0,{kind:'closed',tile:13},100);
  assert.deepEqual(match.points,[6,-2,-2,-2]);
  assert.deepEqual(sichuan.view(match,1).melds[0][0].tiles,[null,null,null,null]);
  assert.deepEqual(sichuan.view(match,0).melds[0][0].tiles,[13,13,13,13]);
  assert.throws(()=>playSichuan(match,0,{kind:'discard',tile:10},101),/先打完定缺/);
  playSichuan(match,0,{kind:'discard',tile:26},102);
  assert.equal(match.outcome.reason,'sichuan-wall');
  const profit=match.drawResults[1].points;
  assert.ok(profit>0);
  assert.equal(match.drawResults[0].points,0);
  assert.equal(match.drawResults[3].pig,true);
  assert.deepEqual(match.points,[8-profit,8+profit*2,8-profit,-24]);
  assert.equal(sum(match.points),0);
});

test('应牌超时按过牌处理，已过的番数只在自己摸牌时重置',()=>{
  const match=seededState([[12,13,13,13,14,14,15,15,16,16,17,17,11,11],waiting,[],[]]);
  playSichuan(match,0,{kind:'discard',tile:12},100);
  assert.equal(sichuan.tick(match,15099,false),15100);
  assert.equal(sichuan.tick(match,15100,false),null);
  assert.equal(match.pending,null);
  assert.equal(match.turn,1);
  assert.equal(match.passed[1],-1);
  assert.equal(match.wins.length,0);
});

test('逐张打完 80 局血战到底，所有窗口最终收口且积分守恒',()=>{
  for(let round=0;round<80;round++) {
    const match=startSichuan({dealer:round%4,exchange:round%2===0});
    let steps=0;
    while(!match.outcome&&steps++<290) {
      const views=[0,1,2,3].map(seat=>sichuan.view(match,seat));
      assert.ok(views.some(view=>view.options.length));
      const seat=views.findIndex(view=>view.options.length);
      const {options,hand}=views[seat];
      const suits=[0,1,2].map(suit=>hand.filter(tile=>tileSuit(tile)===suit)).sort((a,b)=>a.length-b.length);
      const option=options.find(entry=>entry.kind==='hu')??options.at(-1);
      if(option.kind==='exchange') playSichuan(match,seat,{kind:'exchange',tiles:suits[2].slice(0,3)});
      else if(option.kind==='lack') playSichuan(match,seat,{kind:'lack',suit:suits[0].length?tileSuit(suits[0][0]):[0,1,2].find(suit=>!hand.some(tile=>tileSuit(tile)===suit))});
      else if(option.kind==='discard') playSichuan(match,seat,{kind:'discard',tile:option.tiles[round%option.tiles.length]});
      else playSichuan(match,seat,option);
    }
    assert.ok(match.outcome,'牌局应完成');
    assert.equal(sum(match.outcome.points),0);
  }
});
