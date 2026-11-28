import {randomBelow,shuffle} from './cards.mjs';
import {removeTiles,sortedTiles,tileCounts,tileRank,tileWall} from './mahjong-shapes.mjs';
import {dragon,east,isClosed,keepsRiichiShape,riichiWaits,roundedPayment,scoreRiichi} from './riichi-score.mjs';

const seats=[0,1,2,3];
const rows=fn=>seats.map(fn);
const next=seat=>(seat+1)%4;
const otherSeats=seat=>[1,2,3].map(offset=>(seat+offset)%4);
const wind=(match,seat)=>east+(seat+4-match.dealer)%4;
const initialPoints=30000;
const claimMs=15000;
const newPhase=(match,phase,turn=-1)=>{
  match.phase=phase;
  match.turn=turn;
  match.window++;
};

function dealHand(match,deck=shuffle(tileWall(34))) {
  match.hands=rows(seat=>deck.slice(seat*13,seat*13+13));
  match.hands[match.dealer].push(deck[52]);
  Object.assign(match,{
    live:deck.slice(53,122),dead:deck.slice(122),drawn:deck[52],rinshan:false,
    melds:rows(()=>[]),rivers:rows(()=>[]),past:rows(()=>[]),draws:rows(seat=>seat===match.dealer?1:0),
    riichi:rows(()=>0),reachMarks:rows(()=>null),ippatsu:rows(()=>false),temp:rows(()=>false),
    early:true,kans:0,pao:rows(()=>({})),banned:[],pending:null,handResult:null,
    confirmed:rows(()=>false),nextHand:null,last:null,startPoints:[...match.points],
  });
  newPhase(match,'discard',match.dealer);
}

export function startRiichi({deck,dealer=randomBelow(4)}={}) {
  const match={dealer,kyoku:1,honba:0,window:0,ply:0,points:rows(()=>initialPoints),pool:[],outcome:null};
  dealHand(match,deck);
  return match;
}

const indicators=match=>match.dead.slice(4,5+match.kans);
const uraIndicators=match=>match.dead.slice(9,10+match.kans);
const canKan=match=>match.live.length>0&&match.kans<4;
const waitsFor=(match,seat)=>riichiWaits(match.hands[seat],match.melds[seat]);

function winScore(match,seat,tile,{self=false,rob=false}={}) {
  const reach=match.riichi[seat];
  const rinshan=self&&match.rinshan;
  return scoreRiichi(self?match.hands[seat]:[...match.hands[seat],tile],match.melds[seat],{
    tile,wind:wind(match,seat),self,rob,rinshan,reach,ippatsu:match.ippatsu[seat],
    last:!rob&&!match.live.length,
    indicators:indicators(match),ura:reach?uraIndicators(match):[],
    firstDraw:match.early&&match.draws[seat]===(self?1:0)&&!match.past[seat].length,
  });
}

function optionsFor(match,seat) {
  if (match.phase==='between') return match.confirmed[seat]?[]:[{kind:'continue'}];
  if (match.phase==='claim') return match.pending.replies[seat]?[]:match.pending.options[seat];
  if (match.phase!=='discard'||match.turn!==seat) return [];
  const hand=match.hands[seat],melds=match.melds[seat],drawn=match.drawn;
  const reach=match.riichi[seat];
  const choices=[...new Set(hand)].filter(tile=>!match.banned.includes(tile));
  const options=[{kind:'discard',tiles:reach?[drawn]:choices}];
  if (drawn===null) return options;
  if (winScore(match,seat,drawn,{self:true})) options.push({kind:'tsumo'});
  if (!reach&&match.live.length&&isClosed(melds)) {
    const legal=choices.filter(tile=>riichiWaits(removeTiles(hand,[tile]),melds).length);
    if (legal.length) options.push({kind:'riichi',tiles:legal});
  }
  if (!canKan(match)) return options;
  tileCounts(hand).forEach((count,tile)=>{
    if (count===4&&(!reach||drawn===tile&&keepsRiichiShape(hand,melds,tile))) options.push({kind:'closed',tile});
  });
  if (!reach) for (const meld of melds) {
    if (meld.kind==='pon'&&hand.includes(meld.tile)) options.push({kind:'upgrade',tile:meld.tile});
  }
  return options;
}

function draw(match,seat,rinshan=false) {
  const tile=rinshan?match.dead[match.kans-1]:match.live.shift();
  match.hands[seat].push(tile);
  match.drawn=tile;
  if (!match.riichi[seat]) match.temp[seat]=false;
  match.rinshan=rinshan;
  match.banned=[];
  match.draws[seat]++;
  newPhase(match,'discard',seat);
}

