import {escape} from '../views';
import {cardAt, rankLabels, rankOf, suitOf, suits} from './cards.mjs';
import {sevensLaneState, sevensRankOrder} from './sevens.mjs';
import {patternLabels} from './climbing-patterns.mjs';
import {classicCardArt,classicCardBack} from './table-art';

export type CardMatch = {
  stage:'bid'|'cards'; turn:number; ply:number; counts:number[]; hand:number[];
  hint:number[]; canPass:boolean; eligible?:number[]; bids?:number[];
  lead?:{seat:number;cards:number[];pattern:{kind:string};wildRanks?:Record<number,number>}|null;
  last:{seat:number;kind:string;cards?:number[];value?:number;pattern?:string;drew?:boolean;roundEnded?:boolean}|null;
  lanes?:({low:number;high:number}|null)[];
  bottom?:number[]; landlord?:number|null; bid?:number; multiplier?:number; firstCard?:number|null;
  deckCount?:number;banker?:number;hintWildRanks?:Record<number,number>;
};
export type CardSurface = {felt:string;hand?:string;after?:string};

const symbols = ['黑桃','红桃','梅花','方块'];
const ranks = rankLabels as string[];
const ink = (suit:number,card:number) => suit===1||suit===3||card===53?'red':'ink';

export function cardFace(card:number, interactive = false, selected = false, eligible = false) {
  const rank = ranks[rankOf(card)], suit = suitOf(card);
  const color = ink(suit,card);
  const label = suit<0 ? rank : symbols[suit]+rank;
  const contents = classicCardArt(card);
  if (interactive) {
    return `<button type="button" class="mm-card-face ${color}${eligible?' eligible':''}" data-card="${card}" aria-pressed="${selected}"
      aria-label="${label}${eligible?'，可接':''}">${contents}</button>`;
  }
  return `<span class="mm-card-face ${color}" aria-label="${label}" role="img">${contents}</span>`;
}

const labels:Record<string,string> = patternLabels;
export const faceRow = (cards:number[],className:string) =>
  `<div class="${className}">${cards.map(card=>cardFace(card)).join('')}</div>`;

function sevenRows(match:CardMatch) {
  return `<div class="mm-seven-lanes" role="group" aria-label="四列已打出的牌">
    ${match.lanes?.map((lane,suit)=>`<div class="mm-seven-lane">
      <strong class="${ink(suit,0)}" aria-label="${symbols[suit]}">${suits[suit]}</strong>
      ${sevensRankOrder.map(rank=>{
        const onTable = sevensLaneState(lane,rank)==='played';
        const latest = match.last?.cards?.includes(cardAt(suit,rank));
        return `<span class="${onTable?'face':''} ${ink(suit,0)}" ${latest?'data-last':''}
          ${!onTable?'aria-hidden="true"':''}>${onTable?cardFace(cardAt(suit,rank)):rankLabels[rank]}</span>`;
      }).join('')}
    </div>`).join('')}
  </div>`;
}

export function cardSurface(game:string, match:CardMatch|null, names:string[]) {
  if (!match) return `<div class="mm-card-felt mm-card-idle"><span aria-hidden="true">♠</span><small>等待发牌</small></div>`;
  const actor = escape(names[match.last?.seat??-1]);
  const notice = match.last?.kind==='bid' ? `${actor}${match.last.value?' 叫 '+match.last.value+' 分':' 不叫'}`
    : match.last?.kind==='redeal' ? '无人叫分，重新发牌'
    : match.last?.kind==='pass' ? `${actor} ${match.last.roundEnded?'过牌 · 本轮结束':'过牌'}` : '';
  const bottom = game==='landlord' ? (match.bottom?.length
    ? `<div class="mm-round-bottom"><span>地主底牌</span>${faceRow(match.bottom,'mm-card-discard')}<small>${match.multiplier} 倍</small></div>`
    : `<div class="mm-round-bottom"><span>底牌</span>${`<span class="mm-card-face" aria-hidden="true">${classicCardBack()}</span>`.repeat(3)}</div>`) : '';
  let felt = '';
  if (game==='sevens') felt = sevenRows(match);
  else if (match.lead) {
    const wild=Object.entries(match.lead.wildRanks??{}).map(([card,rank])=>ranks[rankOf(Number(card))]+'代'+ranks[rank]).join('、');
    felt = `<div class="mm-card-play">${faceRow(match.lead.cards,'mm-card-discard')}
    <small>${escape(names[match.lead.seat])} · ${labels[match.lead.pattern.kind]??''}${wild?' · '+wild:''}</small></div>`;
  }
  else felt = `<div class="mm-card-empty">${match.stage==='bid'?'等待叫分':match.firstCard!=null?
    `首出须带 ${symbols[suitOf(match.firstCard)]}${ranks[rankOf(match.firstCard)]}`:'等待领出'}</div>`;
  return `<div class="mm-card-felt" data-card-game="${game}" data-card-ply="${match.ply}">
    ${match.deckCount!=null?`<div class="mm-fast-pile"><span>庄家 · ${escape(names[match.banker??-1])}</span><span>牌堆 · ${match.deckCount} 张</span></div>`:''}
    ${bottom}${felt}${notice?`<span class="mm-card-announcement">${notice}</span>`:''}
  </div>`;
}

export function privateHand(match:CardMatch, selected:Set<number>, selectable:boolean) {
  if (!match.hand.length) return '';
  const eligible = new Set(match.eligible??[]);
  return `<section class="mm-card-hand" aria-label="你的手牌">
    <div class="mm-card-hand-head"><strong>你的手牌</strong><span>${match.hand.length} 张${selected.size?' · 已选 '+selected.size+' 张':''}</span></div>
    <div class="mm-card-hand-row" ${match.hand.length>20?'data-long-hand':''} ${match.hand.length>=17?'data-dense-hand':''}
      style="--card-count:${match.hand.length};--half-count:${Math.ceil(match.hand.length/2)}">${match.hand.map(card=>cardFace(card,selectable,selected.has(card),eligible.has(card))).join('')}</div>
  </section>`;
}
