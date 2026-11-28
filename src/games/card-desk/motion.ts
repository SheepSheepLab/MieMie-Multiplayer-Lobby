import {spot,type TableMotion,type TableSpot} from '../table-motion';
import {rankLabels, rankOf, suitOf} from '../cards.mjs';
import {sheddingMatch,pokerMatch} from './game-views';
import type {CardTableSnapshot} from './types';
import sealArt from './assets/sevens-seal.png';

function arriveTrick(motion: TableMotion, pile: HTMLElement, origin: TableSpot | undefined, delay: number) {
  if (!origin) return;
  const cards = Array.from(pile.querySelectorAll<HTMLElement>('[data-face]'));
  if (!cards.length) return;
  const bounds = cards.map(card => card.getBoundingClientRect());
  const left = Math.min(...bounds.map(rect => rect.left));
  const right = Math.max(...bounds.map(rect => rect.right));
  const top = Math.min(...bounds.map(rect => rect.top));
  const bottom = Math.max(...bounds.map(rect => rect.bottom));
  const center = {x:(left+right)/2,y:(top+bottom)/2};
  const table = pile.closest('.table')!.getBoundingClientRect();
  const x = Math.max(table.left+(right-left)/2, Math.min(origin.x, table.right-(right-left)/2));
  const y = Math.max(table.top+(bottom-top)/2, Math.min(origin.y, table.bottom-(bottom-top)/2));
  // Every card follows the same path and keeps the rendered stack order.
  cards.forEach((card,index) => {
    const slot = bounds[index];
    motion.arrive('play', `.played [data-face="${card.dataset.face}"]`, {
      x: x + slot.left + slot.width/2 - center.x, y: y + slot.top + slot.height/2 - center.y, width: slot.width,
    }, {delay,duration:225,solid:true});
  });
}

function revealSeal(lane: HTMLElement, lowEnd: boolean) {
  const tiles = Array.from(lane.querySelectorAll<HTMLElement>('[data-sealed]'));
  const laneBounds = lane.getBoundingClientRect();
  if (!tiles.length || !laneBounds.width) return;
  if (lowEnd) tiles.reverse();

  tiles.forEach((tile, index) => {
    tile.animate([{boxShadow:'inset 0 0 0 14px #f9b56880'}, {boxShadow:'inset 0 0 0 0 #f9b56800'}],
      {duration:260, delay:160 + index*28, easing:'ease-out'});
  });

  const badge = lane.ownerDocument.createElement('img');
  badge.className = 'sevens-seal-badge';
  badge.src = sealArt;
  badge.alt = '';
  const tileBounds = tiles[Math.floor(tiles.length/2)].getBoundingClientRect();
  badge.style.left = `${(tileBounds.left + tileBounds.width/2 - laneBounds.left) / laneBounds.width * 100}%`;
  lane.append(badge);
  const animation = badge.animate([
    {opacity:0, scale:'1.32', offset:0}, {opacity:1, scale:'1', offset:.22},
    {opacity:1, scale:'1', offset:.7}, {opacity:0, scale:'.96', offset:1},
  ], {duration:460, delay:215, easing:'ease-out', fill:'backwards'});
  void animation.finished.then(() => badge.remove(), () => badge.remove());
}

