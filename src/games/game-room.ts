import {closeLobbyModal,showLobbyModal} from '../presentation/lobby-modal';
import {tableMotion,enterPanel} from './table-motion';
import {prepareChessMove} from './board-motion';
import {mountCardTable} from './card-desk/table';
import {mountMahjong, type MahjongView, type GameId as MahjongGame} from './mahjong-desk/table';
import type {CardTableSnapshot, GameId} from './card-desk/types';
import {cardTables} from './table-assist.mjs';
import {escape} from '../views';
import {toolIcon} from '../tool-window';
import {createDialogMotion} from '../presentation/dialog-motion';
import {legalTargets} from './xiangqi.mjs';
import {jieqiTargets} from './jieqi.mjs';
import {createGameSound, type SoundEvent} from './sound';
import {cardSurface, privateHand, type CardMatch, type CardSurface} from './card-table';
import {rankLabels} from './cards.mjs';
import type {HoldemMatch, BlackjackMatch} from './chip-table';
import {classicCardStyles} from './table-art';
import boardInk from './assets/lxgw-wenkai-tc-game-glyphs.ttf';
import {formatMoney,stakeLimit} from './rp-money.mjs';
import {isGameAvailable,tableCapacity} from './table.mjs';
import {tableSide} from './table-layout';

type Seat = {id:string; name:string; online:boolean; ready:boolean; offlineUntil:number|null};
type Person = {id:string; name:string};
type ChessMatch = {
  board: (string|null)[]; turn:'r'|'b'; check:boolean; ply:number; drawOffer:'r'|'b'|null;
  last:{from:number;to:number;captured:string|null;revealed?:boolean}|null; quietPlies:number;
  captures?:string[]; covered?:Record<string,boolean>; threats?:Record<string,unknown>;
};
type Game = 'xiangqi'|'jieqi'|'sevens'|'landlord'|'fast'|'holdem'|'blackjack'|'sichuan'|'riichi';
type Currency = {base:string;units:{name:string;rate:number}[]};
type Stake = {amount:number;currency:Currency;max:number;scale:number;locked:number;delta:number|null;
  mine:{balance:number|null;reason:string}|null};
type Table = {
  id:string; revision:number; turnDeadline?:number|null; chessClock?:{freeUntil:number|null;bank:number[]}; canReplay?:boolean; game:Game; arena:boolean; phase:'seating'|'playing'|'finished'; round:number;
  seats:(Seat|null)[]; spectators:Seat[]; waiting:boolean; participants:Person[]; result:{
    winners:number[]; losers:number[]; reason:string; rotation:{in:string;out:string}[];
    points?:number[]; spring?:boolean; nextDealer?:number; dealerChange?:boolean;
    pots?:{amount:number;winners:number[];eligible:number[]}[];
  }|null;
  mySeat:number; withdrawn:number[]; settings?:{exchange?:boolean};
  stake?:Stake|null;
  match:ChessMatch|CardMatch|HoldemMatch|BlackjackMatch|MahjongView|null;
};
type Snapshot = {table:Table|null; isHost:boolean; connected:boolean; busy:boolean; rpTurn:boolean; error:string; currency:Currency|null; onlineCount:number};
type StakeDraft = {enabled:boolean;choice:number|'custom';amount:string;base:string;rates:string};
type Callbacks = {
  send:(action:string, fields?:Record<string,unknown>)=>void;
  confirm:(question:{title:string;description:string;confirm:string;danger?:boolean},control:HTMLElement)=>Promise<boolean>;
  backToStory:()=>void;
};

const colors = ['红方', '黑方'];
const catalogTitles = {
  xiangqi:{name:'中国象棋',range:'2 人',style:'棋盘对弈',art:['將','帥']},
  jieqi:{name:'揭棋',range:'2 人',style:'翻子对弈',art:['將','帥']},
  sevens:{name:'憋七',range:'3–4 人',style:'接龙',art:['♣','7']},
  landlord:{name:'斗地主',range:'3 人',style:'叫分',art:['♠','王']},
  fast:{name:'跑得快',range:'3–4 人',style:'竞速出牌',art:['♠','♦']},
  holdem:{name:'德州扑克',range:'3–4 人',style:'无限注',art:['K','A']},
  blackjack:{name:'21 点',range:'3–4 人',style:'双王 · 小龙',art:['7','王']},
  sichuan:{name:'四川麻将',range:'4 人',style:'血战到底',art:['萬','筒']},
  riichi:{name:'日本麻将',range:'4 人',style:'立直 · 东风场',art:['東','發']},
};
const chessMatch = (table:Table) => table.match && 'board' in table.match && !('family' in table.match) ? table.match : null;
const cardMatch = (table:Table) => table.match && 'counts' in table.match && !('family' in table.match) ? table.match : null;
const holdemMatch = (table:Table) => table.match && 'family' in table.match && table.match.family==='holdem' ? table.match : null;
const blackjackMatch = (table:Table) => table.match && 'family' in table.match && table.match.family==='blackjack' ? table.match : null;
const mahjongGame = (game:Game):game is MahjongGame => game==='sichuan'||game==='riichi';
const mahjongMatch = (table:Table) => table.match && 'family' in table.match &&
  (table.match.family==='sichuan'||table.match.family==='riichi') ? table.match : null;
const seatDone = (table:Table,i:number) => table.withdrawn.includes(i)||
  (table.match&&'family' in table.match&&table.match.family==='sichuan'&&table.match.wins.some(win=>win.seat===i));
const currentSeat = (table:Table) => {
  const turn = table.match?.turn;
  return typeof turn==='number' ? turn : turn==='r'?0:turn==='b'?1:-1;
};
const chessGame = (table:Table) => table.game==='xiangqi'||table.game==='jieqi';
function gameSound(before:Table, after:Table):SoundEvent|undefined {
  if (!after.match?.last||(before.match?.ply??0)>=after.match.ply) return;
  const chess=chessMatch(after), cards=cardMatch(after)?.last;
  if (chess) return chess.last?.revealed?'reveal':chess.check?'check':chess.last?.captured?'capture':'move';
  if (cards) {
    if (cards.kind==='cards') return ['bomb','rocket'].includes(cards.pattern??'')?'bomb'
      : cards.pattern==='straight'?'straight':'cards';
    if (cards.kind==='bid') return cards.value?'bid':'pass';
    return cards.kind==='redeal'?'deal':'pass';
  }
  const holdem=holdemMatch(after), blackjack=blackjackMatch(after);
  if (holdem) return holdem.stage!==holdemMatch(before)?.stage?'deal':holdem.last?.chips?'chips':'pass';
  if (blackjack) return ['hit','split','challenge'].includes(blackjack.last?.kind??'')?'deal'
    : blackjack.last?.kind==='double'?'chips':'pass';
}
const chessTargets = (table:Table,from:number) => {
  const match=chessMatch(table)!;
  return table.game==='jieqi'?jieqiTargets(match,match.turn,from):legalTargets(match.board,match.turn,from);
};
const seatName = (table:Table,index:number) => chessGame(table)?colors[index]:`${index+1} 号位`;
const fileName = '一二三四五六七八九';
const characters:Record<string,string> = {rk:'帥',ra:'仕',rb:'相',rn:'馬',rr:'車',rc:'炮',rp:'兵',
  bk:'將',ba:'士',bb:'象',bn:'馬',br:'車',bc:'砲',bp:'卒'};
const reasonNames:Record<string,string> = {
  timeout:'走棋超时', 'jieqi-no-capture':'40 回合无吃子',
  mate:'将死', stalemate:'困毙', resigned:'认输', disconnect:'掉线或离开', abandoned:'双方已离开',
  agreed:'双方同意', material:'双方均无进攻棋子', repetition:'局面重复', 'no-capture':'30 回合无吃子',
  'perpetual-check':'单方长将', 'perpetual-chase':'单方长捉',
  cancelled:'叫分阶段结束', shed:'牌局结算',
  showdown:'摊牌结算',uncontested:'其他玩家弃牌',blackjack:'逐手结算',
  'sichuan-wall':'牌墙摸完 · 流局结算','sichuan-claim':'已三家和牌','sichuan-retired':'玩家退出 · 本局结算',
  'riichi-east':'东风场 · 最终结算','riichi-retired':'玩家退出 · 已完成各手结算',
};
const gameButton = (act:string, label:string, options:{disabled?:boolean; primary?:boolean; attrs?:string}={}) =>
  `<button type="button" data-game-act="${act}"${options.primary?' class="primary"':''}${options.disabled?' disabled':''} ${options.attrs??''}>${label}</button>`;