function pay(match,from,to,amount) {
  if (from===to) return;
  match.points[from]-=amount;
  match.points[to]+=amount;
}

function refundPool(match) {
  for (const seat of match.pool) match.points[seat]+=1000;
  match.pool=[];
}

function finish(match,reason,withdrawn=[]) {
  refundPool(match);
  const active=seats.filter(seat=>!withdrawn.includes(seat));
  const top=Math.max(...active.map(seat=>match.points[seat]));
  const bottom=Math.min(...active.map(seat=>match.points[seat]));
  match.outcome={reason,balances:[...match.points],points:match.points.map(points=>points-initialPoints),
    winners:active.filter(seat=>match.points[seat]===top&&(bottom<top||withdrawn.length>0)),
    losers:withdrawn.length?withdrawn:active.filter(seat=>match.points[seat]===bottom&&bottom<top)};
  newPhase(match,'finished');
}

function finishHand(match,keepDealer,result) {
  match.handResult={...result,delta:rows(seat=>match.points[seat]-match.startPoints[seat])};
  match.pending=null;
  if (match.kyoku===4&&!keepDealer) return finish(match,'riichi-east');
  match.nextHand={
    dealer:keepDealer?match.dealer:next(match.dealer),kyoku:match.kyoku+(keepDealer?0:1),
    honba:keepDealer||result.kind==='draw'?match.honba+1:0,
  };
  newPhase(match,'between');
}

function drawEnd(match) {
  const tenpai=rows(seat=>waitsFor(match,seat).length>0);
  const count=tenpai.filter(Boolean).length;
  if (count&&count<4) {
    for (const seat of seats) match.points[seat]+=tenpai[seat]?3000/count:-3000/(4-count);
  }
  finishHand(match,tenpai[match.dealer],{kind:'draw',tenpai});
}

function payWin(match,seat,source,score) {
  const self=seat===source;
  const dealer=seat===match.dealer;
  const ron=base=>roundedPayment(base*(dealer?6:4));
  const ordinary=base=>{
    if (self) for (const other of otherSeats(seat)) {
      pay(match,other,seat,roundedPayment(base*(dealer||other===match.dealer?2:1)));
    }
    else pay(match,source,seat,ron(base));
  };
  let honorLiability=null;
  if (!score.yakuman) ordinary(score.base);
  else for (const {key} of score.tags) {
    const liable=match.pao[seat][key];
    if (liable==null) ordinary(8000);
    else if (self) {
      pay(match,liable,seat,ron(8000));
      if (score.yakuman===1) honorLiability=liable;
    } else {
      pay(match,liable,seat,ron(8000)/2);
      pay(match,source,seat,ron(8000)/2);
    }
  }
  if (!self||honorLiability!==null) pay(match,honorLiability??source,seat,match.honba*300);
  else for (const other of otherSeats(seat)) pay(match,other,seat,match.honba*100);
  match.points[seat]+=match.pool.length*1000;
  match.pool=[];
}

function win(match,seat,source,tile,score) {
  const ura=match.riichi[seat]?uraIndicators(match):[];
  payWin(match,seat,source,score);
  match.last={seat,kind:'hu',tile};
  finishHand(match,seat===match.dealer,{kind:'win',seat,source,tile,score,ura});
}

function openCall(match,seat,meld) {
  match.melds[seat].push(meld);
  if (meld.kind==='chi') return;
  const groups=match.melds[seat].filter(group=>group.kind!=='chi');
  const {tile,source}=meld;
  if (dragon(tile)&&groups.filter(group=>dragon(group.tile)).length===3) match.pao[seat].daisangen=source;
  if (tile>=east&&!dragon(tile)&&groups.filter(group=>group.tile>=east&&!dragon(group.tile)).length===4)
    match.pao[seat].daisuushii=source;
  if (meld.kind==='open'&&groups.filter(group=>group.kind!=='pon').length===4) match.pao[seat].suukantsu=source;
}

function kan(match,seat,tile,kind,source=seat) {
  if (kind==='upgrade') {
    const meld=match.melds[seat].find(group=>group.kind==='pon'&&group.tile===tile);
    meld.kind='upgrade';
    meld.tiles.push(tile);
    match.hands[seat]=removeTiles(match.hands[seat],[tile]);
  } else {
    const meld={kind,tile,source,tiles:Array(4).fill(tile)};
    if (kind==='open') openCall(match,seat,meld);
    else match.melds[seat].push(meld);
    match.hands[seat]=removeTiles(match.hands[seat],Array(kind==='open'?3:4).fill(tile));
  }
  match.early=false;
  match.ippatsu.fill(false);
  match.kans++;
  match.live.pop();
  match.last={seat,kind,tile};
  draw(match,seat,true);
}

