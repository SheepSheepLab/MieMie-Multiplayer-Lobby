import {xiangqi} from './xiangqi.mjs';
import {jieqi} from './jieqi.mjs';
import {sevens} from './sevens.mjs';
import {landlord} from './climbing.mjs';
import {fast} from './fast.mjs';
import {holdem} from './holdem.mjs';
import {blackjack} from './blackjack.mjs';
import {sichuan} from './sichuan.mjs';
import {riichi} from './riichi.mjs';
import {finishStake,lockStake,stakeQuote,stakeSettings} from './rp-money.mjs';

import {sevens as legacySevens} from './sevens-legacy.mjs';
import {cardTables, computerMove} from './table-assist.mjs';

export const gameProtocol = 9;
export const games = Object.freeze({xiangqi,jieqi,sevens,landlord,fast,holdem,blackjack,sichuan,riichi});
export const availableGameIds=Object.freeze(Object.keys(games));
export const isGameAvailable=id=>availableGameIds.includes(id);
export const disconnectGraceMs = 60000;
const chessGames = new Set(['xiangqi','jieqi']);
const mahjongGames = new Set(['sichuan','riichi']);
const chessMoveMs = 30000;
const chessBankMs = 180000;
const mahjongDiscardMs = 30000;
const mahjongSetupMs = 15000;

export function tableCapacity(gameId,onlineCount) {
  const {minPlayers,maxPlayers}=games[gameId];
  return Math.min(maxPlayers,Math.max(minPlayers,onlineCount));
}

const ownerOf = player => player.actionOwner ?? player.id;
const owns = (place, player) => place?.id === player.id && place.owner === ownerOf(player);
const findPlayer = (players, place) => players.find(player => owns(place, player));
const makePlace = player => ({id: player.id, owner: ownerOf(player), ready: !!player.computer, ...(player.computer?{computer:true}:{}), offlineSince: null});
const done = (table, index) => table.withdrawn?.includes(index)||games[table.game].playerDone?.(table.match,index);
const onlinePlayers = players => players.filter(player=>player.online);

function engine(table) {
  return table.game==='sevens'&&table.match&&!table.match.covered?legacySevens:games[table.game];
}

const makeChessClock = now => ({freeUntil:now+chessMoveMs,bank:[chessBankMs,chessBankMs],freeLeft:null});
const chessSeat = match => match.turn==='r'?0:1;
const chessDeadline = (clock,seat) => clock.freeUntil+clock.bank[seat];

function spendChessBank(clock,seat,now) {
  clock.bank[seat]=Math.max(0,clock.bank[seat]-Math.max(0,now-clock.freeUntil));
}

function refreshChessClock(table,players,now,paused,restoring) {
  const clock=table.chessClock??=makeChessClock(now);
  const seat=chessSeat(table.match);
  if (clock.freeUntil!==null&&(paused||restoring)) {
    spendChessBank(clock,seat,now);
    clock.freeLeft=Math.max(0,clock.freeUntil-now);
    clock.freeUntil=null;
  }
  if (paused) return null;
  if (clock.freeUntil===null) {
    clock.freeUntil=now+clock.freeLeft;
    clock.freeLeft=null;
  }
  const deadline=chessDeadline(clock,seat);
  if (now<deadline) return deadline;
  forfeit(table,[seat],'timeout',players);
  return null;
}

function advanceMahjongClock(table,now,paused,restoring) {
  const {match}=table;
  const {turn:seat,phase}=match;
  const settingUp=phase==='exchange'||phase==='lack';
  const discarding=phase==='discard'&&!table.seats[seat]?.computer;
  if(!settingUp&&!discarding) {
    table.mahjongClock=null;
    return null;
  }
  const clockKey=match.window;
  if (table.mahjongClock?.window!==clockKey) table.mahjongClock={window:clockKey,until:now+(settingUp?mahjongSetupMs:mahjongDiscardMs)};
  const clock=table.mahjongClock;
  if (clock.until!==null&&(paused||restoring)) {
    clock.remaining=Math.max(0,clock.until-now);
    clock.until=null;
  }
  if (paused) return null;
  if (clock.until===null) {
    clock.until=now+clock.remaining;
    delete clock.remaining;
  }
  if (now<clock.until) return clock.until;
  const game=engine(table);
  if(settingUp) {
    // All pending choices are resolved in this window, even at a practice table.
    for (const index of table.seats.keys()) {
      const view=game.view(table.match,index);
      if(view.stage!==phase) break;
      const action=computerMove(table.game,view,index,false);
      if(action) table.match=game.play(table.match,index,action,now);
    }
  } else {
    const view=game.view(match,seat);
    const legal=view.options.find(option=>option.kind==='discard').tiles;
    const tile=legal.includes(view.drawn)?view.drawn:legal.at(-1);
    table.match=game.play(match,seat,{kind:'discard',tile},now);
  }
  table.mahjongClock=null;
  return now;
}

