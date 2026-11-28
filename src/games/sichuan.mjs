import {randomBelow, shuffle} from './cards.mjs';
import {removeTiles, sortedTiles, tileCounts, tileSuit, tileWall} from './mahjong-shapes.mjs';
import {fanLimit, sichuanScore, sichuanWaits} from './sichuan-score.mjs';

const seats=[0,1,2,3];
const rows=fn=>seats.map(fn);
const claimMs=15000;
const alive=(match,seat)=>!match.retired.includes(seat)&&!match.wins.some(win=>win.seat===seat);
const nextSeats=seat=>[1,2,3].map(offset=>(seat+offset)%4);
const missing=(match,seat)=>match.hands[seat].some(tile=>tileSuit(tile)===match.lack[seat]);
const setPhase=(match,phase,turn=-1)=>{
  match.phase=phase;
  match.turn=turn;
  match.window++;
};

export function startSichuan({wall=shuffle(tileWall(27)),dealer=0,exchange=false,direction=randomBelow(3)+1}={}) {
  const hands=rows(seat=>sortedTiles(wall.slice(seat*13,seat*13+13)));
  const drawn=wall[52];
  hands[dealer].push(drawn);
  return {
    hands,wall:wall.slice(53),melds:rows(()=>[]),rivers:rows(()=>[]),lack:rows(()=>null),exchange:rows(()=>null),
    direction,exchanged:false,dealer,turn:-1,phase:exchange?'exchange':'lack',window:1,ply:0,
    drawn,rinshan:false,points:rows(()=>0),passed:rows(()=>-1),wins:[],retired:[],pending:null,
    gangs:[],streak:[],drawResults:[],outcome:null,last:null,
  };
}

function transfer(match,from,to,amount) {
  match.points[from]-=amount;
  match.points[to]+=amount;
}

function ownOptions(match,seat) {
  if(!alive(match,seat)) return [];
  if(match.phase==='exchange') return match.exchange[seat]?[]:[{kind:'exchange'}];
  if(match.phase==='lack') return match.lack[seat]==null?[{kind:'lack'}]:[];
  if(match.phase==='claim') return match.pending.replies[seat]?[]:match.pending.options[seat];
  if(match.phase!=='discard'||match.turn!==seat) return [];
  const hand=match.hands[seat];
  const hasLack=missing(match,seat);
  const options=[{kind:'discard',tiles:[...new Set(hand.filter(tile=>!hasLack||tileSuit(tile)===match.lack[seat]))]}];
  if(hasLack||match.drawn===null) return options;
  const score=sichuanScore(hand,match.melds[seat],match.lack[seat],{
    self:true,rinshan:match.rinshan,last:!match.wall.length&&!match.rinshan,
  });
  if(score) options.push({kind:'hu',score});
  if(match.wall.length) {
    tileCounts(hand).forEach((count,tile)=>{if(count===4) options.push({kind:'closed',tile});});
    for(const meld of match.melds[seat]) {
      if(meld.kind==='pon'&&hand.includes(meld.tile)) options.push({kind:'upgrade',tile:meld.tile});
    }
  }
  return options;
}

function draw(match,seat,rinshan=false) {
  const tile=rinshan?match.wall.pop():match.wall.shift();
  match.hands[seat].push(tile);
  match.drawn=tile;
  match.rinshan=rinshan;
  match.passed[seat]=-1;
  setPhase(match,'discard',seat);
}

function finish(match,reason) {
  const first=match.wins[0];
  const nextDealer=first?.group.length>1 ? first.source : first?.seat??(match.dealer+1)%4;
  match.outcome={
    reason,points:[...match.points],nextDealer,dealerChange:nextDealer!==match.dealer,
    winners:seats.filter(seat=>match.points[seat]>0||(match.points[seat]===0&&match.wins.some(win=>win.seat===seat))),
    losers:seats.filter(seat=>match.points[seat]<0),
  };
  match.pending=null;
  setPhase(match,'finished');
}