function prohibited(option,called) {
  if (option.kind!=='chi') return [called];
  const start=option.tile;
  const exchanged=called===start&&tileRank(start)<7?called+3:
    called===start+2&&tileRank(start)>1?start-1:null;
  return exchanged===null?[called]:[called,exchanged];
}

function callChoices(match,seat,source,tile) {
  if (!match.live.length||match.riichi[seat]) return [];
  const hand=match.hands[seat], counts=tileCounts(hand);
  const options=[];
  if (counts[tile]>=2&&hand.some(card=>card!==tile)) options.push({kind:'pon'});
  if (counts[tile]===3&&canKan(match)) options.push({kind:'open'});
  if (seat===next(source)&&tile<east) {
    for (const start of [tile-2,tile-1,tile]) {
      if (start<0||tileRank(tile)<tile-start+1||tileRank(start)>7) continue;
      const using=[start,start+1,start+2].filter(card=>card!==tile);
      const option={kind:'chi',tile:start,using};
      if (using.every(card=>counts[card])&&removeTiles(hand,using).some(card=>!prohibited(option,tile).includes(card)))
        options.push(option);
    }
  }
  return options;
}

function setRiichi(match,source,reach) {
  if (!reach) return;
  match.riichi[source]=reach;
  match.reachMarks[source]=match.rivers[source].length-1;
  match.ippatsu[source]=true;
  match.points[source]-=1000;
  match.pool.push(source);
}

function resolveClaims(match) {
  const p=match.pending;
  if (p.options.some((options,seat)=>options.length&&!p.replies[seat])) return;
  match.pending=null;
  const {tile,source,kind,reach}=p;
  const winner=otherSeats(source).find(seat=>p.replies[seat]?.kind==='ron');
  if (winner!==undefined) {
    if (kind==='upgrade') match.hands[source]=removeTiles(match.hands[source],[tile]);
    return win(match,winner,source,tile,winScore(match,winner,tile,{rob:kind==='upgrade'}));
  }
  for (const seat of otherSeats(source)) if (p.completed[seat]) match.temp[seat]=true;
  if (kind==='upgrade') return kan(match,source,tile,kind);
  setRiichi(match,source,reach);
  const caller=p.order.find(seat=>p.replies[seat].kind!=='pass');
  if (caller===undefined) return match.live.length?draw(match,next(source)):drawEnd(match);
  const option=p.replies[caller];
  if (match.reachMarks[source]===match.rivers[source].length-1) match.reachMarks[source]=-1;
  match.rivers[source].pop();
  if (option.kind==='open') return kan(match,caller,tile,'open',source);
  const using=option.kind==='chi'?option.using:[tile,tile];
  const meld={kind:option.kind,tile:option.tile??tile,source,claimed:tile,tiles:sortedTiles([...using,tile])};
  match.hands[caller]=removeTiles(match.hands[caller],using);
  openCall(match,caller,meld);
  match.early=false;
  match.ippatsu.fill(false);
  match.temp[caller]=false;
  match.banned=prohibited(option,tile);
  match.drawn=null;
  match.rinshan=false;
  match.last={kind:option.kind,seat:caller,tile};
  newPhase(match,'discard',caller);
}

function claim(match,source,tile,kind,now,reach=0) {
  const completed=rows(()=>false);
  const options=rows(seat=>{
    if (seat===source) return [];
    const waits=waitsFor(match,seat);
    completed[seat]=waits.includes(tile);
    const actions=kind==='discard'?callChoices(match,seat,source,tile):[];
    if (completed[seat]&&!match.temp[seat]&&!waits.some(winning=>match.past[seat].includes(winning))) {
      if (winScore(match,seat,tile,{rob:kind==='upgrade'})) actions.unshift({kind:'ron'});
    }
    return actions.length?[...actions,{kind:'pass'}]:[];
  });
  match.pending={source,tile,kind,reach,completed,options,replies:rows(()=>null),order:[],until:now+claimMs,remaining:null};
  newPhase(match,'claim');
  resolveClaims(match);
}