function withComputers(players, table) {
  if(table?.left?.length)players=players.filter(p=>!table.left.includes(ownerOf(p)));
  if(!table?.aiFill)return players;
  const count=table.phase==='playing'?table.seats.filter(place=>place.computer).length:
    Math.max(0,games[table.game].maxPlayers-onlinePlayers(players).length);
  const computers=Array.from({length:count},(_,i)=>({
    id:'computer/'+i, name:'练习 AI '+(i+1), online:true, seat:10+i, computer:true,
  }));
  return [...players,...computers];
}

function advanceClock(table,now,paused,restoring) {
  if(paused) {table.clock=null;return null;}
  const game=engine(table);
  const cards=cardTables.has(table.game);
  if(!cards&&!table.aiFill||table.game==='sevens'&&!table.match.covered)return null;
  const match=table.match;
  for(const [seat,place] of table.seats.entries()) {
    if(!cards&&!place.computer)continue;
    if(cards&&match.turn!==seat)continue;
    const view=game.view(match,seat);
    const move=computerMove(table.game,view,seat,place.computer);
    if(!move)continue;
    const key=[table.round,match.ply,seat].join('/');
    if(table.clock?.key!==key||restoring){
      const short=view.canCover||view.canPass&&!view.hint?.length;
      table.clock={key,until:now+(place.computer?780:short?5000:15000)};
    }
    if(now<table.clock.until)return table.clock.until;
    table.match=game.play(match,seat,move,now);
    if (chessGames.has(table.game)) {
      spendChessBank(table.chessClock,seat,now);
      table.chessClock.freeUntil=now+chessMoveMs;
    }
    table.clock=null;
    return now;
  }
  table.clock=null;
  return null;
}

function syncBench(table,players) {
  const unseated=players.filter(player=>!table.seats.some(place=>owns(place,player)));
  table.queue=table.queue.filter(place=>findPlayer(unseated,place));
  for (const player of onlinePlayers(unseated).sort((a,b)=>a.seat-b.seat)) {
    if (!table.queue.some(place=>owns(place,player))) table.queue.push(makePlace(player));
  }
}

function onlineSpectators(table,players) {
  if (onlinePlayers(players).length<=games[table.game].maxPlayers) return [];
  return table.queue.filter(place=>findPlayer(players,place)?.online);
}

function saveTable(room,table,{start=false}={}) {
  const locking=start&&table.stake;
  const settling=table.phase==='finished'&&table.stakeLock&&!table.stakeSettlement;
  if(!locking&&!settling){
    room.replaceGameTable(table);
    return;
  }
  room.change(state=>{
    if(locking)lockStake(state,table);
    if(settling)finishStake(state,table,games[table.game].title);
    state.gameTable=table;
  });
}

function finish(table, outcome, players) {
  const rotation = [];
  table.seats.forEach(place => { place.ready = false; });
  if (table.arena) {
    const waiting = onlineSpectators(table,players);
    for (const index of outcome.losers) {
      if (index===outcome.nextDealer&&findPlayer(players,table.seats[index])?.online) continue;
      const next = waiting.shift();
      if (!next) break;
      const former = table.seats[index];
      table.queue = table.queue.filter(place => place !== next);
      if (findPlayer(players, former)?.online) table.queue.push({...former, ready: false, offlineSince: null});
      table.seats[index] = {...next, ready: false, offlineSince: null};
      rotation.push({out: former.id, in: next.id});
    }
  }
  table.phase = 'finished';
  table.result = {...outcome, rotation};
}

function assignWaitingSeats(table,players) {
  const online=onlinePlayers(players);
  const capacity=tableCapacity(table.game,online.length);
  const present=table.seats.map(place=>{
    if(place?.computer)return null;
    if (!findPlayer(online,place)) return null;
    return {...place,offlineSince:null};
  });
  const seats=Array.from({length:capacity},(_,index)=>present[index]??null);
  const candidates=[
    ...present.slice(capacity).filter(Boolean),
    ...table.queue.flatMap(place=>{
      const player=findPlayer(online,place);
      return player?[makePlace(player)]:[];
    }),
    ...online.sort((a,b)=>a.seat-b.seat).map(makePlace),
  ];
  for (const place of candidates) {
    const index=seats.indexOf(null);
    if (index<0) break;
    if (!seats.some(seat=>seat?.id===place.id)) seats[index]=place;
  }
  table.seats=seats;
  syncBench(table,players);
}