function exhaustive(match) {
  const remaining=seats.filter(seat=>alive(match,seat));
  const waiting=remaining.map(seat=>{
    const pig=missing(match,seat);
    const waits=pig?[]:sichuanWaits(match.hands[seat],match.melds[seat],match.lack[seat]);
    return {seat,pig,points:Math.max(0,...waits.map(wait=>wait.points))};
  });
  for(const entry of waiting) {
    if(entry.pig) {
      for(const other of waiting) if(!other.pig) transfer(match,entry.seat,other.seat,2**fanLimit);
    } else if(!entry.points) {
      for(const other of waiting) if(other.points) transfer(match,entry.seat,other.seat,other.points);
    }
  }
  for(const gang of match.gangs) {
    if(gang.transferred||!waiting.some(entry=>entry.seat===gang.seat&&!entry.points)) continue;
    for(const payment of gang.payments) transfer(match,gang.seat,payment.from,payment.amount);
  }
  match.drawResults=waiting;
  finish(match,'sichuan-wall');
}

function advance(match,source) {
  match.streak=[];
  if(match.retired.length&&seats.filter(seat=>alive(match,seat)).length<2) finish(match,'sichuan-retired');
  else if(match.wins.length===3) finish(match,'sichuan-claim');
  else if(!match.wall.length) exhaustive(match);
  else draw(match,nextSeats(source).find(seat=>alive(match,seat)));
}

function kong(match,seat,kind,tile,source=seat) {
  const hand=match.hands[seat];
  let waived=false;
  if(kind==='upgrade') {
    match.hands[seat]=removeTiles(hand,[tile]);
    const meld=match.melds[seat].find(group=>group.kind==='pon'&&group.tile===tile);
    waived=meld.forgoUpgrade===true;
    meld.kind=kind;
    meld.tiles.push(tile);
  } else {
    match.hands[seat]=removeTiles(hand,Array(kind==='closed'?4:3).fill(tile));
    match.melds[seat].push({kind,tile,source,tiles:Array(4).fill(tile)});
  }
  const payers=waived?[]:kind==='open'?[source]:seats.filter(other=>other!==seat&&alive(match,other));
  const amount=kind==='upgrade'?1:2;
  const payments=payers.map(from=>({from,amount}));
  for(const payment of payments) transfer(match,payment.from,seat,payment.amount);
  match.streak.push(match.gangs.length);
  match.gangs.push({seat,payments,transferred:false});
  match.last={kind,seat,tile:kind==='closed'?null:tile};
  draw(match,seat,true);
}

function winByDiscard(match,pending,group) {
  const {source,tile,kind}=pending;
  if(kind==='upgrade') match.hands[source]=removeTiles(match.hands[source],[tile]);
  if(kind==='discard'&&match.streak.length) {
    let income=0;
    for(const index of match.streak) {
      const gang=match.gangs[index];
      gang.transferred=true;
      income+=gang.payments.reduce((sum,payment)=>sum+payment.amount,0);
    }
    for(const seat of group) transfer(match,source,seat,Math.ceil(income/group.length));
  }
  for(const seat of group) {
    const {score}=pending.options[seat].find(option=>option.kind==='hu');
    transfer(match,source,seat,score.points);
    match.wins.push({seat,source,tile,score,group});
  }
  match.last={kind:'hu',seat:group[0],tile};
  advance(match,source);
}