export function prepareCardMotion(motion:TableMotion, content:HTMLElement, before:CardTableSnapshot, next:CardTableSnapshot, release?:TableSpot) {
  if(!motion.enabled()||!next.match)return;
  const sameRound=before.round===next.round && before.mySeat===next.mySeat;
  const starting=before.phase!=='playing'&&next.phase==='playing';
  const step=sameRound && before.phase==='playing' && before.match && next.match.ply===before.match.ply+1;
  if(!starting&&!step)return;
  const old=sheddingMatch(before), match=sheddingMatch(next), chips=pokerMatch(next);
  const last=next.match.last;
  const deal=starting||last?.kind==='redeal';
  const pos=(selector:string)=>spot(content.querySelector(selector));
  const field=pos('.field');
  const fromSeat=last?pos('[data-seat="'+last.seat+'"]'):undefined;
  const oldHand=new Map(Array.from(content.querySelectorAll<HTMLElement>('[data-card]'),
    el=>[Number(el.dataset.card),spot(el)] as const));
  // An outgoing trick folds into the discard pile, including the last pass that clears the table.
  const collectDuration=160;
  const collecting=step&&old?.lead&&(last?.kind==='cards'||!match?.lead)&&field;
  if(collecting) {
    const stack={...field,x:field.x-42,y:field.y-30};
    content.querySelectorAll<HTMLElement>('.played .card').forEach(el=>{
      motion.fly('collect',el,spot(el),stack,{collect:true,endScale:.48,angle:-9,duration:collectDuration});
    });
  }
  const oldChip=pokerMatch(before);
  const chipZones=['.poker-field','.chip-hands','.dealer-peek'];
  const oldFaces=new Set(chipZones.flatMap(zone=>Array.from(content.querySelectorAll<HTMLElement>(zone+' [data-face]'),
    el=>zone+':'+el.dataset.face)));
  return ()=>{
    if(match) {
      const played=last?.kind==='cards'&&!deal?match.last?.cards??match.lead?.cards??[]:[];
      const pile=played.length>1?content.querySelector<HTMLElement>('.played'):null;
      const delay=collecting?collectDuration:0;
      if(pile) {
        const handSpots=next.mySeat===last?.seat?played.map(card=>oldHand.get(card)).filter(spot=>spot!==undefined):[];
        const origin=handSpots.length?{
          x:handSpots.reduce((sum,card)=>sum+card.x,0)/handSpots.length,
          y:handSpots.reduce((sum,card)=>sum+card.y,0)/handSpots.length,
          width:handSpots[0].width,
        }:fromSeat;
        arriveTrick(motion,pile,origin,delay);
      }
      for(const card of pile?[]:played) {
        const target=(next.game==='sevens'?'.sevens-lane [data-played]':'.played')+' [data-face="'+card+'"]';
        const origin=next.mySeat===last?.seat?release??oldHand.get(card)??fromSeat:fromSeat;
        const landing=pos(target);
        const scale=next.mySeat===last?.seat&&origin&&landing?Math.min(2.3,origin.width/landing.width):.68;
        motion.arrive('play',target,origin,release
          ? {fromScale:scale,solid:true,duration:170}
          : {fromScale:scale,tilt:-4,delay});
        const suit=suitOf(card);
        if(next.game==='sevens'&&step&&match.lanes?.[suit]?.sealed&&!old?.lanes?.[suit]?.sealed){
          const lane=content.querySelector<HTMLElement>(`.sevens-lane[data-suit="${suit}"]`);
          if(lane)revealSeal(lane,rankLabels[rankOf(card)]==='K');
        }
      }
      const added=match.hand.filter(card=>deal||!oldHand.has(card));
      added.forEach((card,i)=>{
        // Reveal the real card in its slot so the neighboring cards keep their normal stacking.
        motion.reveal('deal','[data-card="'+card+'"]',deal?Math.min(i,18)*14:i*18);
      });
    }
    if(chips) {
      for(const selector of chipZones) {
        const cards=Array.from(content.querySelectorAll<HTMLElement>(selector+' [data-face]'));
        let entered=0;
        for(const el of cards) {
          const card=el.dataset.face;
          if(!deal&&oldFaces.has(selector+':'+card))continue;
          const target=selector+' [data-face="'+card+'"]';
          const landing=spot(el);
          const origin=landing&&{...landing,x:landing.x+12,y:landing.y-15};
          if(selector==='.chip-hands')motion.reveal('deal',target,entered++*38);
          else motion.arrive('turn-card',target,origin,{fromScale:.94,flip:true,delay:entered++*38});
        }
      }
      if(step&&chips.family==='holdem'&&oldChip?.family==='holdem'&&chips.pot>oldChip.pot){
        const pot=content.querySelector<HTMLElement>('.pot');
        pot?.animate([{scale:'1.12'},{scale:'1'}],{duration:240,easing:'ease-out'});
      }
    }
    const coverOrigin=release??fromSeat;
    if(last?.kind==='cover'&&next.game==='sevens'&&coverOrigin&&field){
      // The public view discloses the cover count only. Always move a back, even for the actor.
      const back=content.querySelector<HTMLElement>('.cover-flight-face');
      motion.fly('cover',back,coverOrigin,field,{collect:true,endScale:.55,tilt:-7});
    }
  };
}