function forfeit(table, lost, reason, players) {
  const withdrawn = [...new Set([...(table.withdrawn??[]),...lost])];
  if (withdrawn.length===table.seats.length) {
    finish(table,{winners:[],losers:[],reason:'abandoned'},players);
    return;
  }
  const game = games[table.game];
  if (game.withdraw) {
    table.withdrawn=withdrawn;
    table.match=game.withdraw(table.match,lost,reason);
    const outcome=game.outcome(table.match);
    if (outcome) finish(table,outcome,players);
    return;
  }
  const outcome = game.forfeit?.(table.match,lost,reason) ?? {
    winners:table.seats.flatMap((_,index)=>lost.includes(index)?[]:[index]),
    losers:lost, reason,
  };
  finish(table,outcome,players);
}

export function refreshGameTable(room, players, now, restoring = false) {
  const current = room.state.gameTable;
  if (!current || room.state.phase === 'ended') return null;
  players=withComputers(players,current);
  const table = structuredClone(current);
  let gameDeadline=null;
  let paused=false;
  if (table.phase === 'playing') {
    syncBench(table,players);
    const game=games[table.game];
    const lost = [];
    for (const [index, place] of table.seats.entries()) {
      if (done(table,index)) {place.offlineSince=null;continue;}
      const player = findPlayer(players, place);
      if (!player) {
        lost.push(index);
        continue;
      }
      place.offlineSince = player.online ? null : restoring ? now : (place.offlineSince ?? now);
      if (place.offlineSince !== null && now - place.offlineSince >= disconnectGraceMs) lost.push(index);
    }
    if (lost.length) {
      forfeit(table,lost,'disconnect',players);
    }
    paused=table.seats.some((place,index)=>place.offlineSince!==null&&!done(table,index));
    if(table.phase==='playing'&&chessGames.has(table.game)) {
      // ICE can recover without closing a room connection. Freeze time during the interruption.
      const connectionInterrupted=table.seats.some(place=>findPlayer(players,place)?.chessConnectionInterrupted);
      gameDeadline=refreshChessClock(table,players,now,paused||connectionInterrupted,restoring);
    }
    if(table.phase==='playing'&&game.tick) {
      gameDeadline=game.tick(table.match,now,paused);
      const outcome=game.outcome(table.match);
      if(outcome) {
        finish(table,outcome,players);
      }
    }
  }
  if(table.phase==='playing'){
    const mahjongDeadline=mahjongGames.has(table.game)?advanceMahjongClock(table,now,paused,restoring):null;
    const next=mahjongDeadline===now?null:advanceClock(table,now,paused,restoring);
    const outcome=engine(table).outcome(table.match);
    if(outcome)finish(table,outcome,players);
    for(const until of [mahjongDeadline,next]) if(until!==null) gameDeadline=gameDeadline===null?until:Math.min(gameDeadline,until);
  }
  if (table.phase!=='playing') assignWaitingSeats(table,withComputers(players.filter(p=>!p.computer),table));
  if (JSON.stringify(table) !== JSON.stringify(current)) {
    table.revision++;
    saveTable(room,table);
  }
  if (table.phase !== 'playing') return null;
  const deadlines = table.seats.flatMap((place,index) => place.offlineSince===null||table.withdrawn?.includes(index)
    ? [] : [place.offlineSince + disconnectGraceMs]);
  if(gameDeadline!==null) deadlines.push(gameDeadline);
  return deadlines.length ? Math.min(...deadlines) : null;
}