function resolveClaims(match) {
  const pending=match.pending;
  if(pending.options.some((options,seat)=>options.length&&!pending.replies[seat]&&alive(match,seat))) return;
  match.pending=null;
  const {source,tile,kind,replies}=pending;
  const priority=nextSeats(source).filter(seat=>alive(match,seat));
  const winners=priority.filter(seat=>replies[seat]==='hu');
  if(winners.length) return winByDiscard(match,pending,winners);
  if(kind==='upgrade') {
    if(alive(match,source)) return kong(match,source,kind,tile);
    return advance(match,source);
  }
  const seat=priority.find(index=>replies[index]==='pon'||replies[index]==='open');
  if(seat===undefined) return advance(match,source);
  match.rivers[source].pop();
  match.streak=[];
  if(replies[seat]==='open') return kong(match,seat,'open',tile,source);
  const forgoUpgrade=pending.options[seat].some(option=>option.kind==='open');
  match.hands[seat]=removeTiles(match.hands[seat],[tile,tile]);
  match.melds[seat].push({kind:'pon',tile,source,tiles:[tile,tile,tile],forgoUpgrade});
  match.drawn=null;
  match.rinshan=false;
  match.last={kind:'pon',seat,tile};
  setPhase(match,'discard',seat);
}

function offerClaims(match,source,tile,kind,now) {
  const options=rows(seat=>{
    if(seat===source||!alive(match,seat)||missing(match,seat)||tileSuit(tile)===match.lack[seat]) return [];
    const options=[];
    const score=sichuanScore([...match.hands[seat],tile],match.melds[seat],match.lack[seat],{
      rob:kind==='upgrade',discardKong:kind==='discard'&&match.streak.length>0,
      last:kind==='discard'&&!match.wall.length&&!match.rinshan,
    });
    if(score&&score.fan>match.passed[seat]) options.push({kind:'hu',score});
    const copies=match.hands[seat].filter(card=>card===tile).length;
    if(kind==='discard'&&match.wall.length) {
      if(copies>=2) options.push({kind:'pon'});
      if(copies===3) options.push({kind:'open'});
    }
    return options.length?[...options,{kind:'pass'}]:[];
  });
  match.pending={source,tile,kind,options,replies:rows(()=>null),until:now+claimMs,remaining:null};
  setPhase(match,'claim');
  resolveClaims(match);
}

function reply(match,seat,kind) {
  const passed=match.pending.options[seat].find(option=>option.kind==='hu');
  if(passed&&kind!=='hu') match.passed[seat]=Math.max(match.passed[seat],passed.score.fan);
  match.pending.replies[seat]=kind;
}

export function playSichuan(match,seat,move,now=Date.now()) {
  const options=ownOptions(match,seat);
  const option=options.find(entry=>entry.kind===move.kind&&(entry.tile===undefined||entry.tile===move.tile));
  if(!option) throw Error('当前不能执行这项操作');
  if(match.phase==='claim') {
    reply(match,seat,move.kind);
    resolveClaims(match);
  } else if(move.kind==='exchange') {
    const chosen=move.tiles;
    if(!Array.isArray(chosen)||chosen.length!==3||
      !chosen.every(tile=>Number.isInteger(tile)&&tile>=0&&tile<27&&tileSuit(tile)===tileSuit(chosen[0]))) {
      throw Error('请选择三张同花色的牌');
    }
    removeTiles(match.hands[seat],chosen);
    match.exchange[seat]=chosen;
    if(match.exchange.every(Boolean)) {
      match.hands=rows(index=>sortedTiles([
        ...removeTiles(match.hands[index],match.exchange[index]),
        ...match.exchange[(index+4-match.direction)%4],
      ]));
      match.exchanged=true;
      match.drawn=match.hands[match.dealer].at(-1);
      setPhase(match,'lack');
    }
  } else if(move.kind==='lack') {
    if(![0,1,2].includes(move.suit)) throw Error('请选择定缺花色');
    match.lack[seat]=move.suit;
    if(match.lack.every(suit=>suit!==null)) setPhase(match,'discard',match.dealer);
  } else if(move.kind==='hu') {
    for(const other of seats) if(other!==seat&&alive(match,other)) transfer(match,other,seat,option.score.points);
    match.wins.push({seat,source:seat,tile:match.drawn,score:option.score,group:[seat]});
    match.last={kind:'hu',seat,tile:match.drawn};
    advance(match,seat);
  } else if(move.kind==='closed') {
    kong(match,seat,'closed',move.tile);
  } else if(move.kind==='upgrade') {
    offerClaims(match,seat,move.tile,'upgrade',now);
  } else {
    if(!option.tiles.includes(move.tile)) throw Error('请先打完定缺花色');
    match.hands[seat]=removeTiles(match.hands[seat],[move.tile]);
    match.rivers[seat].push(move.tile);
    match.last={kind:'discard',seat,tile:move.tile};
    offerClaims(match,seat,move.tile,'discard',now);
  }
  match.ply++;
  return match;
}

