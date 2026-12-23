import { sevensRankPosition } from '../sevens.mjs';
import shuffleArt from '../assets/table/shuffle.png';
import commandArt from '../assets/table/command.png';
import { rankLabels, rankOf, suitOf, suits } from '../cards.mjs';
import { cardFace } from './card-face';
import {tableMotion,enterPanel,spot,type TableSpot} from '../table-motion';
import {prepareCardMotion} from './motion';
import {cardEffectDuration,cardEffectMarkup,cardPatternEffect,rocketImpactDelay,type CardEffect} from './effects';
import {createDialogMotion} from '../../presentation/dialog-motion';
import { identify, landlordHints, patternLabels, pickLandlordRange } from '../climbing-patterns.mjs';
import styles from './table.css';
import tableOverlayStyles from '../table-overlays.css';
import { tableRulesMarkup, tableRuleSubtitles } from '../table-overlays';
import {classicCardBack,classicCardStyles} from '../table-art';
import { resolveDrawFastPlay } from '../fast.mjs';
import {
  actionButton, anchorName, blackjackGuestCards, chipLabels, escape, fastHints, formatScore, games,
  pokerActions, pokerField, pokerHand, pokerMatch, pokerResult, sevensField, sheddingMatch,
} from './game-views';
import { createSound, type Cue } from './sound';
import type {
  CardChoice, CardMatch, CardTableAction, CardTableSnapshot, ChipAction, LandlordAction, LandlordSnapshot, RoundAction,
} from './types';
export type * from './types';

export type CardTableOptions = {
  onAction(action: CardTableAction): void | Promise<void>;
  onRoundAction?(action: RoundAction): void | Promise<void>;
  sound?: boolean;
  externalRules?: boolean;
  onAudioStatus?: (status:string, failed:boolean)=>void;
  audioContext?: () => AudioContext | undefined;
  onMenu?(): void;
};
export type LandlordOptions = Omit<CardTableOptions, 'onAction'> & { onAction(action: LandlordAction): void | Promise<void> };

const seatSymbols = ['♠', '♦', '♣', '♥'];
const positions = [[], ['self'], ['self', 'far'], ['self', 'right', 'left'], ['self', 'right', 'far', 'left']];
const labels: Record<string, string> = { ...patternLabels, triple: '三张', rocket: '王炸' };
const reasonLabels: Record<string, string> = {
  shed: '手牌出尽', resigned: '有玩家认输', disconnect: '有玩家掉线', abandoned: '牌局中断',
  cancelled: '本局取消', showdown: '摊牌结算', uncontested: '其余玩家已弃牌', blackjack: '庄闲结算', 'sevens-penalty': '扣分最少获胜 · 每分差计 1 分',
  'fast-blocked': '每家都只剩单张王',
};
const kindLabel = (kind = '') => labels[kind] ?? '出牌';
const sevensOrder = (a: number, b: number) => sevensRankPosition(rankOf(a)) - sevensRankPosition(rankOf(b)) || a - b;
const cardSpacingRatio = .54;
const landlordDeal = 20;
const proportionalCardStep = (face: number) => Math.round(face * cardSpacingRatio);
const cardStep = (face: number, narrow: boolean) => Math.max(narrow ? 22 : 25, proportionalCardStep(face));
const rowCapacity = (width: number, face: number, step: number, limit = Infinity) =>
  Math.max(1, Math.min(limit, 1 + Math.floor((width - face) / step)));

function leadPattern(match: CardMatch) {
  const { lead } = match;
  if (!lead) return;
  const inferred = identify(lead.cards, 'landlord', undefined);
  if (inferred) return { ...inferred, ...lead.pattern };
}

function seatView(state: CardTableSnapshot, seat: number, position: string) {
  const match = sheddingMatch(state);
  const chip = pokerMatch(state);
  const role = chip?.family === 'holdem' ? [
    chip.button === seat && '庄位', chip.small === seat && '小盲', chip.big === seat && '大盲',
  ].filter(Boolean).join('·') : chip?.family === 'blackjack' ? (chip.dealer === seat ? '庄家' : '闲家')
    : match?.landlord != null ? (match.landlord === seat ? '地主' : '农民') : match?.banker === seat ? '庄家' : '';
  const count = chip?.family === 'holdem' ? (chip.folded[seat] ? '已弃牌' : chip.stacks[seat] === 0 ? '已全下'
    : `${chip.stacks[seat]} 筹码`)
    : chip?.family === 'blackjack' ? chip.dealer === seat ? '' : chip.counts[seat]?.map(n => `${n} 张`).join(' / ')
    : match?.counts[seat] == null ? '' : `${match.counts[seat]} 张`;
  const stake = chip?.family === 'holdem' && !chip.folded[seat] && chip.put[seat] ? `<span class="seat-stake">注 ${chip.put[seat]}</span>` : '';
  const turn = state.phase === 'playing' && state.match?.turn === seat;
  const title = anchorName(state, seat);
  const meta = state.game === 'sevens' && match?.counts[seat] != null
    ? `<span class="seat-count">手牌 <b>${match.counts[seat]}</b></span><span class="seat-covered">扣牌 <b>${match.coveredCounts?.[seat] ?? 0}</b></span>`
    : `${role ? `<span class="role ${role === '地主' || role === '庄家' ? 'gold' : ''}">${role}</span>` : ''}${count ? `<span class="seat-count">${count}</span>` : ''}${stake}`;
  return `<div class="seat ${position}" ${role==="地主"||role==="庄家"||role.includes("庄位")?"data-gold-seat":""} data-seat="${seat}" ${turn ? 'data-turn aria-current="true"' : ''}>
    <span class="avatar avatar-${seat}" ${turn ? 'role="img" aria-label="行动中"' : 'aria-hidden="true"'}>${seatSymbols[seat]}</span>
    <span class="seat-info"><strong title="${title}">${title}</strong>${meta ? `<span class="seat-meta">${meta}</span>` : ''}</span>
    ${chip?.family === 'blackjack' ? blackjackGuestCards(chip, seat) : ''}
  </div>`;
}

