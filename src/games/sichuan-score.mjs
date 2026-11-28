import {sevenPairs, standardShapes, tileCounts, tileSuit} from './mahjong-shapes.mjs';

export const fanLimit=3;
const countFan=tags=>tags.reduce((sum,tag)=>sum+tag.fan,0);
const flat={key:'flat',fan:0};

export function sichuanScore(hand,melds,lack,{self=false,rinshan=false,discardKong=false,rob=false,last=false}={}) {
  const all=[...hand,...melds.flatMap(meld=>meld.tiles)];
  const suits=new Set(all.map(tileSuit));
  if(lack==null||suits.has(lack)||suits.size>2) return null;
  const patterns=[];
  if(!melds.length&&sevenPairs(hand,true)) patterns.push({key:'pairs',fan:2});
  for(const shape of standardShapes(hand,melds.length)) {
    patterns.push(shape.melds.every(meld=>meld.kind==='triplet')?{key:'triplets',fan:1}:flat);
  }
  if(!patterns.length) return null;
  const base=patterns.reduce((best,pattern)=>pattern.fan>best.fan?pattern:best);
  const tags=[base];
  if(suits.size===1) tags.push({key:'pure',fan:2});
  if(hand.length===2&&melds.length===4&&melds.every(meld=>meld.kind!=='closed')) tags.push({key:'single-wait',fan:1});
  const roots=tileCounts(all).filter(count=>count===4).length;
  if(roots) tags.push({key:'roots',fan:roots});
  for(const [present,key] of [[rinshan,'rinshan'],[discardKong,'discard-kong'],[rob,'rob'],[last,'last']]) {
    if(present) tags.push({key,fan:1});
  }
  const fan=Math.min(fanLimit,countFan(tags));
  return {fan,points:2**fan+(self?1:0),tags};
}

export function sichuanWaits(hand,melds,lack) {
  const counts=tileCounts([...hand,...melds.flatMap(meld=>meld.tiles)]);
  return Array.from({length:27},(_,tile)=>tile).flatMap(tile=>{
    if(counts[tile]>=4||tileSuit(tile)===lack) return [];
    const score=sichuanScore([...hand,tile],melds,lack);
    return score ? [{tile,...score}] : [];
  });
}