export function playRiichi(match,seat,request,now=Date.now()) {
  const {kind,tile}=request;
  const option=optionsFor(match,seat).find(action=>action.kind===kind&&(action.tile===undefined||action.tile===tile));
  if (!option||option.tiles&&!option.tiles.includes(tile)) throw Error('当前不能执行这项操作');
  if (match.phase==='claim') {
    match.pending.replies[seat]=option;
    match.pending.order.push(seat);
    resolveClaims(match);
  } else if (kind==='continue') {
    match.confirmed[seat]=true;
    if (match.confirmed.every(Boolean)) {
      Object.assign(match,match.nextHand);
      dealHand(match);
    }
  } else if (kind==='tsumo') {
    win(match,seat,seat,match.drawn,winScore(match,seat,match.drawn,{self:true}));
  } else if (kind==='closed') {
    kan(match,seat,tile,kind);
  } else if (kind==='upgrade') {
    claim(match,seat,tile,kind,now);
  } else {
    const reach=kind==='riichi'?(match.early&&!match.past[seat].length?2:1):0;
    match.hands[seat]=removeTiles(match.hands[seat],[tile]);
    if (match.reachMarks[seat]===-1) match.reachMarks[seat]=match.rivers[seat].length;
    match.rivers[seat].push(tile);
    match.past[seat].push(tile);
    match.ippatsu[seat]=false;
    match.last={kind,seat,tile};
    claim(match,seat,tile,'discard',now,reach);
  }
  match.ply++;
  return match;
}

function tick(match,now,paused) {
  const p=match.pending;
  if (!p) return null;
  if (paused) {
    p.remaining??=Math.max(0,p.until-now);
    return null;
  }
  if (p.remaining!==null) {
    p.until=now+p.remaining;
    p.remaining=null;
  }
  if (now<p.until) return p.until;
  for (const seat of seats) if (p.options[seat].length&&!p.replies[seat]) p.replies[seat]={kind:'pass'};
  resolveClaims(match);
  match.ply++;
  return null;
}

function handReveal(match) {
  const r=match.handResult;
  if (!r) return [];
  if (r.kind==='draw') return r.tenpai.flatMap((ready,seat)=>ready?[{seat,tiles:sortedTiles(match.hands[seat])}]:[]);
  const tiles=r.source===r.seat?removeTiles(match.hands[r.seat],[r.tile]):match.hands[r.seat];
  return [{seat:r.seat,tiles:sortedTiles(tiles),winning:r.tile}];
}

export const riichi=Object.freeze({
  id:'riichi',title:'日本麻将',minPlayers:4,maxPlayers:4,
  start:()=>startRiichi(),
  play:playRiichi,tick,
  withdraw(match,seats) {
    if (!match.handResult) {
      const current=match.riichi.filter(Boolean).length;
      match.points=[...match.startPoints];
      match.pool.splice(match.pool.length-current,current);
    }
    match.pending=null;
    finish(match,'riichi-retired',seats);
    return match;
  },
  outcome:match=>match.outcome,
  concurrent:match=>match.phase==='claim'||match.phase==='between',
  view(match,seat) {
    const visible=seat>=0&&match.phase!=='finished';
    const p=match.pending;
    const options=visible?optionsFor(match,seat):[];
    const hand=visible?sortedTiles(match.hands[seat]):[];
    const waits=!visible||match.phase==='between'?[]:match.turn!==seat?waitsFor(match,seat):
      match.riichi[seat]&&match.drawn!==null?riichiWaits(removeTiles(match.hands[seat],[match.drawn]),match.melds[seat]):[];
    return {
      family:'riichi',stage:match.phase,window:match.window,turn:match.turn,ply:match.ply,last:match.last,dealer:match.dealer,
      kyoku:match.kyoku,honba:match.honba,sticks:match.pool.length,points:match.points,wind:rows(index=>wind(match,index)),
      reach:match.riichi,reachMarks:match.reachMarks,indicators:indicators(match),
      furiten:visible&&(match.temp[seat]||waits.some(tile=>match.past[seat].includes(tile))),
      tilesLeft:match.live.length,hand,options,melds:rows(index=>match.melds[index].map(meld=>({
        kind:meld.kind,tiles:meld.kind==='closed'&&index!==seat?[null,meld.tile,meld.tile,null]:meld.tiles,
        ...(meld.kind==='closed'?{}:{source:meld.source,claimed:meld.claimed}),
      }))),
      rivers:match.rivers,counts:match.hands.map(tiles=>tiles.length),
      submitted:match.phase==='between'?match.confirmed:[],
      pending:p?{source:p.source,tile:p.tile,kind:p.kind,reach:p.reach>0,until:p.remaining===null?p.until:null}:null,
      drawn:visible&&match.phase==='discard'&&match.turn===seat?match.drawn:null,handResult:match.handResult,revealed:handReveal(match),
    };
  },
});
