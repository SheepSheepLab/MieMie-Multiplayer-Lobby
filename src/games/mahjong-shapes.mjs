export const tileSuit = tile => Math.floor(tile/9);
export const tileRank = tile => tile%9+1;
export const sortedTiles = tiles => [...tiles].sort((a,b)=>a-b);
export const tileWall = types => Array.from({length:types*4},(_,i)=>Math.floor(i/4));

export function tileCounts(tiles) {
  const counts=Array(34).fill(0);
  for(const tile of tiles) counts[tile]++;
  return counts;
}

export function removeTiles(tiles, chosen) {
  const result=[...tiles];
  for(const tile of chosen) {
    const index=result.indexOf(tile);
    if(index<0) throw Error('手牌中没有这张牌');
    result.splice(index,1);
  }
  return result;
}

export function sevenPairs(tiles,quads=false) {
  if(tiles.length!==14) return false;
  return tileCounts(tiles).every(count=>count===0||count===2||quads&&count===4);
}

function* groups(counts,remaining) {
  if(!remaining) { yield [];return; }
  const tile=counts.findIndex(Boolean);
  if(tile===-1) return;
  if(counts[tile]>=3) {
    counts[tile]-=3;
    for(const tail of groups(counts,remaining-1)) yield [{kind:'triplet',tile},...tail];
    counts[tile]+=3;
  }
  if(tile<27&&tileRank(tile)<=7&&counts[tile+1]&&counts[tile+2]) {
    counts[tile]--;counts[tile+1]--;counts[tile+2]--;
    for(const tail of groups(counts,remaining-1)) yield [{kind:'sequence',tile},...tail];
    counts[tile]++;counts[tile+1]++;counts[tile+2]++;
  }
}

export function* standardShapes(tiles,openGroups=0) {
  const remaining=4-openGroups;
  if(remaining<0||tiles.length!==remaining*3+2) return;
  const counts=tileCounts(tiles);
  for(let pair=0;pair<counts.length;pair++) {
    if(counts[pair]<2) continue;
    counts[pair]-=2;
    for(const melds of groups(counts,remaining)) yield {pair, melds};
    counts[pair]+=2;
  }
}