const newStakeDraft=():StakeDraft=>({enabled:false,choice:100,amount:'',base:'',rates:''});
const stakeAmount=(draft:StakeDraft)=>{
  if(draft.choice!=='custom') return draft.choice;
  const value=draft.amount.normalize('NFKC').trim();
  return /^\d+$/.test(value)?Number(value):NaN;
};

function limitLabel(game:Game,draft:StakeDraft,currency:Currency|null) {
  const amount=stakeAmount(draft);
  return Number.isSafeInteger(amount)&&amount>0&&amount<=1_000_000_000
    ? '本桌每人最多输 '+stakeLimit(game,amount).toLocaleString('zh-CN')+(currency?.base||draft.base.trim()||' 最小单位')
    : '请输入正整数本金';
}

function stakeForm(game:Game,draft:StakeDraft,currency:Currency|null) {
  return `<div class="mm-gm-stake-setup">
    <button type="button" data-game-act="stake" class="mm-gm-arena" role="switch" aria-checked="${draft.enabled}">
      <span><strong>RP 虚拟金钱</strong><small>使用联机对话状态栏中的角色余额。</small></span><i aria-hidden="true"></i></button>
    ${draft.enabled?`<div class="mm-gm-wager-form">
      <div class="mm-gm-stake-picks" role="group" aria-label="选择本金">${[100,500,1000,'custom'].map(value=>
        gameButton('stake:'+value,value==='custom'?'自定义':String(value),{attrs:`aria-pressed="${draft.choice===value}"`})).join('')}</div>
      ${draft.choice==='custom'?`<label for="mm-stake-amount">自定义本金</label><input id="mm-stake-amount" data-stake-field="amount" inputmode="numeric"
        maxlength="10" value="${escape(draft.amount)}" placeholder="按最小币种填写">`:''}
      <small data-stake-limit>${escape(limitLabel(game,draft,currency))}</small>
      <details class="mm-gm-rules" data-detail="stake-currency"><summary>币种与换算</summary>
        ${currency?`<p>本对话的最小币种为 ${escape(currency.base||'无单位数值')}。</p>
          ${currency.units.filter(unit=>unit.rate>1).map(unit=>`<p>1 ${escape(unit.name)} = ${unit.rate} ${escape(currency.base)}</p>`).join('')}`
          :`<label for="mm-stake-base">最小币种</label><input id="mm-stake-base" data-stake-field="base" maxlength="16"
              value="${escape(draft.base)}" placeholder="例如铜币，纯数字状态栏可留空">
            <label for="mm-stake-rates">换算关系</label><textarea id="mm-stake-rates" data-stake-field="rates" rows="3" maxlength="450"
              placeholder="1 金币 = 10 银币&#10;1 银币 = 10 铜币">${escape(draft.rates)}</textarea>
            <p>每行一种换算。首次开打后，本联机对话使用同一币制。</p>`}
      </details></div>`:''}
    </div>`;
}

function stakeResult(stake?:Stake|null){
  const delta=stake?.delta;
  if(delta==null)return '';
  if(!delta)return '本局未扣款';
  return '本局 '+(delta<0?'−':'+')+formatMoney(Math.abs(delta),stake.currency);
}

function stakePanel(stake:Stake,playing:boolean) {
  const unit=stake.currency.base;
  const exchange=stake.currency.units.filter(entry=>entry.rate>1);
  const name=(number:number)=>escape(formatMoney(number,stake.currency));
  const settlement=stake.delta===null?'':stake.delta===0?'本局未扣款':(stake.delta<0?'−':'+')+name(Math.abs(stake.delta));
  return `<section class="mm-gm-wager" aria-label="RP 金钱押注">
    <div><strong>RP 金钱局</strong><span>本金 ${stake.amount}${escape(unit)} · 每人最多输 ${stake.max}${escape(unit)}</span></div>
    <p>${stake.scale===1?'每积分':'每 '+stake.scale+' 积分'}折合一份本金。超过赔付上限时，赢家按积分比例分配。</p>
    ${exchange.length?`<small>${exchange.map(entry=>`1 ${escape(entry.name)} = ${entry.rate} ${escape(unit)}`).join(' · ')}</small>`:''}
    ${stake.mine?.balance!=null?`<span class="mm-gm-wager-mine">你的余额 <b>${name(stake.mine.balance)}</b>
      ${stake.locked?`<small>锁定 ${name(stake.locked)}</small>`:''}
      ${settlement?`<small>${stake.delta===0?settlement:'本局 '+settlement}</small>`:''}</span>`:''}
    ${!playing&&stake.mine?.reason?`<small class="mm-gm-wager-error">${escape(stake.mine.reason)}</small>`:''}
    </section>`;
}

function capturedPieces(match:ChessMatch|null,seat:number) {
  const opponent=seat===0?'b':'r';
  const groups=new Map<string,number>();
  for(const piece of match?.captures??[]){
    if(piece[0]===opponent&&/^[rb][rnbakcp?]$/.test(piece))groups.set(piece,(groups.get(piece)??0)+1);
  }
  return `<div class="mm-xq-captures" role="group" aria-label="已吃棋子">${Array.from(groups,([piece,count])=>{
    const glyph=characters[piece], covered=!glyph;
    const label=(opponent==='r'?'红方':'黑方')+(glyph??'暗子')+(count>1?` ${count} 枚`:'');
    return `<span class="mm-xq-taken ${opponent==='r'?'red':'black'} ${covered?'covered':''}"
      data-captured-piece="${piece}" role="img" aria-label="${label}" title="${label}">
      ${covered?'':`<b aria-hidden="true">${glyph}</b>`}${count>1?`<span class="mm-xq-taken-count" aria-hidden="true">${count}</span>`:''}</span>`;
  }).join('')}</div>`;
}

function seatCard(seat:Seat|null, index:number, table:Table) {
  const mine = table.mySeat === index;
  const playing = table.phase==='playing';
  const turn = playing && currentSeat(table)===index;
  const cards = cardMatch(table);
  const holdem = holdemMatch(table), blackjack = blackjackMatch(table);
  let role = playing&&cards?.landlord!=null ? cards.landlord===index?'地主':'农民' : seatName(table,index);
  if(playing&&holdem) {
    const tags=[index===holdem.button?'按钮位':'',index===holdem.small?'小盲':'',index===holdem.big?'大盲':''].filter(Boolean);
    if(tags.length) role=tags.join(' · ');
  }
  if(playing&&blackjack&&index===blackjack.dealer) role='庄家';
  let state = !seat ? '空位' : !seat.online ? '掉线' : seat.ready ? '已准备' : '待准备';
  if (playing && seat?.online) state = cards ? `${cards.counts[index]} 张` : turn?'行棋中':'等待';
  if(playing&&holdem&&seat?.online) state=holdem.folded[index]?'已弃牌':holdem.stacks[index]?
    holdem.stacks[index]+' 筹码'+(holdem.put[index]?' · 已下 '+holdem.put[index]:''):'已全下';
  if(playing&&blackjack&&seat?.online) state=index===blackjack.dealer?'自动补牌':blackjack.counts[index].join(' + ')+' 张';
  if(playing&&table.withdrawn?.includes(index)) state='已退出本局';
  const emblem = chessGame(table) ? index===0?'帥':'將' : Array.from(seat?.name.trim()??'')[0]??'·';
  const name=escape(seat?.name??'等待入座');
  const hiddenCards=playing&&!mine&&seat?.online&&(cards?.counts[index]||holdem&&!holdem.folded[index]||blackjack&&index!==blackjack.dealer);
  return `<div class="mm-xq-seat ${index === 0 ? 'red' : 'black'}" ${turn?'data-moving':''} ${mine?'data-mine':''}
    data-table-seat="${index}" data-table-side="${tableSide(index,table.mySeat,table.seats.length)}" title="${name}">
    <span class="mm-xq-seat-emblem" aria-hidden="true">${escape(emblem)}</span>
    <span class="mm-table-seat-name"><strong>${name}</strong><small>${role}${mine?' · 你':''}</small></span>
    ${chessGame(table)?capturedPieces(chessMatch(table),index):''}
    <span class="mm-xq-seat-state">${table.chessClock?`<span class="mm-chess-bank">总时 <b data-chess-bank="${index}"></b></span>`
      :`${hiddenCards?'<i class="mm-seat-card-back" aria-hidden="true"></i>':''}${state}`}</span>
   </div>`;
}

