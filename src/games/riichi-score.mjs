import {sevenPairs, standardShapes, tileCounts, tileRank, tileSuit} from './mahjong-shapes.mjs';

export const east = 27;
export const dragon = tile => tile>=31;
const honor = tile => tile>=east;
const terminal = tile => !honor(tile)&&(tileRank(tile)===1||tileRank(tile)===9);
const outside = tile => terminal(tile)||honor(tile);
const orphanTiles = [0,8,9,17,18,26,27,28,29,30,31,32,33];
const greenTiles = [19,20,21,23,25,32];
export const isClosed = melds => melds.every(meld=>meld.kind==='closed');

export function doraTile(indicator) {
  if (indicator<east) return tileSuit(indicator)*9+tileRank(indicator)%9;
  if (indicator<31) return east+(indicator-east+1)%4;
  return 31+(indicator-31+1)%3;
}

function thirteenOrphans(hand, counts) {
  return hand.length===14&&hand.every(outside)&&orphanTiles.every(tile=>counts[tile]>0);
}

export function riichiWaits(hand,melds) {
  const counts=tileCounts([...hand,...melds.flatMap(meld=>meld.tiles)]);
  return counts.flatMap((count,tile)=>{
    if (count===4) return [];
    const candidate=[...hand,tile];
    if (standardShapes(candidate,melds.length).next().value||
      !melds.length&&(sevenPairs(candidate)||thirteenOrphans(candidate,tileCounts(candidate)))) return [tile];
    return [];
  });
}

function signature(shape) {
  return shape.pair+':'+shape.melds.map(meld=>meld.kind+meld.tile).sort().join(',');
}

export function keepsRiichiShape(hand,melds,tile) {
  const locked=[...hand];
  locked.splice(locked.indexOf(tile),1);
  const reduced=hand.filter(card=>card!==tile);
  const nextMelds=[...melds,{kind:'closed',tile,tiles:[tile,tile,tile,tile]}];
  const waits=riichiWaits(locked,melds);
  if (waits.join(',')!==riichiWaits(reduced,nextMelds).join(',')) return false;
  for (const wait of waits) {
    const former=[...locked,wait];
    if (!melds.length&&(sevenPairs(former)||thirteenOrphans(former,tileCounts(former)))) return false;
    const before=[...standardShapes(former,melds.length)];
    const after=new Set([...standardShapes([...reduced,wait],nextMelds.length)].map(signature));
    for (const shape of before) {
      const index=shape.melds.findIndex(meld=>meld.kind==='triplet'&&meld.tile===tile);
      if (index<0) return false;
      shape.melds.splice(index,1);
      if (!after.has(signature(shape))) return false;
    }
  }
  return waits.length>0;
}

export const roundedPayment = value => Math.ceil(value/100)*100;

function limits(han,fu) {
  if (han>=13) return {base:8000,limit:'four-baiman'};
  if (han>=11) return {base:6000,limit:'sanbaiman'};
  if (han>=8) return {base:4000,limit:'baiman'};
  if (han>=6) return {base:3000,limit:'haneman'};
  const raw=fu*2**(han+2);
  if (han>=5||raw>=1920) return {base:2000,limit:'mangan'};
  return {base:raw,limit:null};
}

function result(tags,fu,opts,counted=false) {
  const total=tags.reduce((sum,tag)=>sum+tag.han,0);
  const hand=counted?{base:8000*tags.length,limit:'yakuman'}:limits(total,fu);
  const {base}=hand;
  const dealer=opts.wind===east;
  const value=opts.self
    ? roundedPayment(base*2)*(dealer?3:1)+(dealer?0:2*roundedPayment(base))
    : roundedPayment(base*(dealer?6:4));
  return {...hand,han:counted?0:total,fu:counted?0:fu,value,tags,yakuman:counted?tags.length:0};
}

const add=(tags,condition,key,han)=>{if (condition) tags.push({key,han});};

function waitType(group,tile) {
  if (!group) return 'pair';
  if (group.kind!=='sequence') return 'triplet';
  if (tile===group.tile+1) return 'inner';
  if (tileRank(group.tile)===1&&tile===group.tile+2||
    tileRank(group.tile)===7&&tile===group.tile) return 'edge';
  return 'side';
}