function resultView(state: CardTableSnapshot, actions: boolean, busy: boolean, error: string) {
  const result = state.result;
  const winners = result?.winners ?? [];
  const { points, spring, penalties, coveredCounts } = result ?? {};
  const match = sheddingMatch(state);
  const chip = pokerMatch(state);
  const landlord = match?.landlord;
  const title = result?.reason === 'fast-blocked' || penalties && winners.length === state.players.length ? '本局平局'
    : penalties && winners.length > 1 ? '并列获胜'
    : chip?.family === 'blackjack' ? '本局结算' : !winners.length ? '本局结束' : landlord == null
    ? `${winners.map(seat => anchorName(state, seat)).join('、')}获胜`
    : winners.includes(landlord) ? '地主获胜' : '农民获胜';
  const opening = chip?.family === 'blackjack' && chip.ply === 0
    ? chip.dealerScore?.kind === 'jokers' ? '庄家起手双王 · 直接结算' : '闲家起手牌已全部判定 · 直接结算' : '';
  const info = [spring ? '春天 · 翻倍' : '', opening || reasonLabels[result?.reason ?? ''], match?.multiplier ? `${match.multiplier * (spring ? 2 : 1)} 倍` : ''].filter(Boolean);
  return `<section class="result" aria-label="结算">
    <div class="result-summary">
      <div role="status"><h3>${title}</h3>${info.length ? `<p>${info.join(' · ')}</p>` : ''}</div>
      ${points?.length ? `<ul style="--score-seats:${points.length}">${points.map((point, seat) => `<li><span title="${anchorName(state, seat)}">${anchorName(state, seat)}</span>
      ${penalties ? `<small class="cover-score">扣 ${coveredCounts?.[seat] ?? 0} 张 · ${penalties[seat]} 分</small>` : ''}<strong class="${point >= 0 ? 'gain' : 'loss'}">${formatScore(point)}</strong></li>`).join('')}</ul>` : ''}
    </div>
    ${chip || state.settlementNote ? `<div class="result-body" tabindex="0" aria-label="结算明细">
      ${chip ? pokerResult(chip, state) : ''}
      ${state.settlementNote ? `<p>${escape(state.settlementNote)}</p>` : ''}
    </div>` : ''}
    ${error ? `<p class="round-error" role="alert">${error}</p>` : ''}
    ${actions ? `<div class="result-footer">${actionButton('离开牌桌', 'round-leave', !busy)}${actionButton(state.replayReady?'已准备 · 等待队友':'再来一局', 'round-replay', !busy&&!state.replayReady&&state.canReplay!==false, true)}</div>` : ''}
  </section>`;
}

export function mountLandlord(host: HTMLElement, options: LandlordOptions) {
  const table = mountCardTable(host, { ...options, onAction: action => options.onAction(action as LandlordAction) });
  return { ...table, update: (snapshot: LandlordSnapshot) => table.update({ ...snapshot, game: 'landlord' }) };
}