function cardTable(surface:CardSurface,seats:string[],controls:string){
  return `<div class="mm-card-table">
    ${seats.join('')}
    <div class="mm-card-center">${surface.felt}</div>
    ${surface.hand||controls?`<div class="mm-card-near">${controls}${surface.hand??''}</div>`:''}
    </div>${surface.after??''}`;
}

function boardHtml(table:Table, selected:number, focus:number, canPlay:boolean) {
  const match = chessMatch(table)!;
  const flipped = table.mySeat === 1;
  const targets = new Set(canPlay && selected >= 0 ? chessTargets(table,selected) : []);
  return `<div class="mm-xq-board ${flipped?'is-flipped':''}" role="group" aria-label="${table.game==='jieqi'?'揭棋':'中国象棋'}棋盘，方向键移动，回车选择">
    <div class="mm-xq-lines" aria-hidden="true"><i></i><i></i><span>楚河</span><span>汉界</span>
     ${[19,25,27,29,31,33,35,54,56,58,60,62,64,70].map(square=>
       `<b style="--file:${square%9};--rank:${Math.floor(square/9)}"></b>`).join('')}</div>
    ${match.board.map((_piece, visual) => {
      const position = flipped ? 89 - visual : visual;
      const piece = match.board[position];
      const covered=!!piece&&!!match.covered?.[piece];
      const token = piece ? covered?'暗':characters[piece.slice(0,2)] : '';
      const changed = match.last?.from === position || match.last?.to === position;
      const checked = match.check && !table.result && piece?.startsWith(match.turn+'k');
      return `<button type="button" class="mm-xq-cell ${changed?'last':''} ${targets.has(position)?'target':''}" data-cell="${position}"
        tabindex="${position===focus?0:-1}" aria-pressed="${selected===position}"
        aria-label="${fileName[position%9]}路，第${Math.floor(position/9)+1}排${piece?'，'+(piece[0]==='r'?'红':'黑')+token:'，空格'}${targets.has(position)?'，可以落子':''}">
        ${piece?`<span class="mm-xq-piece ${piece[0]==='r'?'red':'black'} ${checked?'checked':''} ${covered?'covered':''} ${match.last?.revealed&&match.last.to===position?'revealed':''}">${covered?'':`<b>${token}</b>`}</span>`:''}</button>`;
    }).join('')}
  </div>`;
}

function resultHtml(table:Table) {
  const result = table.result;
  if (!result) return '';
  const winners = result.winners.map(index => escape(table.participants[index].name)).join('、');
  const title = winners ? winners+' 获胜' : ['abandoned','cancelled'].includes(result.reason) ? '对局已结束' : '和局';
  const directions = result.rotation.map(entry => {
    const incoming = table.seats.find(place=>place?.id===entry.in)?.name;
    const outgoing = table.participants.find(person=>person.id===entry.out)?.name;
    return incoming && outgoing ? `${escape(incoming)} 接替 ${escape(outgoing)}` : '';
  }).filter(Boolean).join('、');
  const points = result.points?.map((point,i)=>`<li><span>${escape(table.participants[i]?.name)}</span><b>${point>0?'+':''}${point}</b></li>`).join('');
  const next = result.nextDealer!=null ? `<div class="mm-bj-next">下一局庄家 · <b>${escape(table.participants[result.nextDealer]?.name)}</b>
    <small>${result.dealerChange?(table.game==='blackjack'?'本局最先出特殊牌':'按本局牌况换庄'):'连庄'}</small></div>`:'';
  const pots = result.pots?.map((pot,i)=>`<li><span>${i?'边池 '+i:'主池'} · ${escape(pot.winners.map(seat=>table.participants[seat]?.name).join('、'))}</span><b>${pot.amount}</b></li>`).join('');
  return `<div class="mm-xq-result" role="status"><strong>${title}</strong><span>${result.spring?'春天 · ':''}${reasonNames[result.reason]??'对局结束'}${directions?' · '+directions:''}</span>
   ${stakeResult(table.stake)?`<small>${escape(stakeResult(table.stake))}</small>`:''}
   ${points?`<ul aria-label="本局积分">${points}</ul>`:''}${pots?`<ul aria-label="底池分配">${pots}</ul>`:''}${next}</div>`;
}

function catalog(state:Snapshot, picked:Game, exchange:boolean,draft:StakeDraft,aiFill:boolean) {
  const disabled = !state.isHost||!state.connected||state.busy;
  const capacity=tableCapacity(picked,state.onlineCount);
  const remaining=capacity-state.onlineCount;
  const tableLabel=aiFill?'AI 自动补齐空位':remaining>0?`${capacity} 人桌 · 还差 ${remaining} 人`:
    `${capacity} 人桌${remaining<0?` · ${-remaining} 人可观战`:''}`;
  return `<div class="mm-gm-catalog">
    <div class="mm-gm-games" role="group" aria-label="选择游戏">
    ${Object.entries(catalogTitles).filter(([id])=>isGameAvailable(id)).map(([id,item])=>`<button type="button" class="mm-gm-feature" data-game-act="choose:${id}"
      data-game-card="${id}" aria-pressed="${id===picked}" ${disabled?'disabled':''}>
      <span class="mm-gm-feature-art" aria-hidden="true"><i>${item.art[0]}</i><i>${item.art[1]}</i></span>
      <span><strong>${item.name}</strong><small>${item.range} · ${item.style}</small></span>
    </button>`).join('')}
    </div>
    ${state.isHost?`
      ${picked==='sichuan'?`<button type="button" data-game-act="exchange" class="mm-gm-arena" role="switch" aria-checked="${exchange}">
      <span><strong>换三张</strong><small>定缺前从手牌选三张同门牌交换。</small></span><i aria-hidden="true"></i></button>`:''}
      <button type="button" data-game-act="ai-fill" class="mm-gm-arena" role="switch" aria-checked="${aiFill}">
      <span><strong>AI 填补空位</strong><small>练习桌按游戏积分结算</small></span><i aria-hidden="true"></i></button>
      ${aiFill?'':stakeForm(picked,draft,state.currency)}
      <div class="mm-gm-open">
      <span>${tableLabel}</span>
      ${gameButton('open','开桌',{primary:true,disabled})}</div>`
      :'<p class="mm-gm-hint">等待房主开桌，开桌后自动安排座位。</p>'}
  </div>`;
}