function scoreShape(data,shape,winning) {
  const {opts,hand,melds,closed,all,counts,orphans,pairs}=data;
  const honorValue=tile=>dragon(tile)||tile===opts.wind||tile===opts.roundWind;
  const groups=[
    ...(shape?.melds??[]).map((group,i)=>({...group,open:!opts.self&&i===winning})),
    ...melds.map(meld=>({kind:meld.kind==='chi'?'sequence':meld.kind==='pon'?'triplet':'quad',
      tile:meld.tile,open:meld.kind!=='closed'})),
  ];
  const pair=shape?.pair;
  const shapePairs=!shape&&pairs&&!orphans;
  const sequences=groups.filter(group=>group.kind==='sequence').map(group=>group.tile);
  const sets=groups.filter(group=>group.kind!=='sequence');
  const concealed=sets.filter(group=>!group.open).length;
  const quads=sets.filter(group=>group.kind==='quad').length;
  const dragons=sets.filter(group=>dragon(group.tile)).length;
  const winds=sets.filter(group=>group.tile>=east&&group.tile<31).length;
  const wait=shape?waitType(shape.melds[winning],opts.tile):null;
  const pureSuits=new Set(all.filter(tile=>!honor(tile)).map(tileSuit));
  const hasHonor=all.some(honor);
  const pure=pureSuits.size===1&&!hasHonor;

  const yakuman=[];
  add(yakuman,opts.firstDraw&&opts.self,opts.wind===east?'tenhou':'chiihou',0);
  add(yakuman,orphans,'kokushi',0);
  add(yakuman,closed&&pure&&!melds.length&&counts[tileSuit(hand[0])*9]>=3
    &&counts[tileSuit(hand[0])*9+8]>=3&&counts.slice(tileSuit(hand[0])*9,tileSuit(hand[0])*9+9).every(Boolean),'chuuren',0);
  add(yakuman,all.every(tile=>greenTiles.includes(tile)),'ryuuiisou',0);
  add(yakuman,concealed===4,'suuankou',0);
  add(yakuman,quads===4,'suukantsu',0);
  add(yakuman,all.every(terminal),'chinroutou',0);
  add(yakuman,all.every(honor),'tsuuiisou',0);
  add(yakuman,dragons===3,'daisangen',0);
  add(yakuman,winds===3&&pair>=east&&pair<31,'shousuushii',0);
  add(yakuman,winds===4,'daisuushii',0);
  if (yakuman.length) return result(yakuman,0,opts,true);

  const tags=[];
  const pinfu=closed&&sequences.length===4&&!honorValue(pair)&&wait==='side';
  const twin=sequences.reduce((sum,tile,i)=>sum+(sequences.indexOf(tile)===i
    ?Math.floor(sequences.filter(start=>start===tile).length/2):0),0);
  const hasEnd=group=>group.kind==='sequence'?tileRank(group.tile)===1||tileRank(group.tile)===7:outside(group.tile);
  add(tags,opts.reach,opts.reach===2?'double-riichi':'riichi',opts.reach);
  add(tags,opts.ippatsu,'ippatsu',1);
  add(tags,closed&&opts.self,'menzen-tsumo',1);
  add(tags,pinfu,'pinfu',1);
  add(tags,closed&&twin,twin===2?'ryanpeikou':'iipeikou',twin===2?3:1);
  add(tags,all.every(tile=>!outside(tile)),'tanyao',1);
  for (const group of sets) {
    add(tags,dragon(group.tile),['haku','hatsu','chun'][group.tile-31],1);
    add(tags,group.tile===opts.wind,'seat-wind',1);
    add(tags,group.tile===opts.roundWind,'round-wind',1);
  }
  add(tags,opts.rob,'chankan',1);
  add(tags,opts.rinshan,'rinshan',1);
  add(tags,opts.last&&!opts.rinshan,opts.self?'haitei':'houtei',1);
  add(tags,shapePairs,'chiitoitsu',2);
  add(tags,[0,9,18].some(start=>[0,3,6].every(offset=>sequences.includes(start+offset))),'ittsuu',closed?2:1);
  add(tags,sequences.some(tile=>tile<9&&sequences.includes(tile+9)&&sequences.includes(tile+18)),'sanshoku',closed?2:1);
  add(tags,sets.some(group=>group.tile<9&&[9,18].every(offset=>sets.some(other=>other.tile===group.tile+offset))),'sanshoku-sets',2);
  add(tags,sets.length===4,'toitoi',2);
  add(tags,concealed===3,'sanankou',2);
  add(tags,quads===3,'sankantsu',2);
  add(tags,sequences.length&&outside(pair)&&groups.every(hasEnd),hasHonor?'chanta':'junchan',hasHonor?(closed?2:1):(closed?3:2));
  add(tags,hasHonor&&all.some(terminal)&&all.every(outside),'honroutou',2);
  add(tags,dragons===2&&dragon(pair),'shousangen',2);
  add(tags,pureSuits.size===1,hasHonor?'honitsu':'chinitsu',hasHonor?(closed?3:2):(closed?6:5));
  const renhou=opts.firstDraw&&!opts.self&&closed?result([{key:'renhou',han:5}],30,opts):null;
  if (!tags.length) return renhou;

  const bonus=indicators=>indicators.reduce((sum,tile)=>sum+counts[doraTile(tile)],0);
  const dora=bonus(opts.indicators);
  const ura=opts.reach?bonus(opts.ura):0;
  add(tags,dora,'dora',dora);
  add(tags,ura,'ura',ura);
  let fu=25;
  if (!shapePairs) {
    const extras=20+(closed&&!opts.self?10:opts.self&&!pinfu?2:0)+(honorValue(pair)?2:0)
      +(wait&&['pair','edge','inner'].includes(wait)?2:0)
      +sets.reduce((sum,group)=>sum+(group.kind==='quad'?8:2)*(group.open?1:2)*(outside(group.tile)?2:1),0);
    fu=!closed&&extras===20?30:Math.ceil(extras/10)*10;
  }
  const scored=result(tags,fu,opts);
  return renhou&&renhou.value>scored.value?renhou:scored;
}

export function scoreRiichi(hand,melds,options) {
  const opts={wind:east,roundWind:east,self:false,reach:0,indicators:[],ura:[],...options};
  const all=[...hand,...melds.flatMap(meld=>meld.tiles)];
  const counts=tileCounts(all);
  if (counts.some(count=>count>4)||!hand.includes(opts.tile)) return null;
  const orphans=!melds.length&&thirteenOrphans(hand,counts);
  const pairs=!melds.length&&sevenPairs(hand);
  const data={opts,hand,melds,closed:isClosed(melds),all,counts,orphans,pairs};
  let best=orphans||pairs?scoreShape(data,null,-1):null;
  const improve=score=>{
    if (score&&(!best||score.value>best.value||score.value===best.value&&score.han>best.han)) best=score;
  };
  for (const shape of standardShapes(hand,melds.length)) {
    if (shape.pair===opts.tile) improve(scoreShape(data,shape,-1));
    for (const [i,group] of shape.melds.entries()) {
      if (group.kind==='sequence'?group.tile<=opts.tile&&opts.tile<=group.tile+2:group.tile===opts.tile) {
        improve(scoreShape(data,shape,i));
      }
    }
  }
  return best;
}