export function changeGameTable(room, players, actorId, request, now=Date.now()) {
  const actor = players.find(player => player.id === actorId && player.online);
  if (!actor || room.state.phase === 'ended') throw Error('请先连接联机房间');
  const isHost = actor.seat === 0;
  const current = room.state.gameTable ?? null;
  // Players may answer one shared decision window without waiting for each other's revisions.
  const sameWindow=current?.phase==='playing'&&request.action==='play'&&request.round===current.round
    &&request.window===current.match.window&&games[current.game].concurrent?.(current.match)
    &&Number.isInteger(request.revision)&&request.revision>0&&request.revision<current.revision;
  // Preparing in the same seating round only changes the requesting player's seat.
  const sharedReady=current?.phase==='seating'&&request.action==='ready'&&typeof request.ready==='boolean'
    ||current?.phase==='finished'&&request.action==='replay';
  const sameReady=sharedReady&&request.round===current.round
    &&Number.isInteger(request.revision)&&request.revision>0&&request.revision<=current.revision;
  if (request.tableId !== (current?.id ?? null) || request.revision !== (current?.revision ?? 0)&&!sameWindow&&!sameReady) {
    throw Error('桌局已更新，请重试');
  }
  if (request.action === 'open') {
    if (!isHost || current) throw Error('当前不能开桌');
    if (!isGameAvailable(request.game)) throw Error('这个游戏还未开放');
    const game = games[request.game];
    const stake=stakeSettings(game.id,request,room.state.rpMoney?.currency);
    if(request.aiFill===true&&stake)throw Error('AI 练习桌使用游戏积分');
    const table={
      id: crypto.randomUUID(), revision: 1, game: game.id, aiFill:request.aiFill===true, arena:false,
      phase:'seating', seats:[], queue:[], round:0, participants:[], match:null, result:null,
      settings:game.settings?.(request),stake,
    };
    assignWaitingSeats(table,withComputers(players,table));
    saveTable(room,table);
    return;
  }
  if (!current || !Object.hasOwn(games, current.game)) throw Error('棋桌尚未开放');
  if (['start','replay'].includes(request.action)&&!isGameAvailable(current.game)) throw Error('这个游戏暂停开放，请收桌后选择其他游戏');
  const table = structuredClone(current);
  if(request.action==='replay'&&table.left?.includes(ownerOf(actor))){
    table.left=table.left.filter(id=>id!==ownerOf(actor));
    assignWaitingSeats(table,withComputers(players,table));
  }
  const realPlayers=players;
  players=withComputers(players,table);
  const game = engine(table);
  let starting=false;
  const seatIndex = table.seats.findIndex(place => owns(place, actor));
  const playing = table.phase === 'playing';
  switch (request.action) {
    case 'close':
      if (!isHost || playing) throw Error('请在本局结束后收桌');
      room.replaceGameTable(null);
      return;
    case 'arena':
      if(!isHost||!onlineSpectators(table,players).length) throw Error('有在线观众时，房主可以切换擂台模式');
      table.arena=request.enabled===true;
      break;
    case 'leave-seat':
      if (playing||isHost) throw Error('当前不能离桌');
      table.left=[...new Set([...(table.left??[]),ownerOf(actor)])];
      players=withComputers(realPlayers,table);
      break;
    case 'replay':
    case 'ready':
      if (playing || seatIndex < 0) throw Error('请先在桌边入座');
      if(request.action==='replay'&&table.phase!=='finished')throw Error('本局尚未结算');
      if (table.stake&&(request.ready===true||request.action==='replay')) {
        if (request.acceptStake!==true) throw Error('请先确认本桌的押注与最高赔付');
        const {reason}=stakeQuote(room.state,actorId,table.stake);
        if (reason) throw Error(reason);
      }
      table.seats[seatIndex].ready = request.action==='replay'||request.ready===true;
      if(request.action!=='replay'||!table.seats.every(place=>place?.ready&&findPlayer(players,place)?.online))break;
      // The final ready vote starts the rematch in this same host transaction.
    case 'start':
      if ((!isHost&&request.action!=='replay') || playing || table.seats.length<games[table.game].minPlayers ||
          table.seats.length>games[table.game].maxPlayers || !table.seats.every(place => place?.ready && findPlayer(players, place)?.online)) {
        throw Error('所有桌位的玩家入座并准备后才能开始');
      }
      starting=true;
      table.phase = 'playing';
      table.round++;
      table.participants = table.seats.map(place => {
        const player = findPlayer(players, place);
        return {id: player.id, name: player.name};
      });
      const owners = table.seats.map(place=>place.owner);
      table.clock=null;
      if(chessGames.has(table.game)) table.chessClock=makeChessClock(now);
      if(mahjongGames.has(table.game)) table.mahjongClock=null;
      table.match = games[table.game].start(table.seats.length,table.round,{
        previous:table.match,previousPlayers:table.roundOwners,players:owners,settings:table.settings,
      });
      table.roundOwners=owners;
      table.result = null;
      table.stakeSettlement=null;
      table.withdrawn=[];
      if (game.outcome(table.match)) finish(table,game.outcome(table.match),players);
      break;
    case 'play': {
      if (!playing || seatIndex < 0 || done(table,seatIndex)
        || table.seats.some((place,index)=>place.offlineSince!==null&&!done(table,index))) throw Error('当前不能出手');
      if(chessGames.has(table.game)) {
        const clock=table.chessClock??=makeChessClock(now);
        const turn=chessSeat(table.match);
        if(clock.freeUntil===null) throw Error('请等棋友重新连接');
        if(now>=chessDeadline(clock,turn)) {
          forfeit(table,[turn],'timeout',players);
          break;
        }
        table.match=game.play(table.match,seatIndex,request);
        spendChessBank(clock,turn,now);
        clock.freeUntil=now+chessMoveMs;
      } else table.match = game.play(table.match, seatIndex, request,now);
      const outcome = game.outcome(table.match);
      if (outcome) finish(table, outcome, players);
      break;
    }
    case 'resign':
      if (!playing || seatIndex < 0 || done(table,seatIndex)) throw Error('当前不能认输');
      if (table.game==='jieqi'&&(table.match.ply<14||table.match.turn!==(seatIndex===0?'r':'b')))
        throw Error('揭棋满七回合后，轮到自己才能认输');
      forfeit(table,[seatIndex],'resigned',players);
      break;
    case 'draw':
      if (!playing || seatIndex < 0 || !['xiangqi','jieqi'].includes(table.game)) throw Error('当前不能提和');
      if (table.game==='jieqi'&&(table.match.ply<14||table.match.turn!==(seatIndex===0?'r':'b')))
        throw Error('揭棋满七回合后，轮到自己才能提和');
      if (table.chessClock?.freeUntil===null||table.seats.some(place => place.offlineSince !== null)) throw Error('请等棋友重新连接');
      if (table.match.drawOffer === (seatIndex === 0 ? 'b' : 'r')) {
        finish(table, {winners: [], losers: [], reason: 'agreed'}, players);
      } else if (table.match.drawOffer === null) {
        table.match.drawOffer = seatIndex === 0 ? 'r' : 'b';
      } else {
        throw Error('已经发出和棋请求');
      }
      break;
    default:
      throw Error('不支持的桌局操作');
  }
  if (table.phase!=='playing') assignWaitingSeats(table,players);
  table.revision++;
  saveTable(room,table,{start:starting});
}