const chessRules = '<p>红方先走。将死或困毙判负，可提和与认输。30 回合无吃子判和。</p><p>同一着法循环连续发生三次时，单方连续将军或长捉同一枚无保护棋子判负，其余情况判和。掉线时暂停走棋并保留席位 60 秒。</p>';
const jieqiRules = '<p>将帅明置，双方各十五枚暗子分别洗匀。暗子按起始位置的兵种走第一步后翻开，被吃的暗子立即翻明，计入吃子栏。明士可斜走一格，明象可斜走两格，均可过河。</p><p>同一枚棋子连续长将或长捉同一目标，第七次禁着。40 回合无吃子判和。满七回合后轮到自己才能认输或提和。</p>';
const chessTimingRule = '<p>每步先有 30 秒，超过后从该方的 180 秒总时中扣除。总时全局累计，用尽判负。</p>';
const cardRules = {
  sevens:'黑桃 7 首出。同花色按 A（1）到 K（13）接相邻牌。有牌能接时必须出，无牌可接时扣一张。所有手牌清空后按扣分差结算。',
  landlord:'三人各发 17 张，按顺序不叫或报 1 至 3 分。最高者为地主，公开并收取 3 张底牌。都不叫则重发。跟牌须同型压过，炸弹和火箭可跨牌型。叫分、炸弹、火箭及春天影响积分。地主对两名农民，任一农民先出完即农民方胜。',
  fast:'2–4 人用 54 张牌。每人先发 5 张，庄家首出前摸一张。普通牌同型同张数接下一点。三张及以上同点牌为炸弹，张数优先，同张数比点数，双王最大。',
  holdem:'每手起始 100 筹码，盲注 1 / 2，按钮每手顺移。双人时按钮位是小盲，翻牌前先行动，翻牌后大盲先行动。全下可小于最小加注，未达到完整加注幅度时已行动者不能再加注。边池分开结算，平分余筹从按钮左手起发。',
  blackjack:'A 取 1 或 11，大小王取 0 或 10。A 加 10、J、Q、K 或王是开局杰克，2 倍。开局双王 10 倍，三张 7 是七小龙 7 倍，第五张不爆是五小龙 5 倍，第五张爆牌罚 5 倍。首局掷骰定庄，最先出五小龙、七小龙或双王的玩家下一局坐庄，杰克不换庄。',


};
const tableExtraRules:Partial<Record<Game,string>>={
  fast:'跟牌时可压牌，也可主动过牌。其余玩家连续都过牌后，本轮结束，由最后出牌者起按逆时针每人摸一张，余牌摸完即止，再由该玩家领出。庄家最后单出一张王时须先补一张。先出完手牌者获胜。按剩牌计分，没出过牌翻倍，被炸翻倍，两者可叠加。同一局被多次炸仍只翻一次。',
  holdem:'五张公共牌中任选，与两张底牌一起取最强的五张牌。弃牌者的底牌始终保密。只剩一名玩家时无需摊牌。',
  blackjack:'庄家首发杰克时，闲家杰克打平，双王赢 10 倍，其他闲家可认输（输 2 倍）或直接补三张挑战五小龙（成功赢 5 倍，爆牌输 5 倍）。普通回合每手基础 10 分，前两张可加倍并只补一张。同牌面可分牌一次，分 A 每手只发一张，分牌后的两张 21 不算杰克。点数按不爆的最高值计，庄家满 17 停。',


};

