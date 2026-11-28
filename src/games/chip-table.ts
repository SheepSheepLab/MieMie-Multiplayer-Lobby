import {escape} from '../views';
import {cardFace,faceRow,type CardSurface} from './card-table';
import {blackjackNames} from './blackjack.mjs';
import {rankNames} from './holdem.mjs';
import {classicCardBack} from './table-art';

type Last = {seat:number;kind:string;chips?:number}|null;
type TwentyOneScore = {kind:string;total:number;multiplier:number;soft:boolean};
export type HoldemMatch = {
  family:'holdem'; stage:'preflop'|'flop'|'turn'|'river'; turn:number; ply:number; last:Last; board:number[];
  button:number; small:number; big:number; stacks:number[]; put:number[]; folded:boolean[];
  pot:number; hand:number[]; options:{call:number;check:boolean;canRaise:boolean;min:number;max:number;canAllIn:boolean}|null;
  revealed:{seat:number;cards:number[];category:number}[];
};
export type BlackjackMatch = {
  family:'blackjack'; stage:'cards'; turn:number; ply:number; last:Last; dealer:number; dealerCards:number[];
  dealerJack:boolean;
  dice:{seat:number;value:number}[][]; handIndex:number; counts:number[][];
  hands:{cards:number[];wager:number;done:boolean;score:TwentyOneScore}[]; options:string[];
  breakdown:{kind:string;total:number;wager:number;delta:number}[][];
  dealerScore:TwentyOneScore|null;
};

export const holdemStages={preflop:'翻牌前',flop:'翻牌',turn:'转牌',river:'河牌'};
const moves={
  check:'过牌',call:'跟注',fold:'弃牌',raise:'加注','all-in':'全下',hit:'要牌',stand:'停牌',double:'加倍',
  split:'分牌',withdraw:'退出',
  challenge:'挑战五小龙',concede:'认输',
} as Record<string,string>;
const scoreNames=blackjackNames as Record<string,string>;

function back(label:string,empty=false) {
  return `<span class="mm-chip-back${empty?' placeholder':''}" role="img" aria-label="${label}">${empty?'':classicCardBack(true)}</span>`;
}

function announcement(last:Last,names:string[]) {
  if(!last) return '';
  const name=escape(names[last.seat]);
  return `<span class="mm-card-announcement">${name} ${moves[last.kind]??''}${last.chips?' '+last.chips:''}</span>`;
}

export function holdemSurface(match:HoldemMatch,names:string[],finished:boolean):CardSurface {
  const board=[...match.board.map(card=>cardFace(card)),
    ...Array.from({length:5-match.board.length},()=>back('待发公共牌',true))];
  const revealed=finished&&match.revealed.length ? `<div class="mm-chip-reveal">${match.revealed.map(entry=>
    `<div><strong>${escape(names[entry.seat])}</strong>${faceRow(entry.cards,'mm-card-discard')}
      <small>${rankNames[entry.category]}</small></div>`).join('')}</div>` : '';
  return {felt:`<div class="mm-card-felt mm-chip-felt" data-card-game="holdem" data-card-ply="${match.ply}">
    <div class="mm-chip-header"><span>${finished?'本局底池':holdemStages[match.stage]}</span><b><i class="mm-felt-chip" aria-hidden="true"></i> ${match.pot} <small>筹码</small></b></div>
    <div class="mm-chip-board" aria-label="公共牌">${board.join('')}</div>
    ${announcement(match.last,names)}
    </div>`,
    hand:match.hand.length?`<section class="mm-card-hand mm-chip-hand" aria-label="你的底牌"><strong>你的底牌</strong>
      ${faceRow(match.hand,'mm-card-discard')}</section>`:'',
    after:revealed};
}

function scoreLine(score:TwentyOneScore) {
  return score.kind==='ordinary'?String(score.total):scoreNames[score.kind]+' · '+score.multiplier+' 倍';
}

function diceResults(dice:BlackjackMatch['dice'],names:string[]) {
  if(!dice.length) return '';
  return `<details class="mm-gm-rules mm-dealer-dice" data-detail="dealer-dice"><summary>首局掷骰</summary>
    ${dice.map((round,i)=>`<div class="mm-dice-round"><span>${i?'并列重掷':'首掷'}</span>
      ${round.map(roll=>`<span>${escape(names[roll.seat])} <b>${roll.value}</b></span>`).join('')}</div>`).join('')}</details>`;
}

export function blackjackSurface(match:BlackjackMatch,names:string[],mySeat:number):CardSurface {
  const hands=match.hands.map((hand,i)=>{
    const active=match.turn===mySeat&&match.handIndex===i;
    return `<div class="mm-bj-hand" ${active?'data-active':''}>
       <div><strong>${match.hands.length>1?'第 '+(i+1)+' 手':'你的手牌'}</strong>
       <span>${scoreLine(hand.score)}${hand.done?' · 已定牌':''}</span></div>
       ${faceRow(hand.cards,'mm-card-discard')}<small>${hand.wager} 基础积分</small>
      </div>`;
  }).join('');
  const breakdown=match.breakdown.flatMap((entries,seat)=>entries.length?[
    `<li><strong>${escape(names[seat])}</strong><span>${entries.map(item=>
      `${item.kind==='ordinary'?item.total:scoreNames[item.kind]}（${item.delta>0?'+':''}${item.delta}）`).join(' / ')}</span></li>`,
  ]:[]).join('');
  return {felt:`<div class="mm-card-felt mm-chip-felt" data-card-game="blackjack" data-card-ply="${match.ply}">
    <div class="mm-chip-header"><span>庄家 · ${escape(names[match.dealer])}</span>
    <b>${match.dealerScore?scoreLine(match.dealerScore):'亮牌'}</b></div>
    <div class="mm-chip-board" aria-label="庄家手牌">${match.dealerCards.map(card=>cardFace(card)).join('')}
      ${match.dealerScore?'':back('庄家暗牌')}</div>
    ${match.dealerJack&&match.turn>=0?'<div class="mm-bj-challenge">庄家杰克 · 可挑战五小龙</div>':''}
    ${announcement(match.last,names)}
  </div>`,
  hand:hands?`<section class="mm-bj-hands" aria-label="你的手牌">${hands}</section>`:'',
  after:`${breakdown?`<ul class="mm-bj-breakdown" aria-label="与庄家逐手结算">${breakdown}</ul>`:''}
  ${diceResults(match.dice,names)}`};
}