export function mountCardTable(host: HTMLElement, options: CardTableOptions) {
  const view = host.ownerDocument.defaultView!;
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const sheet = host.ownerDocument.createElement('style');
  sheet.textContent = styles + classicCardStyles + tableOverlayStyles;
  const board = host.ownerDocument.createElement('section');
  board.className = 'table';
  board.style.setProperty('--card-spacing', String(cardSpacingRatio));
  for(const [key,art] of Object.entries({shuffle:shuffleArt,command:commandArt})){
    board.style.setProperty('--art-'+key,`url("${art}")`);
  }
  const shuffleLayer=host.ownerDocument.createElement('div');
  shuffleLayer.className='shuffle-sequence';
  shuffleLayer.setAttribute('aria-hidden','true');
  shuffleLayer.hidden=true;
  let shuffleTimer=0;
  let impact:Animation|undefined;
  function stopShuffle(){
    view.clearTimeout(shuffleTimer);
    shuffleLayer.hidden=true;
    board.removeAttribute('data-shuffling');
  }
  const content = host.ownerDocument.createElement('div');
  content.className = 'table-content';
  const effectLayer = host.ownerDocument.createElement('div');
  effectLayer.className = 'effects';
  effectLayer.setAttribute('aria-hidden','true');
  effectLayer.setAttribute('aria-hidden', 'true');
  const dragLayer = host.ownerDocument.createElement('div');
  dragLayer.className = 'drag-layer';
  dragLayer.setAttribute('aria-hidden', 'true');
  const rules = host.ownerDocument.createElement('div');
  rules.className = 'rules-layer mm-table-rules-overlay';
  rules.hidden = true;
  rules.innerHTML = tableRulesMarkup('landlord-rules', '斗地主', 'landlord', `
      <h3>叫分与底牌</h3>
      <p>三名玩家各发 17 张牌，另留 3 张底牌。依次选择不叫或报更高的分，最高叫分玩家成为地主。叫到 3 分立即定地主，三人都不叫则重新发牌。地主收取公开的底牌并先出。</p>
      <h3>出牌与过牌</h3>
      <p>领出时可出任意合法牌型。跟牌须同型、同张数且更大，也可以过牌。炸弹能压普通牌型，大炸弹能压小炸弹，王炸最大。两家连续过牌后，由最后出牌的人重新领出。</p>
      <p class="rules-time" hidden>开启倒计时的牌局，每回合 15 秒，无牌可压时 5 秒。叫分超时自动不叫，跟牌超时自动过牌。领出超时只出点数最小的一张。</p>
      <h3>常用牌型</h3>
      <ul><li>顺子至少 5 张连续单牌，连对至少 3 对。顺子和连对都不能带 2 或王。</li>
        <li>三张可以单出，也可以带一张或一对。飞机至少由两组连续三张组成，不能带 2 作主体，可为每组三张各带一张或一对。</li>
        <li>四张同点是炸弹，也可以带两张不同点数的单牌或两对。大小王一起出是王炸。</li></ul>
      <h3>胜负与倍率</h3>
      <p>地主先出完则地主胜，任一农民先出完则农民方胜。叫分决定基础倍率，每次炸弹、王炸各翻倍。地主获胜且农民从未出牌，或农民获胜且地主只出过一次，触发春天再翻倍。</p>
  `, 'data-action="close-rules"', 'role="region" aria-label="斗地主规则说明"');
  const rulesMotion=createDialogMotion(rules.querySelector<HTMLElement>('.mm-table-rules')!);
  let closingRules=false;
  let rulesTrigger: HTMLElement | null = null;
  const closeRules = rules.querySelector<HTMLButtonElement>('[data-action=close-rules]')!;
  const rulesBody = rules.querySelector<HTMLElement>('.mm-table-rules-copy')!;
  const rulesGame = rules.querySelector<HTMLElement>('#landlord-rules-title span')!;
  const rulesSubtitle = rules.querySelector<HTMLElement>('.mm-table-rules-kicker')!;
  board.append(content, shuffleLayer, effectLayer, dragLayer, rules);
  root.replaceChildren(sheet, board);
  const travel=tableMotion(board,content);
  const sound = createSound(view, options.sound ?? true, options.audioContext, options.onAudioStatus);
  const resize = new view.ResizeObserver(([entry]) => {
    board.toggleAttribute('data-seats-above', entry.contentRect.width <= 600);
    board.toggleAttribute('data-narrow', entry.contentRect.width <= 410);
    board.toggleAttribute('data-short', entry.contentRect.height <= 450);
    board.toggleAttribute('data-tight', entry.contentRect.height <= 360);
    const {width,height} = entry.contentRect;
    const landscape = Math.round(width) >= 470 && height <= 360 && width >= height * 1.25;
    board.toggleAttribute('data-compact-landscape', landscape);
    board.toggleAttribute('data-landscape', width >= 470 && height <= 450 && width >= height * 1.25);
    board.toggleAttribute('data-sevens-landscape', width >= 470 && height <= 410 && width >= height * 1.25);
    endSwipe();
    clearDrop();
    travel.clear();
    layoutHand();
    layoutPlayed();
    positionEffect();
  });
  resize.observe(host);
  const landlordRules = rulesBody.innerHTML;
  let state: CardTableSnapshot | undefined;
  let roundBusy = false;
  let raise: number | null = null;
  let selected = new Set<number>();
  let localError = '';
  let sending = false;
  let pendingDrop: {origin:TableSpot; kind:'cards'|'cover'; card:number} | undefined;
  let actionRequest = 0;
  let disposed = false;
  let effectTimer = 0;
  let revealTimer = 0;
  let clockTimer = 0;
  let effect: CardEffect | null = null;
  let resultVisible = true;
  let pressedBlank = false;
  let timedRound = false;
  let hints: CardChoice[] = [];
  let hintIndex = 0;
  let swipe: {
    id: number; anchor: number; current: number; rows: { start: number; cards: DOMRect[] }[];
    cards: number[]; before: Set<number>; adding: boolean;
    x: number; y: number; bounds: DOMRect; mode: 'pending' | 'range' | 'drag';
  } | undefined;
  const mayAct = () => !!state && state.phase === 'playing' && state.canAct && state.mySeat >= 0 && state.match?.turn === state.mySeat && !sending;
  const game = () => state?.game ?? 'landlord';
  const currentCards = () => sheddingMatch(state);
  const relative = (seat: number) => {
    const count = state?.players.length ?? 3;
    return positions[count]?.[(seat - Math.max(state?.mySeat ?? 0, 0) + count) % count] ?? 'self';
  };
  const sorted = (cards: number[]) => [...cards].sort((a, b) => rankOf(b) - rankOf(a) || a - b);
  const announcement = (match: CardMatch) => {
    if (!state || !match.last) return '';
    const { seat, kind, value } = match.last;
    if (kind === 'redeal') return '无人叫分，重新发牌';
    if (kind === 'bid' && match.stage === 'cards' && match.landlord != null) return `${anchorName(state, match.landlord)}成为地主`;
    if (kind === 'bid') return `${anchorName(state, seat)}${value ? `叫 ${value} 分` : '不叫'}`;
    if (kind === 'pass') return `${anchorName(state, seat)}过牌${match.last.roundEnded ? ' · 轮末补牌' : ''}`;
    if (kind === 'cover') return `${anchorName(state, seat)}扣了一张`;
    if (game() === 'sevens' && kind === 'cards') {
      const card = match.last.cards?.[0];
      if (card !== undefined && match.lanes?.[suitOf(card)]?.sealed) {
        const end = rankLabels[rankOf(card)] === 'A' ? '高' : '低';
        return `${anchorName(state, seat)}斩龙 · ${suits[suitOf(card)]}封${end}端`;
      }
      return `${anchorName(state, seat)}接了一张`;
    }
    if (match.last.drew) return `${anchorName(state, seat)}补了一张`;
    return '';
  };

  function layoutRows(pack: HTMLElement, cards: HTMLElement[], width: number, face: number, step: number, rowClass: string, limit?: number) {
    const capacity = rowCapacity(width, face, step, limit);
    const rows = Math.ceil(cards.length / capacity);
    const baseCount = Math.floor(cards.length / rows);
    const remainder = cards.length % rows;
    const counts = Array.from({length:rows}, (_, row) => baseCount + Number(row >= rows - remainder));
    pack.style.setProperty('--card-step', `${step}px`);
    if (counts.join(',') !== Array.from(pack.children, row => row.childElementCount).join(',')) {
      const focused = root.activeElement as HTMLElement | null;
      const keepFocus = focused && pack.contains(focused);
      let start = 0;
      pack.replaceChildren(...counts.map(count => {
        const row = host.ownerDocument.createElement('div');
        row.className = rowClass;
        row.append(...cards.slice(start, start + count));
        start += count;
        return row;
      }));
      if (keepFocus) focused.focus({ preventScroll: true });
    }
    return counts;
  }

  function layoutPlayed() {
    const played = content.querySelector<HTMLElement>('.played');
    if (!played?.clientWidth) return;
    played.style.removeProperty('--face');
    const cards = Array.from(played.querySelectorAll<HTMLElement>('.card'));
    const handFace = content.querySelector<HTMLElement>('.hand .card')?.offsetWidth;
    const minReadableFace = board.hasAttribute('data-compact-landscape') ? 22 : 34;
    const trick = played.parentElement!;
    const previousFace = handFace ? Math.max(minReadableFace, Math.round(handFace * .60)) : cards[0]?.offsetWidth;
    const field = trick.parentElement!;
    if (!previousFace || !field.clientHeight) return;
    const width = played.clientWidth;
    const trickStyle = view.getComputedStyle(trick);
    const limit = trick.matches('.trick-left,.trick-right') ? 10 : undefined;
    const overlap = parseFloat(trickStyle.getPropertyValue('--played-overlap'));
    const opponent = !trick.matches('.trick-self');
    let face = Math.min(width, previousFace * (opponent ? 1.5 : 1));
    const height = field.clientHeight - parseFloat(view.getComputedStyle(field).paddingBottom);
    const caption = trick.querySelector<HTMLElement>('.play-label')!;
    const captionSpace = caption.offsetHeight + parseFloat(trickStyle.rowGap);
    const stripWidth = face + (cards.length - 1) * proportionalCardStep(face);
    const captionWidth = (width - stripWidth) / (limit ? 1 : 2);
    // Keep the intended size when the cards and description can share one line.
    const inlineCaption = opponent && board.hasAttribute('data-landscape')
      && face * 1.4 + captionSpace > height && face * 1.4 <= height
      && (!limit || cards.length <= limit) && captionWidth >= caption.scrollWidth + 8;
    trick.toggleAttribute('data-inline-caption', inlineCaption);
    const available = height - (inlineCaption ? 0 : captionSpace);
    while (face > 16) {
      const rows = Math.ceil(cards.length / rowCapacity(width, face, proportionalCardStep(face), limit));
      if (face * (1.4 + (rows - 1) * (1.4 - overlap)) <= available) break;
      face--;
    }
    played.style.setProperty('--face', `${face}px`);
    const step = proportionalCardStep(face);
    layoutRows(played, cards, width, face, step, 'played-row', limit);
    trick.style.setProperty('--played-width', `${face + (cards.length - 1) * step}px`);
  }

  function layoutHand() {
    const style = view.getComputedStyle(board);
    const fullWidth = board.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2;
    if (fullWidth <= 0) return;
    const compact = board.hasAttribute('data-short');
    const narrow = board.hasAttribute('data-narrow');
    const tight = board.hasAttribute('data-tight');
    const maxFace = tight ? 44 : compact ? 55 : 82;
    // Size every hand against the same full-width landlord deal, even on games with fewer cards.
    const landlordCardsPerRow = narrow ? landlordDeal / 2 : landlordDeal;
    const preferredFace = Math.min(maxFace, Math.max(tight ? 36 : compact || narrow ? 42 : 49, fullWidth * (compact ? .12 : .14)));
    const face = Math.min(preferredFace, Math.floor((fullWidth - landlordCardsPerRow) / (1 + (landlordCardsPerRow - 1) * cardSpacingRatio)));
    const step = board.hasAttribute('data-compact-landscape') ? proportionalCardStep(face) : cardStep(face, narrow);
    board.style.setProperty('--player-hand-face', `${face}px`);
    board.style.setProperty('--player-hand-step', `${step}px`);
    const splitHands = content.querySelectorAll<HTMLElement>('.chip-hands[data-split] .card-strip');
    if (splitHands.length) {
      const strips = [...splitHands].map(strip => ({
        strip,
        width: strip.clientWidth,
        cards: [...strip.querySelectorAll<HTMLElement>('.card')],
      }));
      const longest = Math.max(...strips.map(({ cards }) => cards.length));
      const width = Math.min(...strips.map(({ width }) => width));
      const availableStep = Math.floor((width - face) / Math.max(1, longest - 1));
      // Keep the corner rank exposed. Longer deals can use another row at the same face size.
      const splitStep = Math.min(step, Math.max(Math.ceil(face * .4), availableStep));
      for (const { strip, cards } of strips) layoutRows(strip, cards, width, face, splitStep, 'split-hand-row');
      return;
    }
    const hand = content.querySelector<HTMLElement>('.hand');
    if (!hand || !hand.clientWidth) {
      board.style.removeProperty('--sevens-hand-width');
      return;
    }
    const width = hand.clientWidth;
    const cards = Array.from(hand.querySelectorAll<HTMLButtonElement>('[data-card]'));
    const gameId = game();
    const limit = narrow && (gameId === 'landlord' || gameId === 'fast') ? (gameId === 'landlord' ? landlordDeal : 16) / 2 : undefined;
    // Keep the sorted hand in reading order and share the cards evenly between rows.
    const counts = layoutRows(hand, cards, width, face, step, 'hand-row', limit);
    if (gameId === 'sevens') {
      const longest = counts.at(-1) ?? 1;
      board.style.setProperty('--sevens-hand-width', `${face + (longest - 1) * step}px`);
    }
    hand.toggleAttribute('data-multirow', counts.length > 1);
    hand.toggleAttribute('data-overlap', step < face * .52);
  }

  function updateClock() {
    const clock = board.querySelector<HTMLElement>('.turn-clock');
    const deadline = state?.turnDeadline;
    view.clearTimeout(clockTimer);
    if (!clock || deadline == null) return;
    const remaining = Math.max(0, deadline - Date.now());
    const seconds = Math.ceil(remaining / 1000);
    clock.textContent = `${seconds} 秒`;
    clock.toggleAttribute('data-low', seconds <= 5);
    if (remaining) clockTimer = view.setTimeout(updateClock, (remaining - 1) % 1000 + 1);
  }

  function positionEffect() {
    if (!effect) return;
    const field = content.querySelector('.field')?.getBoundingClientRect();
    if (!field?.height) return;
    const {top,left} = effectLayer.getBoundingClientRect();
    const titleClearance = board.hasAttribute('data-short') ? 17 : 28;
    effectLayer.style.setProperty('--effect-center', `${field.top - top + field.height * .5}px`);
    effectLayer.style.setProperty('--effect-x', `${field.left - left + field.width * .5}px`);
    effectLayer.style.setProperty('--effect-width', `${field.width}px`);
    effectLayer.style.setProperty('--effect-title', `${field.bottom - top - titleClearance}px`);
  }

  function render() {
    if (!state || disposed) return;
    const snapshot = state;
    const playerSeats = state.players.map((_, index) => index);
    const me = state.mySeat;
    const match = currentCards();
    const chip = pokerMatch(state);
    const gameId = game();
    const sevens = gameId === 'sevens';
    const opponents = playerSeats.filter(seat => relative(seat) !== 'self' || sevens && me < 0);
    const title = games[gameId].title;
    const canAct = mayAct();
    const bid = match?.stage === 'bid';
    const playing = state.phase === 'playing';
    const shownResult = state.phase === 'finished' && resultVisible;
    const active = state.match?.turn ?? -1;
    const myTurn = playing && me >= 0 && active === me;
    const toCall = myTurn && chip?.family === 'holdem' && !chip.options?.check ? chip.options?.call ?? 0 : 0;
    const isDealer = chip?.family === 'blackjack' && chip.dealer === me;
    const covering = gameId === 'sevens' && myTurn && !!match?.canCover;
    const sevensOpening = gameId === 'sevens' && match?.ply === 0 && !!match.coveredCounts;
    const verb = bid ? '叫分' : chip?.family === 'holdem' ? '下注' : chip?.family === 'blackjack' ? (chip.dealerJack ? '决定是否挑战' : '要牌或停牌')
      : sevensOpening ? '出黑桃 7' : gameId === 'sevens' ? '接牌' : '出牌';
    const turnText = !playing || !state.match ? (state.phase === 'finished' ? '本局结束' : '等待发牌')
      : active < 0 ? '正在结算'
      : covering ? '无牌可接，请扣一张'
      : myTurn ? `轮到你${bid || chip || gameId === 'sevens' ? verb : match?.lead ? '跟牌' : '领出'}`
      : `等待 ${anchorName(state, active)}${verb}`;
    const hand = me < 0 || shownResult ? [] : sorted(match?.hand ?? []);
    if (sevens) hand.sort(sevensOrder);
    const playable = sevens && !covering ? new Set(match?.eligible) : null;
    const previous = root.activeElement as HTMLElement | null;
    const oldControl = previous?.dataset.card !== undefined ? `[data-card="${previous.dataset.card}"]`
      : previous?.dataset.action ? `[data-action="${previous.dataset.action}"]` : '';
    const lead = match?.lead;
    const assignments = lead?.wildRanks ? Object.entries(lead.wildRanks).map(([card, rank]) =>
      `${card === '53' ? '大王' : '小王'}→${rankLabels[rank]}`).join('、') : '';
    const leadHtml = lead ? `<div class="trick trick-${relative(lead.seat)}">
      <div class="played"><div class="played-row">${sorted(lead.cards).map(card => cardFace(card)).join('')}</div></div>
      <span class="play-label">${anchorName(snapshot, lead.seat)} · ${kindLabel(lead.pattern.kind)}${assignments ? ` · ${assignments}` : ''}</span>
    </div>` : `<div class="table-mark" aria-hidden="true"><div><i>${games[gameId].symbol}</i></div></div>`;
    const chipLast = chip?.last;
    const notices = match ? announcement(match) : chipLast && chipLabels[chipLast.kind]
      ? `${anchorName(state, chipLast.seat)}${chipLabels[chipLast.kind]}${chipLast.chips ? ` ${chipLast.chips}` : ''}` : '';
    const lastSeat = state.match?.last?.seat;
    const bidButtons = [0, 1, 2, 3].map(points => actionButton(points ? `叫 ${points} 分` : '不叫', `bid-${points}`, canAct && !!match?.bids?.includes(points), points === 3)).join('');
    const playButtons = (gameId === 'sevens' && match?.coveredCounts ? '' : actionButton('过牌', 'pass', canAct && !!match?.canPass))
      + actionButton('提示', 'hint', canAct && hints.length > 0)
      + actionButton(covering ? '扣牌' : '出牌', 'play', canAct && selected.size > 0, true);
    const message = escape(localError || state.message || '');
    const stat = gameId === 'landlord' ? `<span>倍率</span><strong>×${match?.multiplier || 1}</strong>`
      : gameId === 'sevens' && match?.myPenalty != null ? `<span>你的扣分</span><strong>${match.myPenalty}</strong>`
      : gameId === 'fast' ? `<span>牌堆</span><strong>${match?.deckCount ?? '–'}</strong>`
      : chip?.family === 'holdem' ? '<span>盲注</span><strong>1 / 2</strong>'
      : chip?.family === 'blackjack' ? '<span>每手</span><strong>10</strong>' : '';
    board.toggleAttribute('data-finished', !!shownResult);
    board.toggleAttribute('data-covering', covering);
    content.innerHTML = `<div class="table-art" aria-hidden="true"></div><div class="rim" aria-hidden="true"></div>
      <div class="scorebar" ${gameId === 'landlord' ? 'data-bottom' : ''}>
        <div class="game-name">
          <div class="game-heading"><strong>${title}</strong></div>
          <div class="round-line"><span>第 ${state.round} 局</span>${options.onMenu ? '<button type="button" data-action="menu">换游戏</button>' : ''}</div>
        </div>
        <div class="table-stats">
          ${!options.externalRules && gameId === 'landlord' ? `<div class="bottom" role="group" aria-label="${match?.bottom?.length ? '地主底牌' : '底牌未公开'}">
            <span>底牌</span><div>${match?.bottom?.length ? match.bottom.map(card => cardFace(card)).join('') : `<span class="back" aria-hidden="true">${classicCardBack()}</span>`.repeat(3)}</div></div>` : ''}
          ${!options.externalRules && stat ? `<div class="multiplier">${stat}</div>` : ''}
        </div>
        ${options.externalRules ? '' : `<div class="table-tools"><button type="button" class="rules-trigger" data-action="rules" aria-haspopup="dialog" aria-controls="landlord-rules" aria-expanded="${!rules.hidden}">规则</button><slot name="table-menu"></slot></div>`}
      </div>
      <div class="play-space"><div class="opponents" data-count="${opponents.length}" ${sevens ? `style="--opponent-count:${opponents.length}"` : ''}>${opponents.map(seat => seatView(state!, seat, relative(seat))).join('')}</div>
      <div class="field" ${!shownResult && (gameId === 'sevens' || chip) ? 'data-central' : ''}>
        ${shownResult ? resultView(state, !!options.onRoundAction, roundBusy, message) : chip ? pokerField(chip, state) : gameId === 'sevens' ? sevensField(match) : leadHtml}
        ${!shownResult && notices && !sevens && !chip ? `<div class="announcement ${lastSeat == null ? '' : `notice-${relative(lastSeat)}`}">${notices}</div>` : ''}
      </div></div>
      ${shownResult ? '' : `<div class="actions">
        <div class="turn-status">
          ${toCall > 0 ? `<span class="holdem-call-amount" id="holdem-call-amount">需跟注 <strong>${toCall}</strong></span>` : ''}
          <div class="turn-label ${myTurn ? 'mine' : ''}" aria-live="polite"><i aria-hidden="true"></i><span>${turnText}</span></div>
          ${playing && state.turnDeadline != null ? '<span class="turn-clock" role="timer" aria-label="本回合剩余时间"></span>' : ''}
          ${sevens && notices ? `<span class="sevens-notice">${notices}</span>` : ''}</div>
        ${playing && me >= 0 ? (isDealer ? '<div class="dealer-auto">闲家行动结束后，庄家自动补牌</div>'
          : chip ? pokerActions(chip, canAct, raise) : `<div class="action-row">${bid ? bidButtons : playButtons}</div>`) : ''}
        ${message ? `<div class="error" role="alert">${message}</div>` : ''}
      </div>
      <div class="hand-area" ${hand.length || chip ? '' : 'data-empty'}>
        ${chip ? pokerHand(chip, myTurn, me) : hand.length ? `<div class="hand" role="group" aria-label="你的手牌" ${canAct && !bid ? 'data-selectable' : ''}>
          <div class="hand-row">${hand.map(card => cardFace(card, true, selected.has(card), canAct && !bid && (!playable || playable.has(card)))).join('')}</div></div>` : ''}
      </div>`}
      ${gameId==='sevens'?'<span class="card cover-flight-face" aria-hidden="true">'+classicCardBack()+'</span>':''}
      <div class="own-row" ${me >= 0 ? 'data-self' : ''}>${(me >= 0 || !sevens) && playerSeats.includes(Math.max(0, me)) ? seatView(state, Math.max(0, me), 'self') : ''}
        ${!shownResult && !sevens && notices ? `<span class="table-notice${chip ? '' : ' compact-notice'}" title="${notices}">${notices}</span>` : ''}
        ${me < 0 ? '<span class="hand-meta">观战</span>' :
          hand.length && (!sevens || selected.size) ? `<span class="hand-meta">${selected.size ? `已选 ${selected.size} 张` : '你的手牌'}</span>` : ''}
      </div>`;
    layoutHand();
    layoutPlayed();
    positionEffect();
    travel.refresh();
    updateClock();
    if (swipe?.mode === 'drag') markDraggedCard(swipe.cards[swipe.anchor]);
    else if (sending && pendingDrop) markDraggedCard(pendingDrop.card);
    if (oldControl) board.querySelector<HTMLElement>(oldControl)?.focus({ preventScroll: true });
  }

  function update(next: CardTableSnapshot) {
    const old = state;
    const nextGame = next.game ?? 'landlord';
    const match = sheddingMatch(next);
    const chip = pokerMatch(next);
    const sameRound = !!old && game() === nextGame && old.id === next.id && old.round === next.round && old.mySeat === next.mySeat;
    const actionChanged = sameRound && old.match != null && next.match != null && next.match.ply === old.match.ply + 1;
    const matchStarted = !!old && old.id===next.id && old.mySeat===next.mySeat && game()===nextGame && next.phase==='playing'
      && (old.phase!=='playing'||old.round!==next.round||actionChanged&&next.match?.last?.kind==='redeal');
    const openingBlackjack = chip?.family === 'blackjack' && chip.ply === 0 && old?.id === next.id
      && old.round !== next.round && next.phase === 'finished';
    if(!sameRound||next.phase!=='playing'||matchStarted){
      stopShuffle();
      impact?.cancel();
    }
    const turned = !sameRound || old?.match?.turn !== next.match?.turn || old?.match?.ply !== next.match?.ply || old?.phase !== next.phase;
    const handChanged = currentCards()?.hand.join(',') !== match?.hand.join(',');
    const availabilityChanged = old?.canAct !== next.canAct;
    const last = match?.last;
    const dropOrigin = actionChanged && pendingDrop && last?.seat === next.mySeat && last.kind === pendingDrop.kind
      && (last.kind === 'cover' || last.cards?.[0] === pendingDrop.card) ? pendingDrop.origin : undefined;
    if (turned || handChanged || !next.canAct) endSwipe();
    if (turned) {
      actionRequest++;
      sending = false;
      clearDrop();
      roundBusy = false;
      localError = '';
      selected.clear();
    }
    if (turned || handChanged || availabilityChanged) {
      hints = [];
      if (next.phase === 'playing' && next.canAct && match?.stage === 'cards' && next.mySeat === match.turn) {
        if (nextGame === 'sevens') {
          const candidates = match.canCover ? match.hand : match.eligible ?? [];
          hints = [...candidates].sort(sevensOrder).map(card => ({ cards: [card] }));
        }
        else if (nextGame === 'fast') hints = fastHints(match);
        else hints = landlordHints(match.hand, leadPattern(match)).map(cards => ({ cards }));
      }
      hintIndex = 0;
    }
    if (chip?.family === 'holdem') {
      const opts=chip.options;
      raise=opts?.canRaise && opts.min <= opts.max
        ? turned || raise === null ? opts.min : Math.max(opts.min, Math.min(opts.max, raise))
        : null;
    }
    const shownHand = new Set(match?.hand);
    selected = new Set([...selected].filter(card => shownHand.has(card)));
    if (!sameRound || matchStarted) {
      view.clearTimeout(effectTimer);
      effect = null;
      effectLayer.replaceChildren();
      timedRound = false;
    }
    if (!old || game() !== nextGame || currentCards()?.fastSequence!==match?.fastSequence) {
      const gameInfo = games[nextGame];
      board.dataset.game = nextGame;
      board.setAttribute('aria-label', `${gameInfo.title}牌桌`);
      board.style.setProperty('--scenery', `url("${gameInfo.art}")`);
      rulesBody.setAttribute('aria-label', `${gameInfo.title}规则说明`);
      rulesGame.textContent = ` · ${gameInfo.title}`;
      rulesSubtitle.textContent = tableRuleSubtitles[nextGame];
      rulesBody.innerHTML = nextGame === 'landlord' ? landlordRules
        : (nextGame==='fast'&&match&&!match.fastSequence?[
          ['本局规则','本局沿用开桌时的规则。每人起手五张，跟牌同型且点数更大即可。四张同点为炸弹，单张 2 可压炸弹。'],
          ...gameInfo.rules.slice(3),
        ]:gameInfo.rules).map(([heading, body]) => `<h3>${heading}</h3><p>${body}</p>`).join('');
    }
    timedRound ||= next.turnDeadline != null;
    const rulesTime = rulesBody.querySelector<HTMLElement>('.rules-time');
    if (rulesTime) rulesTime.hidden = !timedRound;
    if(!sameRound||old?.match&&next.match&&Math.abs(next.match.ply-old.match.ply)>1)travel.clear();
    const animate=old&&old.id===next.id&&old.mySeat===next.mySeat&&game()===nextGame
      ?prepareCardMotion(travel,content,old,next,dropOrigin):undefined;
    state = next;
    const shuffling=matchStarted && travel.enabled();
    if(matchStarted)void sound.play(shuffling?'shuffle':'deal');
    if(openingBlackjack)void sound.play('deal');
    if (actionChanged && next.match) {
      const last = next.match.last;
      const pattern = match?.last?.pattern ?? match?.lead?.pattern.kind ?? '';
      const confirmedLandlord = nextGame === 'landlord' && last?.kind === 'bid' && match?.stage === 'cards';
      const nextEffect = last?.kind === 'cards' ? cardPatternEffect(pattern) : confirmedLandlord ? 'landlord' : null;
      const specialCue = nextEffect === 'formation' ? 'plane' : nextEffect;
      const cue: Cue | undefined = last?.kind === 'cards' ? (specialCue ?? ((match?.last?.cards ?? match?.lead?.cards ?? []).length > 1 ? 'stack' : 'card'))
        : last?.kind === 'cover' ? 'card' : last?.kind === 'pass' ? 'pass' : last?.kind === 'redeal' ? undefined
        : last?.kind === 'bid' ? (match?.stage === 'cards' ? 'landlord' : 'bid')
        : last?.kind === 'hit' || last?.kind === 'double' ? 'card' : last?.kind === 'split' || (chip?.family === 'holdem' && old.match?.stage !== chip.stage) ? 'stack' : last && ['fold','check','stand','concede','withdraw'].includes(last.kind) ? 'knock'
        : last && ['call','raise','all-in','challenge'].includes(last.kind) ? 'stack' : undefined;
      if (cue) void sound.play(cue);
      if (nextEffect) {
        view.clearTimeout(effectTimer);
        effect = nextEffect;
        effectLayer.innerHTML = cardEffectMarkup(nextEffect,pattern,relative(last?.seat ?? 0));
        if(travel.enabled()&&(nextEffect==='bomb'||nextEffect==='rocket')){
          impact?.cancel();
          const strength=nextEffect==='rocket'?7:4;
          impact=board.animate([0,-1,.8,-.55,.33,-.16,0].map((v,i)=>({
            translate:`${strength*v}px ${i%2?strength*v*.46:0}px` })),
            {duration:260,delay:nextEffect==='rocket'?rocketImpactDelay:82,easing:'ease-out'});
        }
        effectTimer = view.setTimeout(() => {
          effect = null;
          effectLayer.replaceChildren();
        }, cardEffectDuration);
      }
    }
    if (!sameRound || !next.result) {
      resultVisible = true;
      view.clearTimeout(revealTimer);
    }
    const settledSeat = chip?.family === 'blackjack' ? chip.handSeat ?? next.mySeat : next.mySeat;
    if ((sameRound && !old.result || openingBlackjack) && next.result && settledSeat >= 0) {
      resultVisible = false;
      const { winners } = next.result;
      revealTimer = view.setTimeout(() => {
        resultVisible = true;
        const cue = winners.includes(settledSeat) ? 'win' : next.result?.losers.includes(settledSeat) ? 'loss' : 'knock';
        void sound.play(cue);
        render();
        enterPanel(content.querySelector('.result'));
      }, effect ? cardEffectDuration + 10 : 480);
    }
    render();
    if(shuffling){
      board.setAttribute('data-shuffling','');
      shuffleLayer.hidden=false;
      shuffleTimer=view.setTimeout(()=>{
        stopShuffle();
        if(disposed||state?.phase!=='playing'||!board.getClientRects().length||board.ownerDocument.hidden)return;
        void sound.play('deal');
        prepareCardMotion(travel,content,{...state,phase:'seating',match:null},state)?.();
      },1000);
    }else if(shuffleLayer.hidden)animate?.();
    if(sameRound&&!old.result&&next.result&&resultVisible)enterPanel(content.querySelector('.result'));
  }

  function selectCards(cards: number[]) {
    const match = currentCards();
    if (!mayAct() || match?.stage !== 'cards') return;
    const hand = new Set(match.hand);
    if (game() === 'sevens') cards = cards.slice(-1);
    selected = new Set(cards.filter(card => hand.has(card)));
    localError = '';
    board.querySelectorAll<HTMLButtonElement>('[data-card]').forEach(button => {
      button.setAttribute('aria-pressed', String(selected.has(Number(button.dataset.card))));
    });
    const play = board.querySelector<HTMLButtonElement>('[data-action=play]');
    if (play) play.disabled = !selected.size;
    const handMeta = board.querySelector('.hand-meta');
    if (handMeta) handMeta.textContent = selected.size ? `已选 ${selected.size} 张` : '你的手牌';
    if (!state?.message) board.querySelector('.error')?.remove();
  }

  function toggleCard(card: number) {
    selectCards(selected.has(card) ? [...selected].filter(value => value !== card) : [...selected, card]);
  }

  function applySwipe(index: number) {
    if (!swipe) return;
    swipe.current = index;
    const low = Math.min(swipe.anchor, index);
    const high = Math.max(swipe.anchor, index);
    if (game() === 'sevens') {
      const match = currentCards();
      if (match?.canCover) {
        const card = swipe.cards[index];
        selectCards(swipe.before.has(card) ? [] : [card]);
        return;
      }
      const choices = match?.eligible ?? [];
      const range = swipe.cards.slice(low, high + 1);
      if (index < swipe.anchor) range.reverse();
      const card = [...range].reverse().find(value => choices.includes(value));
      selectCards(card == null ? [] : swipe.before.has(card) ? [] : [card]);
      return;
    }
    const next = new Set(swipe.before);
    for (const card of swipe.cards.slice(low, high + 1)) {
      if (swipe.adding) next.add(card);
      else next.delete(card);
    }
    selectCards([...next]);
  }

  function isBlank(target: HTMLElement) {
    return !target.closest('button, select, input, label, [data-table-menu], .rules-layer, .scorebar > *, .seat, .played .card, .play-label, .announcement, .result, .turn-status, .error, .hand-meta');
  }

  function startSwipe(event: PointerEvent) {
    if (!rules.hidden || !event.isPrimary || event.button !== 0 || swipe || !mayAct() || currentCards()?.stage !== 'cards') return;
    const origin = event.target as HTMLElement;
    pressedBlank = isBlank(origin);
    const target = origin.closest<HTMLButtonElement>('button[data-card]');
    if (!target || target.disabled) return;
    const buttons = [...board.querySelectorAll<HTMLButtonElement>('button[data-card]')];
    const anchor = buttons.indexOf(target);
    const cards = buttons.map(button => Number(button.dataset.card));
    let start = 0;
    const rows = Array.from(content.querySelectorAll('.hand-row'), row => {
      const bounds = Array.from(row.children, card => card.getBoundingClientRect());
      const layout = { start, cards: bounds };
      start += bounds.length;
      return layout;
    });
    event.preventDefault();
    board.setPointerCapture(event.pointerId);
    swipe = {
      id: event.pointerId, anchor, current: anchor, cards,
      x: event.clientX, y: event.clientY, bounds: target.getBoundingClientRect(), mode: 'pending',
      rows,
      before: new Set(selected), adding: !selected.has(cards[anchor]),
    };
  }

  function markDraggedCard(card: number) {
    content.querySelector(`[data-card="${card}"]`)?.setAttribute('data-drag-source', '');
  }

  function clearDrop() {
    if (!pendingDrop) return;
    pendingDrop = undefined;
    dragLayer.replaceChildren();
    content.querySelector('[data-drag-source]')?.removeAttribute('data-drag-source');
  }

  function canDrop(event: PointerEvent) {
    const field = content.querySelector('.field')?.getBoundingClientRect();
    return !!field && event.clientX >= field.left && event.clientX <= field.right
      && event.clientY >= field.top && event.clientY <= field.bottom;
  }

  function positionDraggedCard(event: PointerEvent) {
    if (!swipe) return;
    const card = dragLayer.firstElementChild as HTMLElement;
    const layer = dragLayer.getBoundingClientRect();
    const scaleX = layer.width ? dragLayer.clientWidth / layer.width : 1;
    const scaleY = layer.height ? dragLayer.clientHeight / layer.height : 1;
    const x = (event.clientX - layer.left - (swipe.x - swipe.bounds.left)) * scaleX;
    const y = (event.clientY - layer.top - (swipe.y - swipe.bounds.top)) * scaleY;
    card.style.width = `${swipe.bounds.width * scaleX}px`;
    card.style.height = `${swipe.bounds.height * scaleY}px`;
    card.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    board.toggleAttribute('data-drop-ready', canDrop(event));
  }

  function moveSwipe(event: PointerEvent) {
    if (swipe?.id !== event.pointerId) return;
    if (swipe.mode === 'pending') {
      const horizontal = Math.abs(event.clientX - swipe.x);
      const lift = swipe.y - event.clientY;
      if (lift >= 12 && lift > horizontal) {
        const card = swipe.cards[swipe.anchor];
        swipe.mode = 'drag';
        markDraggedCard(card);
        dragLayer.innerHTML = cardFace(card);
        board.setAttribute('data-dragging', '');
      } else if (horizontal >= 9 && horizontal >= Math.abs(lift)) {
        swipe.mode = 'range';
        applySwipe(swipe.anchor);
      } else {
        return;
      }
    }
    if (swipe.mode === 'drag') {
      positionDraggedCard(event);
      return;
    }
    let index = 0;
    for (const row of swipe.rows) {
      const found = row.cards.findIndex(card => event.clientX < card.left);
      const slot = found < 0 ? row.cards.length - 1 : Math.max(0, found - 1);
      // The lower row covers the upper row from its card's top edge down.
      if (!row.start || event.clientY >= row.cards[slot].top) index = row.start + slot;
    }
    if (index !== swipe.current) applySwipe(index);
  }

  function endSwipe(event?: PointerEvent) {
    if (!swipe || (event && swipe.id !== event.pointerId)) return;
    if (event?.type === 'pointerup') moveSwipe(event);
    const gesture = swipe;
    swipe = undefined;
    if (board.hasPointerCapture(gesture.id)) board.releasePointerCapture(gesture.id);
    if (gesture.mode === 'drag') {
      const release = event?.type === 'pointerup' && canDrop(event) ? spot(dragLayer.firstElementChild) : undefined;
      content.querySelector('[data-drag-source]')?.removeAttribute('data-drag-source');
      board.removeAttribute('data-dragging');
      board.removeAttribute('data-drop-ready');
      if (release) {
        sound.unlock();
        playCards([gesture.cards[gesture.anchor]], release);
      }
      if (!pendingDrop || !sending) dragLayer.replaceChildren();
      return;
    }
    if (event?.type === 'pointerup') {
      sound.unlock();
      if (gesture.mode === 'pending') toggleCard(gesture.cards[gesture.anchor]);
      const match = currentCards();
      if (match && game() !== 'sevens' && gesture.anchor !== gesture.current) {
        const low = Math.min(gesture.anchor, gesture.current);
        const high = Math.max(gesture.anchor, gesture.current);
        const range = gesture.cards.slice(low, high + 1);
        const fast = game() === 'fast';
        // The gesture describes a group in the hand. Submitting it still checks the lead.
        const recognized = fast ? [] : pickLandlordRange(range, undefined);
        const combo: CardChoice | undefined = fast ? fastHints(match, range)[0]
          : { cards: recognized.length ? recognized : pickLandlordRange(range, leadPattern(match)) };
        const outside = [...gesture.before].filter(card => !range.includes(card));
        if (combo?.cards.length && combo.cards.every(card => gesture.before.has(card))) {
          selectCards([...gesture.before].filter(card => !combo.cards.includes(card)));
        } else if (gesture.adding) {
          const joined = [...outside, ...range];
          const legal = fast ? resolveDrawFastPlay(joined, match.lead?.pattern, match.fastSequence===true)
            : identify(joined, 'landlord', undefined);
          if (outside.length && legal) selectCards(joined);
          else if (combo?.cards.length) selectCards([...outside, ...combo.cards]);
        }
      }
      void sound.play('select');
    } else if (gesture.mode === 'range') {
      selectCards([...gesture.before]);
    }
  }

  async function dispatch(action: CardTableAction, release?: TableSpot) {
    const request = ++actionRequest;
    pendingDrop = release && (action.kind === 'cards' || action.kind === 'cover')
      ? {origin:release,kind:action.kind,card:action.cards[0]} : undefined;
    sending = true;
    localError = '';
    render();
    try {
      await options.onAction(action);
    } catch (error) {
      if (request === actionRequest && !disposed) {
        clearDrop();
        localError = error instanceof Error ? error.message : '操作未完成，请重试';
      }
    } finally {
      if (request === actionRequest && !disposed) {
        sending = false;
        if (pendingDrop) dragLayer.replaceChildren();
        render();
      }
    }
  }

  function playCards(cards: number[], release?: TableSpot) {
    const match = currentCards();
    if (!mayAct() || match?.stage !== 'cards' || !cards.length) return;
    if (game() === 'sevens' && match.canCover) {
      if (cards.length === 1 && match.hand.includes(cards[0])) void dispatch({ kind: 'cover', cards }, release);
      return;
    }
    if (game() === 'fast' && cards.length === 1 && cards[0] >= 52) {
      localError = '大小王不能单独出牌';
      render();
      return;
    }
    const valid = game() === 'fast' ? resolveDrawFastPlay(cards, match.lead?.pattern, match.fastSequence===true)
      : game() === 'sevens' ? cards.length === 1 && !!match.eligible?.includes(cards[0]) : identify(cards, 'landlord', leadPattern(match));
    if (!valid) {
      localError = game() === 'sevens' ? '这张牌还不能接' : match.lead ? (game()==='fast'&&match.fastSequence?'请接同型下一点、同型的 2 或更大的炸弹':'牌型不符或压不过上手') : '请选择合法牌型';
      render();
      return;
    }
    void dispatch({ kind: 'cards', cards }, release);
  }

  async function roundAction(action: RoundAction) {
    if (!options.onRoundAction || roundBusy || state?.phase !== 'finished') return;
    const round = state;
    roundBusy = true;
    localError = '';
    render();
    try {
      await options.onRoundAction(action);
    } catch (error) {
      if (!disposed && state?.id === round.id && state.round === round.round && state.phase === 'finished') {
        localError = error instanceof Error ? error.message : '操作未完成，请重试';
      }
    } finally {
      if (!disposed && state?.id === round.id && state.round === round.round && state.phase === 'finished') {
        roundBusy = false;
        render();
      }
    }
  }

  function showRules(open: boolean, control?: HTMLElement) {
    const trigger=control ?? (rulesTrigger?.isConnected ? rulesTrigger : content.querySelector<HTMLButtonElement>('[data-action=rules]'));
    trigger?.setAttribute('aria-expanded',String(open));
    if(open){
      rulesTrigger=trigger;
      endSwipe();
      closingRules=false;
      rules.hidden=false;
      host.setAttribute('data-rules-open','');
      rulesBody.scrollTop=0;
      closeRules.focus();
      content.inert=true;
      content.setAttribute('aria-hidden','true');
      rulesMotion.enter();
    }else if(!closingRules){
      closingRules=true;
      rulesMotion.exit(()=>{
        closingRules=false;
        rules.hidden=true;
        host.removeAttribute('data-rules-open');
        content.inert=false;
        content.removeAttribute('aria-hidden');
        (rulesTrigger?.isConnected ? rulesTrigger : content.querySelector<HTMLButtonElement>('[data-action=rules]'))?.focus({preventScroll:true});
        rulesTrigger=null;
      });
    }
  }

  function click(event: MouseEvent) {
    // A captured card swipe can end with a click retargeted to the table.
    const startedBlank = pressedBlank;
    pressedBlank = false;
    const target = event.target as HTMLElement;
    if(target.closest('[data-table-menu]'))return;
    const button = target.closest('button');
    if (!rules.hidden) {
      if (target === rules || button === closeRules) showRules(false);
      return;
    }
    if (button?.dataset.action === 'rules') {
      showRules(true);
      return;
    }
    if (button?.dataset.action === 'menu') {
      options.onMenu?.();
      return;
    }
    if (button?.dataset.action === 'round-leave' || button?.dataset.action === 'round-replay') {
      if (!button.disabled) void roundAction(button.dataset.action === 'round-leave' ? 'leave' : 'replay');
      return;
    }
    if (!button) {
      if (startedBlank && !swipe && selected.size && isBlank(target)) selectCards([]);
      return;
    }
    if (button.disabled || !state?.match || !mayAct()) return;
    sound.unlock();
    const { action, card } = button.dataset;
    if (card !== undefined) {
      if (event.detail !== 0) return;
      toggleCard(Number(card));
      void sound.play('select');
    } else if (action === 'hint') {
      if (!hints.length) return;
      const { cards } = hints[hintIndex];
      hintIndex = (hintIndex + 1) % hints.length;
      selectCards(cards);
      void sound.play('select');
    } else if (action === 'pass') {
      void dispatch({ kind: 'pass' });
    } else if (action?.startsWith('bid-')) {
      void dispatch({ kind: 'bid', points: Number(action.slice(4)) });
    } else if (action === 'play') {
      playCards([...selected]);
    } else if (action === 'raise-more' || action === 'raise-less') {
      if (raise === null) return;
      raise += action === 'raise-more' ? 1 : -1;
      render();
      // Keep keyboard users at the stepper when a button reaches its limit.
      if (!root.activeElement) content.querySelector<HTMLButtonElement>('[data-action="raise"]')?.focus({preventScroll:true});
    } else if (action === 'raise' && raise !== null) {
      void dispatch({ kind: 'raise', amount: raise });
    } else if (action && Object.hasOwn(chipLabels, action)) {
      void dispatch({ kind: action } as ChipAction);
    }
  }
  board.addEventListener('keydown', event => {
    if (rules.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      showRules(false);
    } else if (event.key === 'Tab') {
      event.preventDefault();
      (root.activeElement === closeRules ? rulesBody : closeRules).focus();
    }
  });
  board.addEventListener('click', click);
  board.addEventListener('pointerdown', startSwipe);
  board.addEventListener('pointermove', moveSwipe);
  board.addEventListener('pointerup', endSwipe);
  board.addEventListener('pointercancel', endSwipe);
  board.addEventListener('lostpointercapture', endSwipe);
  return {
    update, selectCards,
    openRules: (control: HTMLElement) => showRules(true, control),
    setSound: sound.setEnabled,
    unlockSound: sound.unlock,
    previewSound: ()=>sound.play('deal'),
    destroy() {
      rulesTrigger?.setAttribute('aria-expanded','false');
      host.removeAttribute('data-rules-open');
      endSwipe();
      disposed = true;
      stopShuffle();
      impact?.cancel();
      view.clearTimeout(effectTimer);
      view.clearTimeout(revealTimer);
      view.clearTimeout(clockTimer);
      rulesMotion.reset();
      travel.destroy();
      sound.destroy();
      resize.disconnect();
      sheet.remove();
      board.remove();
    },
  };
}