export function createGameRoom(host:Window, callbacks:Callbacks) {
  const doc = host.document, dialog = doc.createElement('dialog');
  dialog.className = 'mm-lobby mm-game-dialog';
  dialog.setAttribute('aria-labelledby', 'mm-game-heading');
  dialog.innerHTML = `<style>@font-face{font-family:MieMieBoardInk;src:url("${boardInk}") format("truetype");font-weight:700;font-display:swap}${classicCardStyles}</style><header class="mm-gm-head">
    <div><h2 id="mm-game-heading" tabindex="-1">游戏室</h2><p data-game-subtitle></p></div>
    <button type="button" data-game-act="sound" aria-pressed="false">音效</button>
    </header>
    <div class="mm-scroll mm-gm-body"></div>
    <div class="mm-gm-error" role="status" hidden></div>
    <footer class="mm-gm-footer">
      <button type="button" data-game-act="hide">
        <span class="mm-gm-turn-icon" hidden>${toolIcon('action')}</span>
        <span class="mm-gm-footer-label">收起游戏室</span>
        <span class="mm-gm-turn-hint" hidden>轮到你行动</span>
        <span class="mm-gm-turn-flash" aria-hidden="true">
          <span class="mm-gm-flash-bloom"></span>
          <span class="mm-gm-flash-core"></span>
          <span class="mm-gm-flash-glints"></span>
        </span>
      </button>
    </footer>`;
  doc.body.append(dialog);
  const title = dialog.querySelector<HTMLElement>('#mm-game-heading')!;
  const subtitle = dialog.querySelector<HTMLElement>('[data-game-subtitle]')!;
  const soundToggle = dialog.querySelector<HTMLButtonElement>('[data-game-act="sound"]')!;
  const body = dialog.querySelector<HTMLElement>('.mm-gm-body')!;
  const error = dialog.querySelector<HTMLElement>('.mm-gm-error')!;
  const footerButton = dialog.querySelector<HTMLButtonElement>('.mm-gm-footer button')!;
  const footerLabel = footerButton.querySelector<HTMLElement>('.mm-gm-footer-label')!;
  const turnIcon = footerButton.querySelector<HTMLElement>('.mm-gm-turn-icon')!;
  const turnHint = footerButton.querySelector<HTMLElement>('.mm-gm-turn-hint')!;
  const turnFlash = footerButton.querySelector<HTMLElement>('.mm-gm-turn-flash')!;
  const flashBloom = turnFlash.querySelector<HTMLElement>('.mm-gm-flash-bloom')!;
  const flashCore = turnFlash.querySelector<HTMLElement>('.mm-gm-flash-core')!;
  const flashGlints = turnFlash.querySelector<HTMLElement>('.mm-gm-flash-glints')!;
  const motion = createDialogMotion(dialog);
  const boardTravel=tableMotion(dialog,body);
  const sound = createGameSound(host);
  let footerFlash:Animation[] = [];
  let state:Snapshot|null = null;
  let origin:HTMLElement|null = null, returnFocus:(()=>void)|null = null;
  let exchange = false, selected = -1, focusCell = 76, rendered = '', localError = '';
  let picked:Game = 'xiangqi';
  let draft=newStakeDraft(), aiFill=false;
  let desk:ReturnType<typeof mountCardTable>|undefined, deskId='', deskMenuMarkup='';
  let mahjongDesk:ReturnType<typeof mountMahjong>|undefined;
  let readyMarkup='';
  let tableMenuOpen=false, tableRulesOpen=false;
  let audioFailed=false;
  let rulesExit:ReturnType<typeof createDialogMotion>|undefined;
  function audioStatus(status:string,failed:boolean){
    soundToggle.title=status;
    audioFailed=failed;
    if(!sound.muted())soundToggle.textContent=failed?'点击恢复声音':'音效开启';
  }
  function clearDesk(){
    desk?.destroy();desk=undefined;
    mahjongDesk?.destroy();mahjongDesk=undefined;
    deskId='';deskMenuMarkup='';readyMarkup='';
    audioFailed=false;soundToggle.removeAttribute('title');
  }
  let chosenCards = new Set<number>();
  let wildRanks:Record<number,number>={};
  let tick:number|undefined;

  const canPlay = (table:Table) => table.phase === 'playing' && table.mySeat >= 0 && !!state?.connected && !state.busy
    && table.seats.every((seat,i)=>seat?.online||seatDone(table,i))
    && (mahjongMatch(table)?!!mahjongMatch(table)?.options.length:currentSeat(table)===table.mySeat);

  const waitingForReplay=(table:Table)=>!!table.seats[table.mySeat]?.ready
    && !table.seats.every(seat=>seat?.online&&seat.ready);

  function nextRound(action:'leave'|'replay'){
    const t=state?.table;
    if(!t||t.phase!=='finished')return;
    if(action==='replay')callbacks.send('replay',{acceptStake:!!t.stake});
    else if(state!.isHost)callbacks.send('close');
    else {callbacks.send('leave-seat');hide();}
  }

  function readyPanel(table:Table,slot=false){
    if(!isGameAvailable(table.game))return `<div class="mm-table-ready"><span>该游戏暂停开放</span>
      ${state?.isHost?gameButton('close','收桌'):''}</div>`;
    const seat=table.seats[table.mySeat], busy=!state?.connected||state.busy;
    const count=table.seats.filter(s=>s?.ready&&s.online).length;
    return `<section class="mm-table-ready" aria-label="桌上准备" ${slot?'slot="table-ready"':''}>
      <strong>等待开局</strong><small>${count} / ${table.seats.length} 席已准备</small>
      <div>${seat?gameButton('ready',seat.ready?'取消准备':table.stake?'确认押注并准备':'准备',{primary:!seat.ready,disabled:busy||!seat.ready&&!!table.stake?.mine?.reason}):''}
      ${state?.isHost?gameButton('start','开始对局',{primary:count===table.seats.length,disabled:busy||count!==table.seats.length}):''}</div>
      ${state?.isHost?gameButton('close','收桌',{disabled:busy}):''}</section>`;
  }

  function tableMenu(table:Table, slot=false, includeBench=slot){
    if(table.phase==='finished')return '';
    const {isHost,busy,connected}=state!;
    const disabled=busy||!connected;
    const chair=table.mySeat;
    const chess=chessMatch(table);
    const blackjack=blackjackMatch(table);
    const mahjong=mahjongMatch(table);
    const mine=chair===0?'r':'b';
    const restricted=table.game==='jieqi'&&!!chess&&(chess.ply<14||chess.turn!==mine);
    const options:string[]=[];
    if(table.phase==='playing'&&chair>=0){
      if(chess){
        const offer=chess.drawOffer;
        const offline=table.seats.some((seat,i)=>seat&&!seat.online&&!seatDone(table,i));
        options.push(gameButton('draw',offer&&offer!==mine?'接受和棋':offer===mine?'已提和':'提和',
          {disabled:disabled||offline||offer===mine||restricted}));
      }
      const mayResign=table.game!=='holdem'&&(!blackjack||blackjack.dealer!==chair&&!blackjack.dealerJack);
      if(mayResign&&!seatDone(table,chair)){
        const label=table.game==='riichi'?'退出东风场':blackjack||mahjong?'退出本局':'认输';
        options.push(gameButton('resign',label,{disabled:disabled||restricted}));
      }
    }
    const spectators=table.spectators.map(person=>escape(person.name)).join('、');
    if(isHost&&(!includeBench||spectators)){
      options.push(gameButton('arena',table.arena?'关闭擂台':'开启擂台',{disabled:disabled||!spectators}));
    }
    if(includeBench&&spectators)options.push('<p>观战 · '+spectators+'</p>');
    if(table.stake)options.push(stakePanel(table.stake,table.phase==='playing'));
    if(!options.length)return '';
    return `<div class="mm-table-menu" data-table-menu ${slot?'slot="table-menu"':''}>
      <button type="button" data-game-act="table-menu" aria-label="桌上菜单" aria-controls="mm-table-menu"
        aria-expanded="false"><i aria-hidden="true"></i></button>
      <div class="mm-table-menu-panel" id="mm-table-menu" role="group" aria-label="桌上操作" hidden>
        ${options.join('')}
      </div></div>`;
  }

  let menuExit:Animation|undefined;
  function syncTableMenu(focus=false){
    const menu=body.querySelector('[data-table-menu]');
    if(!menu){tableMenuOpen=false;return;}
    const trigger=menu.querySelector<HTMLButtonElement>('[data-game-act="table-menu"]')!;
    const panel=menu.querySelector<HTMLElement>('.mm-table-menu-panel')!;
    trigger.setAttribute('aria-expanded',String(tableMenuOpen));
    if(tableMenuOpen){
      menuExit?.cancel();menuExit=undefined;
      panel.hidden=false;panel.inert=false;
    }else if(focus&&!panel.hidden&&!host.matchMedia('(prefers-reduced-motion: reduce)').matches){
      menuExit?.cancel();
      panel.inert=true;
      const leaving=menuExit=panel.animate([{opacity:1,scale:'1'},{opacity:0,scale:'.965'}],
        {duration:105,easing:'ease-in'});
      void leaving.finished.then(()=>{
        if(menuExit===leaving){menuExit=undefined;panel.hidden=true;}
      },()=>{});
    }else{panel.hidden=true;}
    if(focus){
      const control=tableMenuOpen?panel.querySelector<HTMLButtonElement>('button:enabled')??trigger:trigger;
      control.focus({preventScroll:true});
    }
  }

  function boardRules(table:Table){
    if(!tableRulesOpen||mahjongGame(table.game))return '';
    const game=table.game;
    const content=game==='xiangqi'?chessRules:game==='jieqi'?jieqiRules:
      `<p>${cardRules[game]}</p>${tableExtraRules[game]?`<p>${tableExtraRules[game]}</p>`:''}`;
    const timing=chessGame(table)?chessTimingRule:'';
    return `<div class="mm-board-rules-layer">
      <button type="button" tabindex="-1" class="mm-board-rules-scrim" data-game-act="table-rules" aria-label="关闭规则"></button>
      <section id="mm-board-rules" class="mm-board-rules" role="dialog" aria-label="本桌规则">
        <header><strong>本桌规则</strong>${gameButton('table-rules','关闭',{attrs:'data-rules-close'})}</header>
        <div class="mm-board-rules-copy" tabindex="0">${content}${timing}</div>
      </section></div>`;
  }

  function showTable(table:Table,notice:string) {
    const {connected, busy} = state!;
    const disabled = !connected || busy;
    const playing = table.phase === 'playing';
    const openSeats = table.seats.filter(seat=>!seat).length;
    const offline = table.seats.find((seat,i)=>seat&&!seat.online&&!seatDone(table,i));
    const chess = chessMatch(table), cards = cardMatch(table), isChess = chessGame(table);
    const holdem=holdemMatch(table), blackjack=blackjackMatch(table);
    const canStart = table.seats.every(seat=>seat?.ready && seat.online);
    const turnLabel = isChess ? '走棋' : holdem?'下注':blackjack?'选牌动作':cards?.stage==='bid'?'叫分':'出牌';
    const playerLabel = isChess?'棋手':'玩家';
    let status = openSeats ? `还差 ${openSeats} 位${playerLabel}` : canStart ? '已就绪 · 等待房主开局' : `等待${playerLabel}准备`;
    if (playing) {
      const turn = currentSeat(table);
      const activeName = table.seats[turn]?.name;
      const activeLabel = isChess ? `${colors[turn]}${turnLabel} · ${escape(activeName)}`
        : blackjack? `等待 ${escape(activeName)} ${blackjack.dealerJack?'选择是否挑战':'要牌或停牌'}` : `${escape(activeName)} ${turnLabel}`;
      status = offline ? `等待 ${escape(offline.name)} 重连 <span data-game-clock></span>`
        : canPlay(table) ? blackjack?(blackjack.dealerJack?'轮到你 · 决定是否挑战':'轮到你 · 要牌或停牌'):`轮到你${turnLabel}` : activeLabel;
      if (!offline && chess?.check) status += ' · 将军';

    }
    if (!connected) status = '正在连接房主';
    const bench = table.spectators.map(person=>escape(person.name)).join('、');
    const seats = table.seats.map((seat,index)=>seatCard(seat,index,table));
    const names=table.participants.map(player=>player.name);
    const wildOptions=cards?.deckCount!=null&&canPlay(table)?[52,53].filter(card=>chosenCards.has(card)).map(card=>
      `<details class="mm-fast-wild" data-detail="wild-${card}"><summary>${card===52?'小王':'大王'} · ${rankLabels[wildRanks[card]]??'自动'}</summary>
        <div>${['自动',...rankLabels.slice(0,13)].map((rank,index)=>gameButton('wild:'+card+':'+(index-1),rank,
          {primary:(wildRanks[card]??-1)===index-1})).join('')}</div></details>`).join(''):'';
    const cardControls = cards && playing && (cards.stage==='bid'
      ? cards.bids?.map(points=>gameButton('bid:'+points,points?`叫 ${points} 分`:'不叫',{disabled:!canPlay(table),primary:points===3})).join('')
      : table.mySeat>=0?gameButton('pass','过牌',{disabled:!canPlay(table)||!cards.canPass})
        +gameButton('hint','提示',{disabled:!canPlay(table)||!cards.hint.length})
        +gameButton('cards','出牌',{disabled:!canPlay(table)||!chosenCards.size,primary:true}):'');
    const controls=cardControls;
    const turnControls=controls?`<div class="mm-gm-controls mm-card-actions">${wildOptions}${controls}</div>`:'';
    const seatsAndTable = isChess ? `<div class="mm-xq-table"><div class="mm-xq-match">
       ${seats[table.mySeat===1?0:1]}<div class="mm-xq-board-slot">${chess ? boardHtml(table,selected,focusCell,canPlay(table))
        : '<div class="mm-xq-idle" aria-hidden="true"><span>楚河</span><i></i><span>汉界</span></div>'}</div>${seats[table.mySeat===1?1:0]}
      </div></div>` :
      cardTable({felt:cardSurface(table.game,cards,names),hand:cards?privateHand(cards,chosenCards,canPlay(table)&&cards.stage==='cards'):''},seats,turnControls);
    const finished=table.phase==='finished';
    const waiting=waitingForReplay(table);
    const hasClock=playing&&!offline&&connected&&isChess&&table.chessClock?.freeUntil!=null;
    return `
      <div class="mm-board-head">
        <div class="mm-board-title"><strong>${catalogTitles[table.game].name}</strong>
          ${gameButton('table-rules','规则',{attrs:`aria-haspopup="dialog" aria-controls="mm-board-rules" aria-expanded="${tableRulesOpen}"`})}
          ${tableMenu(table)}</div>
        <div class="mm-board-state"><div class="mm-board-meta"><small>${table.mySeat>=0?seatName(table,table.mySeat):table.waiting?'下一局入座':'观战'}${playing?` · 第 ${table.round} 局`:''}</small>
          ${bench&&!finished?`<span class="mm-gm-queue" title="${bench}">${table.arena?'擂台等候':'观战'} · ${bench}</span>`:''}</div>
          ${!finished?`<div class="mm-gm-status mm-board-turn" ${canPlay(table)?'data-your-turn':''}><span role="status">${notice?escape(notice):status}</span>
            ${hasClock?'<span class="mm-board-clock" data-board-clock role="timer"></span>':''}</div>`:''}
        </div>
      </div>
      <div class="mm-table-scene">
        <div class="mm-board-playfield">${seatsAndTable}</div>
        ${table.phase==='seating'?readyPanel(table):''}
        ${finished?`<section class="mm-table-outcome">${resultHtml(table)}
          <div>${gameButton('leave-result','离开牌桌')}${gameButton('replay',waiting?'已准备 · 等待队友':'再来一局',
            {primary:true,disabled:disabled||waiting||!table.canReplay})}</div></section>`:''}
      </div>
      ${boardRules(table)}`;
  }

  function updateClock() {
    const table=state?.table;
    const now=Date.now();
    const seconds=(ms:number)=>Math.max(0,Math.ceil(ms/1000));
    const indicator=body.querySelector<HTMLElement>('[data-board-clock]');
    if(table?.chessClock) {
      const {freeUntil,bank}=table.chessClock;
      const turn=currentSeat(table);
      for(const slot of body.querySelectorAll<HTMLElement>('[data-chess-bank]')) {
        const seat=Number(slot.dataset.chessBank);
        const charge=turn===seat&&freeUntil!==null?Math.max(0,now-freeUntil):0;
        const left=seconds(bank[seat]-charge);
        slot.textContent=`${Math.floor(left/60)}:${String(left%60).padStart(2,'0')}`;
      }
      if(indicator&&freeUntil!==null) {
        indicator.textContent=now<freeUntil?`步时 ${seconds(freeUntil-now)} 秒`:'正在扣总时';
        indicator.toggleAttribute('data-low',freeUntil-now<=5000);
      }
    }
    const clock = body.querySelector<HTMLElement>('[data-game-clock]');
    if (!clock) return;
    const deadlines = table?.seats.flatMap((seat,index)=>seat?.offlineUntil&&!table.withdrawn.includes(index)
      ? [seat.offlineUntil] : []) ?? [];
    clock.textContent = deadlines.length ? `· ${seconds(Math.min(...deadlines)-now)} 秒` : '';
  }

  function clearFooterFlash() {
    for (const animation of footerFlash) animation.cancel();
    footerFlash = [];
    footerButton.style.removeProperty('--mm-gm-charge-delay');
  }

  function playFooterFlash() {
    if (doc.hidden || host.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof turnFlash.animate !== 'function') return;
    const width = turnFlash.offsetWidth;
    const iconWidth = turnIcon.offsetWidth;
    if (!width || !iconWidth) return;
    turnFlash.style.left = `${turnIcon.offsetLeft + iconWidth / 2}px`;
    const coreScale = 56 / width;
    const timing = {duration:1120};
    footerButton.style.setProperty('--mm-gm-charge-delay', '690ms');
    footerFlash = [
      flashBloom.animate([
        {opacity:0, transform:'scale(.8,.69)', offset:0, easing:'ease-out'},
        {opacity:1, transform:'scale(.99,1.02)', offset:.105, easing:'ease-out'},
        {opacity:.90, transform:'scale(1.02,1.08)', offset:.26, easing:'ease-in-out'},
        {opacity:.24, transform:'scale(.48,.92)', offset:.57, easing:'ease-out'},
        {opacity:0, transform:`scale(${coreScale},.66)`},
      ], timing),
      flashCore.animate([
        {opacity:0, transform:'scale(.82,.72)', offset:0, easing:'ease-out'},
        {opacity:1, transform:'scale(1,1.03)', offset:.055, easing:'ease-in-out'},
        {opacity:.97, transform:'scale(1,.97)', offset:.25, easing:'cubic-bezier(.43,0,.30,1)'},
        {opacity:.76, transform:`scale(${coreScale},.65)`, offset:.72, easing:'ease-out'},
        {opacity:0, transform:`scale(${coreScale * .52},.44)`},
      ], timing),
      flashGlints.animate([
        {opacity:0, transform:'scale(1.02,1)', offset:.08, easing:'ease-out'},
        {opacity:.56, transform:'scale(.96,1)', offset:.23, easing:'ease-in-out'},
        {opacity:.66, transform:'scale(.72,.97)', offset:.46, easing:'cubic-bezier(.36,0,.4,1)'},
        {opacity:0, transform:`scale(${coreScale},.64)`, offset:.76},
        {opacity:0, transform:`scale(${coreScale},.64)`},
      ], timing),
    ];
  }

  function paint(entering = false) {
    if (!dialog.open || !state) return;
    const footerAction = state.rpTurn ? 'story' : 'hide';
    if (footerButton.dataset.gameAct !== footerAction) {
      clearFooterFlash();
      footerButton.dataset.gameAct = footerAction;
      footerLabel.textContent = state.rpTurn ? '返回剧情' : '收起游戏室';
      turnIcon.hidden = turnHint.hidden = !state.rpTurn;
      if (state.rpTurn && !entering) playFooterFlash();
    }
    soundToggle.setAttribute('aria-pressed', String(!sound.muted()));
    soundToggle.textContent = sound.muted() ? '音效已关闭' : audioFailed?'点击恢复声音':'音效开启';
    const notice = localError || state.error;
    error.hidden = !notice || !!state.table;
    error.textContent = notice;
    const table = state.table;
    if(table){
      dialog.dataset.game=table.game;
      dialog.dataset.tablePhase=table.phase;
      dialog.dataset.tableSeats=String(table.seats.length);
    }else{
      delete dialog.dataset.game;
      delete dialog.dataset.tablePhase;
      delete dialog.dataset.tableSeats;
    }
    subtitle.textContent = table ? catalogTitles[table.game].name+' · '+(table.arena?'擂台':'好友桌') : '选一张桌，等故事继续';
    const key = JSON.stringify([table, state.connected, state.isHost, state.busy, state.currency, state.onlineCount, draft, exchange, aiFill, tableRulesOpen, notice, selected, picked,[...chosenCards],wildRanks]);
    if (rendered === key) return;
    rendered = key;
    const active = body.contains(doc.activeElement) ? doc.activeElement as HTMLElement : null;
    const opened = [...body.querySelectorAll<HTMLDetailsElement>('details[open]')].map(item=>item.dataset.detail);
    const scroll = body.scrollTop;
    if(table&&mahjongGame(table.game)){
      if(!mahjongDesk||deskId!==table.id){
        clearDesk();
        body.innerHTML='<div class="mm-desk-stage"></div>';
        mahjongDesk=mountMahjong(body.firstElementChild as HTMLElement,{
          sound:!sound.muted(),audioContext:sound.unlock,onAudioStatus:audioStatus,
          onAction:action=>callbacks.send('play',action),
          onRoundAction:(action,control)=>tableAction(action,control),
        });
        deskId=table.id;
      }
      const {connected,busy,isHost}=state;
      const match=mahjongMatch(table);
      const offline=table.phase==='playing'&&table.seats.find((seat,index)=>seat&&!seat.online&&!seatDone(table,index));
      const waitingFor=!connected?'正在连接房主':offline?`等待 ${offline.name} 重连`:undefined;
      const players=table.phase==='seating'?table.seats.map(seat=>seat?.name??null):table.participants.map(player=>player.name);
      mahjongDesk.update({game:table.game,id:table.id,round:table.round,mySeat:table.mySeat,phase:table.phase,players,match,
        result:table.result,canAct:canPlay(table),turnDeadline:waitingFor?null:match?.pending?.until??table.turnDeadline,
        canLeave:connected&&!busy&&(table.phase==='finished'||match?.stage==='between'&&(isHost||table.mySeat>=0)),
        canReplay:!!table.canReplay&&connected&&!busy,replayReady:waitingForReplay(table),
        settlementNote:stakeResult(table.stake),message:notice,waitingFor,exchange:table.settings?.exchange});
      const stage=body.firstElementChild!;
      const menuMarkup=tableMenu(table,true);
      if(menuMarkup!==deskMenuMarkup){
        stage.querySelector('[data-table-menu]')?.remove();
        stage.insertAdjacentHTML('beforeend',menuMarkup);
        deskMenuMarkup=menuMarkup;
      }
      syncTableMenu();
      const ready=table.phase==='seating'?readyPanel(table,true):'';
      if(ready!==readyMarkup){
        stage.querySelector('[slot="table-ready"]')?.remove();
        stage.insertAdjacentHTML('beforeend',ready);
        readyMarkup=ready;
      }
      return;
    }
    if(table&&cardTables.has(table.game)&&!(table.game==='sevens'&&table.match&&!('coveredCounts' in table.match))){
      if(!desk||deskId!==table.id){
        clearDesk();
        body.innerHTML='<div class="mm-desk-stage"></div><div class="mm-desk-ready"></div>';
        desk=mountCardTable(body.firstElementChild as HTMLElement,{
          sound:!sound.muted(), audioContext:sound.unlock, onAudioStatus:audioStatus,
          onAction:action=>callbacks.send('play',action),
          onRoundAction:nextRound,
        });
        deskId=table.id;
      }
      const players=table.phase==='seating'?table.seats.map(p=>p?.name??null):table.participants.map(p=>p.name);
      desk.update({game:table.game as GameId,id:table.id,round:table.round,mySeat:table.mySeat,phase:table.phase,players,
        match:table.match as CardTableSnapshot['match'],result:table.result,canAct:canPlay(table),turnDeadline:table.turnDeadline,replayReady:waitingForReplay(table),canReplay:table.canReplay&&!state.busy&&state.connected,settlementNote:stakeResult(table.stake),message:notice});
      const menuMarkup=tableMenu(table,true);
      if(menuMarkup!==deskMenuMarkup){
        const stage=body.firstElementChild!;
        stage.querySelector('[data-table-menu]')?.remove();
        stage.insertAdjacentHTML('beforeend',menuMarkup);
        deskMenuMarkup=menuMarkup;
      }
      syncTableMenu();
      const tools=body.lastElementChild!;
      const markup=table.phase==='seating'?readyPanel(table):'';
      if(tools.innerHTML!==markup)tools.innerHTML=markup;
      return;
    }
    clearDesk();
    body.innerHTML = table ? '<section class="mm-board-stage">'+showTable(table,notice)+'</section>' : catalog(state,picked,exchange,draft,aiFill);
    boardTravel.refresh();
    if(table)syncTableMenu();
    for(const details of body.querySelectorAll<HTMLDetailsElement>('details')) details.open=opened.includes(details.dataset.detail);
    body.scrollTop = scroll;
    if (active) {
      const replacement = [...body.querySelectorAll<HTMLElement>('button, summary, input, textarea')].find(control =>
        active.id ? control.id===active.id
          : active.tagName === 'SUMMARY' ? control.tagName === 'SUMMARY'&&control.parentElement?.dataset.detail===active.parentElement?.dataset.detail
          : active.dataset.cell!=null ? control.dataset.cell === active.dataset.cell
          : active.dataset.card!=null ? control.dataset.card === active.dataset.card
          : control.dataset.gameAct === active.dataset.gameAct);
      if (replacement && !replacement.hasAttribute('disabled')) replacement.focus({preventScroll:true});
      else title.focus({preventScroll:true});
    }
    updateClock();
  }

  function finishClose(toStory:boolean) {
    clearFooterFlash();
    motion.reset();boardTravel.clear();clearDesk();rulesExit?.reset();rulesExit=undefined;
    tableMenuOpen=false;tableRulesOpen=false;rendered='';syncTableMenu();
    host.clearInterval(tick);
    tick = undefined;
    closeLobbyModal(dialog);
    if (toStory) callbacks.backToStory();
    else if (origin?.isConnected) origin.focus({preventScroll:true});
    else returnFocus?.();
    origin = null;
    returnFocus = null;
  }

  function hide(toStory = false) {
    if (dialog.open) motion.exit(()=>finishClose(toStory));
  }

  function toggleBoardRules(){
    if(rulesExit)return;
    const panel=body.querySelector<HTMLElement>('.mm-board-rules');
    const close=()=>{
      rulesExit=undefined;
      tableRulesOpen=false;
      paint();
      body.querySelector<HTMLElement>('.mm-board-title [data-game-act=table-rules]')?.focus({preventScroll:true});
    };
    if(tableRulesOpen&&panel){
      rulesExit=createDialogMotion(panel);
      rulesExit.exit(close);
      return;
    }
    tableRulesOpen=true;
    tableMenuOpen=false;
    paint();
    body.querySelector<HTMLElement>('[data-rules-close]')?.focus({preventScroll:true});

  }

  async function resign(table:Table, control:HTMLElement) {
    const accepted = await callbacks.confirm(table.game==='sichuan'
      ? {title:'退出本局',description:'开局选牌时退出将结束本局。打牌中退出会向仍在打牌的玩家各付 8 分。',confirm:'退出',danger:true}
      : table.game==='riichi'
      ? {title:'退出东风场',description:'退出后结束整桌，已经结算的手牌保留积分。',confirm:'退出',danger:true}
      : table.game==='blackjack'
      ? {title:'退出本局',description:'未完成的手牌按当前基础积分判负。',confirm:'退出',danger:true}
      : {title:'确认认输',description:'对手赢得本局。擂台会按队列换人。',confirm:'认输',danger:true},control);
    if(accepted&&dialog.open&&state?.table?.id===table.id&&state.table.round===table.round&&state.table.phase==='playing'){
      tableMenuOpen=false;syncTableMenu(true);
      callbacks.send('resign');
    }else if(tableMenuOpen&&!control.isConnected)syncTableMenu(true);
  }

  function tableAction(action:'leave'|'replay', control:HTMLElement) {
    localError='';
    const table=state?.table;
    if(!table) return;
    if(table.phase==='finished'&&action==='leave'&&table.mySeat<0&&!state?.isHost) hide();
    else if(table.phase==='finished') nextRound(action);
    else if(action==='leave'&&table.mySeat>=0&&!seatDone(table,table.mySeat)) return resign(table,control);
  }

  async function dispatch(control:HTMLElement) {
    if (!state) return;
    const act = control.dataset.gameAct;
    if (act === 'table-rules') {toggleBoardRules();return;}
    if (act === 'table-menu') {tableMenuOpen=!tableMenuOpen;syncTableMenu(true);return;}
    if (act === 'hide' || act === 'story') { hide(act === 'story'); return; }
    if (act === 'ai-fill') {aiFill=!aiFill;paint();return;}
    if (act === 'sound') {
      if(!audioFailed)sound.toggle();
      audioFailed=false;
      const tableAudio=desk??mahjongDesk;
      tableAudio?.setSound(!sound.muted());
      if(!sound.muted()){tableAudio?.unlockSound();void tableAudio?.previewSound();}
      paint();return;
    }
    if (act === 'exchange') { exchange = !exchange; paint(); return; }
    if (act === 'stake') {draft.enabled=!draft.enabled;paint();return;}
    if (act?.startsWith('stake:')) {
      const choice=act.slice(6);
      draft.choice=choice==='custom'?'custom':Number(choice);
      paint();
      return;
    }
    if (act?.startsWith('choose:')) {
      const selection=act.slice(7);
      if(!isGameAvailable(selection))return;
      picked = selection as Game;
      paint();
      return;
    }
    if (!act && control.dataset.cell === undefined && control.dataset.card === undefined) return;
    localError = '';
    sound.unlock();
    const table = state.table;
    const chess = table && chessMatch(table), cards = table && cardMatch(table);
    try {
      if (control.dataset.cell !== undefined && table && chess && canPlay(table)) {
        const position = Number(control.dataset.cell);
        focusCell = position;
        const piece = chess.board[position];
        if (piece?.[0] === chess.turn) selected = selected === position ? -1 : position;
        else if (selected >= 0 && chessTargets(table,selected).includes(position)) {
          callbacks.send('play',{from:selected,to:position});
          selected = -1;
        } else selected = -1;
      } else if (table && cards && canPlay(table) && control.dataset.card !== undefined) {
        const card = Number(control.dataset.card);
        if (chosenCards.has(card)) {chosenCards.delete(card);delete wildRanks[card];}
        else if (table.game==='sevens') chosenCards = new Set([card]);
        else chosenCards.add(card);
      } else if (act === 'hint' && cards) {
        chosenCards = new Set(cards.hint);
        wildRanks={...cards.hintWildRanks};
      } else if (act?.startsWith('wild:')) {
        const [,card,rank]=act.split(':').map(Number);
        if (rank<0) delete wildRanks[card];
        else wildRanks[card]=rank;
        const options=control.closest('details');
        if (options) {options.open=false;options.querySelector('summary')?.focus();}
      } else if (act === 'cards') callbacks.send('play',{kind:'cards',cards:[...chosenCards],...(cards?.deckCount!=null?{wildRanks}:{})});
      else if (act === 'pass') callbacks.send('play',{kind:'pass'});
      else if (act?.startsWith('bid:')) callbacks.send('play',{kind:'bid',points:Number(act.slice(4))});
      else if (act === 'open') callbacks.send('open',{game:picked,aiFill,exchange:picked==='sichuan'&&exchange,
        ...(!aiFill&&draft.enabled?{stake:{amount:stakeAmount(draft),base:draft.base,rates:draft.rates}}:{})});
      else if (act==='arena'&&table) {
        tableMenuOpen=false;syncTableMenu(true);
        callbacks.send('arena',{enabled:!table.arena});
      } else if(act==='draw'){
        tableMenuOpen=false;syncTableMenu(true);
        callbacks.send('draw');
      }
      else if (act==='replay'||act==='leave-result')nextRound(act==='replay'?'replay':'leave');
      else if (act === 'ready' && table) callbacks.send('ready',{ready:!table.seats[table.mySeat]?.ready,acceptStake:!!table.stake});
      else if (act === 'resign' && table) {
        await resign(table,control);
      } else if (act) callbacks.send(act);
    } catch (problem) { localError = problem instanceof Error ? problem.message : String(problem); }
    paint();
  }

  dialog.addEventListener('click', event=>{
    const target=event.target as Element;
    if(target.closest('.mm-chat-window,[data-lobby-tool]'))return;
    if(tableMenuOpen&&!target.closest('[data-table-menu]')){tableMenuOpen=false;syncTableMenu();}
    const control = target.closest<HTMLElement>('[data-game-act],[data-cell],[data-card]');
    if (control && dialog.contains(control)) void dispatch(control);
  });
  dialog.addEventListener('cancel',event=>{
    event.preventDefault();
    if(tableRulesOpen)toggleBoardRules();
    else if(tableMenuOpen){tableMenuOpen=false;syncTableMenu(true);}
    else hide();
  });
  const keepArrowInGame=(event:KeyboardEvent)=>{
    if (!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
    // Keep board navigation and text cursors inside the modal. Tavern binds
    // swipe shortcuts on the document even while another dialog is open.
    event.stopPropagation();
    if (!((event.target as Element).closest('input,textarea,select,[contenteditable]'))
        && ['ArrowLeft','ArrowRight'].includes(event.key)) event.preventDefault();
  };
  const keepOuterArrow=(event:KeyboardEvent)=>{
    if (!dialog.open||!['ArrowLeft','ArrowRight'].includes(event.key)||dialog.contains(event.target as Node)) return;
    const target=event.target as Element|null;
    if (target?.closest?.('.mm-chat-window')) return;
    if (!target?.closest?.('input,textarea,select,[contenteditable]')) event.preventDefault();
    event.stopImmediatePropagation();
  };
  dialog.addEventListener('keydown',event=>{
    if(event.key!=='Escape'||!tableRulesOpen&&!tableMenuOpen)return;
    event.preventDefault();event.stopPropagation();
    if(tableRulesOpen)toggleBoardRules();
    else {tableMenuOpen=false;syncTableMenu(true);}
  });
  dialog.addEventListener('keydown',keepArrowInGame);
  dialog.addEventListener('keyup',keepArrowInGame);
  doc.addEventListener('keydown',keepOuterArrow,true);
  doc.addEventListener('keyup',keepOuterArrow,true);
  body.addEventListener('input',event=>{
    const field=event.target as HTMLInputElement;
    const stakeField=field.dataset.stakeField as 'amount'|'base'|'rates'|undefined;
    if(stakeField) {
      draft[stakeField]=field.value;
      const preview=body.querySelector<HTMLElement>('[data-stake-limit]');
      if(preview) preview.textContent=limitLabel(picked,draft,state?.currency??null);
    }
  });
  body.addEventListener('keydown',event=>{
    const control = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-cell]');
    const offsets:Record<string,[number,number]> = {ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]};
    if (!control || !Object.hasOwn(offsets,event.key)) return;
    event.preventDefault();
    const cells = [...body.querySelectorAll<HTMLButtonElement>('[data-cell]')];
    const from = cells.indexOf(control), [dx,dy] = offsets[event.key];
    const x = Math.min(8,Math.max(0,from%9+dx)), y = Math.min(9,Math.max(0,Math.floor(from/9)+dy));
    const next = cells[y*9+x];
    if (!next) return;
    control.tabIndex = -1;
    next.tabIndex = 0;
    focusCell = Number(next.dataset.cell);
    next.focus({preventScroll:true});
  });
  return {
    show(trigger:HTMLElement, restore:()=>void) {
      if (dialog.open) return;
      origin = trigger;
      returnFocus = restore;
      localError = '';
      sound.unlock();
      showLobbyModal(dialog);
      paint(true);
      title.focus({preventScroll:true});
      motion.enter();
      tick = host.setInterval(updateClock,1000);
    },
    update(next:Snapshot) {
      const before = state?.table, after = next.table;
      if (before?.id !== after?.id || before?.round !== after?.round || before?.match?.ply !== after?.match?.ply || after?.phase !== 'playing') {
        selected = -1;
        chosenCards.clear();
        wildRanks={};
      }
      if(before?.id!==after?.id||before?.phase!==after?.phase||before?.round!==after?.round){
        rulesExit?.reset();rulesExit=undefined;
        tableMenuOpen=false;tableRulesOpen=false;
      }
      if (before?.id !== after?.id || before?.round !== after?.round) focusCell = after?.mySeat===1 ? 4 : 85;
      if (before?.revision !== after?.revision || next.error) localError = '';
      if (dialog.open && before && after && before.id === after.id && !mahjongGame(after.game)) {
        const finished=!!after.result&&(!before.result||before.round!==after.round);
        const started=after.phase==='playing'&&before.round!==after.round;
        const event=started?(after.game==='blackjack'&&after.round===1?'dice':'start'):gameSound(before,after);
        if (!cardTables.has(after.game)&&(event||finished)) sound.play(event??'end',after.game,finished);
      }
      let animate:(()=>void)|undefined;
      const sameTable=before&&after&&before.id===after.id&&before.mySeat===after.mySeat;
      if(!sameTable||before.round!==after.round||!next.connected||
        before.match&&after.match&&Math.abs(after.match.ply-before.match.ply)>1)boardTravel.clear();
      if(dialog.open&&state?.connected&&next.connected&&sameTable&&boardTravel.enabled()){
        const step=before.phase==='playing'&&before.round===after.round&&before.match&&after.match&&after.match.ply===before.match.ply+1;
        const chess=chessMatch(after);
        if(step&&chess?.last)animate=prepareChessMove(boardTravel,body,chess.last);

      }
      state = next;
      paint();
      animate?.();
      if(dialog.open&&before?.id!==after?.id)enterPanel(body.querySelector('.mm-desk-stage,.mm-board-stage,.mm-gm-catalog'));
      if(dialog.open&&sameTable&&after.result&&!before.result&&!cardTables.has(after.game))
        enterPanel(body.querySelector('.mm-table-outcome'));
    },
    reset() {
      if (dialog.open) finishClose(false);
      state = null; selected = -1; localError = ''; rendered = ''; exchange = false;
      picked = 'xiangqi';chosenCards.clear();wildRanks={};
      draft=newStakeDraft();aiFill=false;clearDesk();
      body.replaceChildren();
    },
    dispose() {
      if (dialog.open) finishClose(false);
      doc.removeEventListener('keydown',keepOuterArrow,true);
      doc.removeEventListener('keyup',keepOuterArrow,true);
      clearDesk();boardTravel.destroy();sound.dispose();
      dialog.remove();
    },
  };
}