function withdraw(match,leaving) {
  const retired=leaving.filter(seat=>alive(match,seat));
  if(!retired.length) return match;
  match.retired.push(...retired);
  if(['exchange','lack'].includes(match.phase)) {
    finish(match,'sichuan-retired');
    return match;
  }
  for(const seat of retired) {
    for(const other of seats) if(alive(match,other)) transfer(match,seat,other,2**fanLimit);
  }
  if(seats.filter(seat=>alive(match,seat)).length<2) finish(match,'sichuan-retired');
  else if(match.pending) resolveClaims(match);
  else if(retired.includes(match.turn)) advance(match,match.turn);
  match.ply++;
  return match;
}

function tick(match,now,paused) {
  const p=match.pending;
  if(!p) return null;
  if(paused) {
    if(p.remaining===null) p.remaining=Math.max(0,p.until-now);
    return null;
  }
  if(p.remaining!==null) {
    p.until=now+p.remaining;
    p.remaining=null;
  }
  if(now<p.until) return p.until;
  for(const seat of seats) if(p.options[seat].length&&!p.replies[seat]) reply(match,seat,'pass');
  resolveClaims(match);
  match.ply++;
  return null;
}

export const sichuan=Object.freeze({
  id:'sichuan',title:'四川麻将',minPlayers:4,maxPlayers:4,
  settings:request=>({exchange:request.exchange===true}),
  start(_count,round,{previous,previousPlayers,players,settings}={}) {
    const owner=previousPlayers?.[previous?.outcome?.nextDealer];
    const seat=owner==null?-1:players.indexOf(owner);
    return startSichuan({dealer:seat>=0?seat:(round-1)%4,exchange:settings?.exchange});
  },
  play:playSichuan,withdraw,tick,outcome:match=>match.outcome,
  playerDone:(match,seat)=>!alive(match,seat),
  concurrent:match=>['exchange','lack','claim'].includes(match.phase),
  view(match,seat) {
    const p=match.pending;
    const selecting=match.phase==='exchange'||match.phase==='lack';
    const defined=match.lack.every(suit=>suit!==null);
    return {
      family:'sichuan',stage:match.phase,window:match.window,turn:match.turn,ply:match.ply,
      last:match.last,dealer:match.dealer,tilesLeft:match.wall.length,points:match.points,
      melds:rows(index=>match.melds[index].map(meld=>meld.kind==='closed'&&index!==seat
        ? {kind:'closed',tiles:[null,null,null,null]}:{kind:meld.kind,tile:meld.tile,source:meld.source,tiles:meld.tiles})),
      rivers:match.rivers,counts:match.hands.map(hand=>hand.length),
      lack:defined?match.lack:rows(()=>null),choice:seat>=0?match.lack[seat]:null,
      submitted:selecting?rows(index=>(match.phase==='exchange'?match.exchange[index]:match.lack[index])!==null):[],
      direction:match.exchanged?match.direction:null,
      pending:p?{source:p.source,tile:p.tile,kind:p.kind,until:p.remaining===null?p.until:null}:null,
      drawn:match.phase==='discard'&&match.turn===seat?match.drawn:null,
      hand:seat>=0?sortedTiles(match.hands[seat]):[],options:seat>=0?ownOptions(match,seat):[],
      wins:match.wins,retired:match.retired,drawResults:match.drawResults,
    };
  },
});