export function gameTableView(room, players, viewerId) {
  const table = room.state.gameTable;
  if (!table || room.state.phase === 'ended') return null;
  const connectedViewer = players.some(player=>player.id===viewerId&&player.online);
  players=withComputers(players,table);
  const viewer = players.find(player => player.id === viewerId);
  const showPlace = place => {
    if (!place) return null;
    const player = findPlayer(players, place);
    return {
      id: place.id, name: player?.name ?? '已离开', online: !!player?.online&&!player.chessConnectionInterrupted,
      ready: place.ready, offlineUntil: place.offlineSince === null ? null : place.offlineSince + disconnectGraceMs,
    };
  };
  const mySeat = viewer ? table.seats.findIndex(place => owns(place, viewer)) : -1;
  // 21 点 players can still inspect their own hand in the result, even after arena rotation.
  const viewSeat=table.phase==='playing'?mySeat:
    table.game==='blackjack'&&table.phase==='finished'&&viewer?table.roundOwners?.indexOf(ownerOf(viewer))??-1:-1;
  const spectators=onlineSpectators(table,players);
  const delta=table.stakeSettlement?.entries.find(entry=>entry.id===viewerId)?.delta??null;
  const stake=table.stake&&{
    ...table.stake,mine:mySeat>=0||delta!==null?stakeQuote(room.state,viewerId,table.stake):null,
    locked:table.phase==='playing'&&mySeat>=0?table.stakeLock?.max??0:0,
    delta,
  };
  return {
    id: table.id, revision: table.revision,
    turnDeadline:table.phase==='playing'?(mahjongGames.has(table.game)?table.mahjongClock?.until:table.clock?.until):null,
    ...(table.phase==='playing'&&table.chessClock?{chessClock:table.chessClock}:{}),
    game: table.game, arena: table.arena, aiFill:table.aiFill===true, phase: table.phase, round: table.round, settings:table.settings,
    seats: table.seats.map(showPlace), spectators:spectators.map(showPlace), participants: table.participants,
    waiting:mySeat<0&&!!viewer?.online&&!spectators.some(place=>owns(place,viewer)),
    withdrawn:table.withdrawn??[],
    result: table.result, mySeat,stake,
    canReplay:isGameAvailable(table.game)&&table.phase==='finished'&&connectedViewer&&(mySeat>=0||!viewer&&table.seats.some(place=>!place||place.computer)),
    // After arena rotation a new occupant must not inherit the previous hand.
    match: table.match && engine(table).view(table.match, viewSeat),
  };
}
