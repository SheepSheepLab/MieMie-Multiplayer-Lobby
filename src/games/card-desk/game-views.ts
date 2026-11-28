import { cardFace } from './card-face';
import { classicCardBack } from '../table-art';
import { blackjackNames } from '../blackjack.mjs';
import { drawFastChoices } from '../fast.mjs';
import { rankNames } from '../holdem.mjs';
import { sevensLaneState, sevensRankOrder } from '../sevens.mjs';
import { cardAt, rankLabels, rankOf, suits } from '../cards.mjs';
import sevensArt from './assets/sevens.jpg';
import fastArt from './assets/fast.jpg';
import holdemArt from './assets/holdem.jpg';
import blackjackArt from './assets/blackjack.jpg';
import landlordArt from './assets/moon-pavilion.jpg';
import type { BlackjackScore, BlackjackView, CardChoice, CardMatch, CardTableSnapshot, ChipAction, GameId, HoldemView } from './types';

export const escape = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
export const formatScore = (value: number) => value > 0 ? `+${value}` : String(value).replace('-', '−');

export function anchorName(state: CardTableSnapshot, seat: number) {
  const name = state.players[seat];
  if (seat === state.mySeat) return name ? `${escape(name)}（你）` : '你';
  return name ? escape(name) : '空位';
}

export function actionButton(label: string, action: string, enabled: boolean, primary = false, describedBy?: string) {
  return `<button type="button" class="action${primary ? ' primary' : ''}" data-action="${action}"${describedBy ? ` aria-describedby="${describedBy}"` : ''} ${enabled ? '' : 'disabled'}>${label}</button>`;
}

export const games = {
  landlord: { title: '斗地主', symbol: '♣', art: landlordArt, rules: [] },
  sevens: { title: '憋七', symbol: '♠', art: sevensArt, rules: [
    ['开局', '3 至 4 人，共 52 张牌，全部发完。黑桃 7 持有者先打出黑桃 7。'],
    ['接牌', '每次只出一张。任意花色都从 7 开始，沿同花色两端向外接相邻的一张牌。牌序从 A（1）到 K（13），两端不相连。手里有牌能接时必须出牌。'],
    ['斩龙', '接到 A，封住同花色高端还没出的牌。接到 K，封住同花色低端还没出的牌。被封的牌只能留待扣牌。手里还有其他花色能接时必须出牌。'],
    ['扣牌与超时', '手里完全没有牌能接时，任选一张手牌面朝下扣掉。扣掉的牌不再参与接龙。可出牌时限 15 秒，超时出最大可接牌。只能扣牌时限 5 秒，超时扣最小手牌。A 算 1，J、Q、K 分别算 11、12、13。'],
    ['提示', '反复点击「提示」可轮换选中可接牌。必须扣牌时，从点数最小的手牌开始轮换，仍可自行选择任意一张。'],
    ['结算', '所有人处理完手牌后结算。扣分是扣牌张数加扣牌点数之和，扣分最低者获胜。其他玩家按高出最低扣分的差额付分，每差 1 分付 1 分。并列赢家平分，余分按座位顺序分配。'],
  ] },
  fast: { title: '跑得快', symbol: '♠', art: fastArt, rules: [
    ['抽五张', '3 至 4 人，使用含大小王的 54 张牌。每人先拿 5 张，庄家首出前先摸 1 张，拿 6 张牌领出。庄家每局轮换，按逆时针行动。'],
    ['接牌', '普通牌型须同型同张数，通常只接紧邻的下一点。单张 2 可压任何较小单张，对 2 可压任何较小对子。顺子至少 5 张，不含 2。炸弹可跨牌型。'],
    ['炸弹与王', '三张及以上同点牌就是炸弹。先比张数，同张数以 2 最大。只选大小王两张会打出王炸。王不能单出，和普通牌一起出时会自动补点数。'],
    ['过牌与补牌', '其他玩家都过牌后，从最后出牌的人开始依次各补一张，由他重新领出。牌堆抽光即停止补牌。领出的人如果只剩单张王，领出权依次交给能出牌的玩家。'],
    ['结算', '先出完的玩家赢。对手每剩一张扣一分。没出过牌与被炸各翻倍，可叠加。被炸多次只算一次。'],
  ] },
  holdem: { title: '德州扑克', symbol: '♥', art: holdemArt, rules: [
    ['发牌和盲注', '3 至 4 人。每局每人从 100 筹码开始，小盲 1、大盲 2，庄位轮换。每人两张私牌，桌面依次公开三张翻牌、一张转牌和一张河牌。'],
    ['下注', '当前轮无须补筹码时可过牌，否则可跟注或弃牌。加注金额是你本轮下注后的总额。筹码不足可以全下，短额全下不一定重开加注。'],
    ['摊牌', '用私牌和公共牌凑最好的五张。从大到小为同花顺、四条、葫芦、同花、顺子、三条、两对、一对、高牌。比牌相同平分可争夺的底池，平分余筹从按钮位左手起按座位分配。'],
    ['主池和边池', '全下只争夺自己有资格参与的底池。无人跟注的超出部分退回。只剩一人时直接结算，私牌保持盖住。'],
  ] },
  blackjack: { title: '21 点', symbol: '♣', art: blackjackArt, rules: [
    ['点数与庄家', '3 至 4 人，使用 54 张牌，基础每手 10 分。J、Q、K 算 10，A 算 1 或 11，王算 0 或 10，取不爆的最大点数。首次掷骰定庄，同点重掷。闲家行动结束后，庄家低于 17 点会自动补牌，到 17 点停牌。'],
    ['要牌与分牌', '可要牌、停牌。起手可以加倍，只再拿一张。起手同点牌可分成两手，各自结算。分开的 A 各补一张，分牌后不能组成起手杰克。'],
    ['特殊牌', '起手 A 加 10、花牌或王为杰克（×2），起手双王 ×10，三张 7 为七小龙（×7），五张不爆为五小龙（×5），第 5 张爆牌则输 5 倍。首位达成双王、七小龙或五小龙的玩家可接庄。'],
    ['挑战庄家', '庄家起手杰克时，普通手牌可以认赔 2 倍，或挑战五小龙，达成赢 5 倍，失败输 5 倍。玩家杰克与庄家杰克打平，双王压杰克。'],
  ] },
} satisfies Record<GameId, { title: string; symbol: string; art: string; rules: string[][] }>;

export const sheddingMatch = (state?: CardTableSnapshot) => state?.match && !('family' in state.match) ? state.match : null;
export const pokerMatch = (state?: CardTableSnapshot) => state?.match && 'family' in state.match ? state.match : null;

export function fastHints(match: CardMatch, hand = match.hand) {
  const groups = new Map<number, number>();
  for (const card of hand) groups.set(rankOf(card), (groups.get(rankOf(card)) ?? 0) + 1);
  const splitCost = ({ cards, wildRanks }: CardChoice) => {
    const used = new Map<number, number>();
    for (const card of cards) used.set(rankOf(card), (used.get(rankOf(card)) ?? 0) + 1);
    return Object.keys(wildRanks ?? {}).length * 3 + [...used].filter(([rank, count]) => count < groups.get(rank)!).length;
  };
  const choices = drawFastChoices(hand, match.lead?.pattern,false,{},match.fastSequence===true);
  const tier = ({ pattern }: (typeof choices)[number]) => match.lead
    ? pattern.kind === match.lead.pattern.kind ? 0 : pattern.kind === 'single' ? 1 : 2 : 0;
  choices.sort((a, b) => tier(a) - tier(b)
    || (match.lead ? 0 : b.cards.length - a.cards.length)
    || splitCost(a) - splitCost(b) || a.pattern.rank - b.pattern.rank);
  const seen = new Set<string>();
  return choices.filter(({ cards }) => {
    const key = cards.join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export const stageNames = { preflop: '翻牌前', flop: '翻牌', turn: '转牌', river: '河牌' } satisfies Record<HoldemView['stage'], string>;
export const chipLabels: Record<string, string> = {
  fold: '弃牌', check: '过牌', call: '跟注', raise: '加注', 'all-in': '全下',
  hit: '要牌', stand: '停牌', double: '加倍', split: '分牌', challenge: '挑战', concede: '认赔',
};

export function sevensField(match: CardMatch | null) {
  const opening = match?.ply === 0 && match.coveredCounts;
  return `<div class="sevens-board" aria-label="接牌区">${suits.map((suit, index) => {
    const lane = match?.lanes?.[index];
    return `<div class="sevens-lane${index % 2 ? ' red-lane' : ''}" data-suit="${index}"><span class="suit-badge">${suit}</span>
      ${sevensRankOrder.map(rank => {
        const state = sevensLaneState(lane, rank);
        const played = state === 'played';
        const open = state === 'open' && (!opening || index === 0);
        const label = rankLabels[rank];
        const marker = played ? 'data-played' : open ? 'data-open'
          : state === 'sealed' ? `data-sealed role="img" aria-label="${suit}${label}已封锁"` : '';
        return `<span data-rank="${label}" ${marker}>
          ${played ? cardFace(cardAt(index,rank))+`<b class="lane-rank" aria-hidden="true">${label}</b>` : label}</span>`;
      }).join('')}</div>`;
  }).join('')}</div>`;
}

const back = `<span class="back" role="img" aria-label="盖住的牌">${classicCardBack(true)}</span>`;
const strip = (cards: number[], hidden = 0, hideFirst = false) => {
  const faces = cards.map(card => cardFace(card)).join(''), backs = back.repeat(hidden);
  return `<div class="card-strip" style="--strip-length:${Math.max(1, cards.length + hidden)}">${hideFirst ? backs + faces : faces + backs}</div>`;
};

function blackjackScore(score: BlackjackScore) {
  return score.kind === 'ordinary' ? `${score.total} 点` : `${blackjackNames[score.kind as keyof typeof blackjackNames]} · ${score.total} 点`;
}

export function pokerField(match: HoldemView | BlackjackView, state: CardTableSnapshot) {
  if (match.family === 'holdem') {
    return `<div class="poker-field"><span class="field-caption">${stageNames[match.stage]} · 公共牌</span>${strip(match.board, 5 - match.board.length)}
      <span class="play-label pot">底池 <strong>${match.pot}</strong></span></div>`;
  }
  const dice = match.ply === 0 && match.dice.at(-1)?.length
    ? `<span class="play-label">定庄骰 · ${match.dice.at(-1)!.map(roll => `${anchorName(state, roll.seat)} ${roll.value}`).join(' / ')}</span>` : '';
  if (match.dealer === state.mySeat) return `<div class="poker-field">${dice}</div>`;
  return `<div class="poker-field"><span class="field-caption">${anchorName(state, match.dealer)} · 庄家</span>
    ${strip(match.dealerCards, match.dealerScore ? 0 : 1)}
    ${match.dealerScore ? `<span class="play-label">${blackjackScore(match.dealerScore)}</span>` : dice}</div>`;
}

export function pokerHand(match: HoldemView | BlackjackView, active: boolean, mySeat: number) {
  if (match.family === 'holdem') {
    return match.hand.length ? `<div class="chip-hands"><div class="chip-hand">${strip(match.hand)}<span>你的底牌</span></div></div>` : '';
  }
  if (match.dealer === (match.handSeat ?? mySeat) && match.dealerScore) {
    return `<div class="chip-hands"><div class="chip-hand" role="group" aria-label="你的庄家手牌">${strip(match.dealerCards)}
      <span>${blackjackScore(match.dealerScore)}</span></div></div>`;
  }
  const split = match.hands.length > 1;
  const largest = Math.max(...match.hands.map(hand => hand.cards.length), 1);
  return `<div class="chip-hands"${split ? ` data-split style="--largest-hand:${largest}"` : ''}>
    ${match.hands.map((hand, index) => {
      const label = `第 ${index + 1} 手`;
      return `<div class="chip-hand"${split ? ` role="group" aria-label="${label}"` : ''} ${active && index === match.handIndex ? 'data-active aria-current="true"' : ''}>
        ${strip(hand.cards)}<span class="chip-hand-caption">${split ? `<strong>${label}</strong>` : ''}
          <span>${blackjackScore(hand.score)} · ${hand.wager} 分</span></span></div>`;
    }).join('')}</div>`;
}

export function blackjackGuestCards(match: BlackjackView, seat: number) {
  const hands = match.exposedHands?.[seat];
  return hands?.length ? `<div class="dealer-peek"${hands.length > 1 ? ' data-split' : ''} role="group" aria-label="闲家明牌与盖牌">
    ${hands.map(hand => strip(hand.cards, hand.hidden, true)).join('')}</div>` : '';
}

export function pokerActions(match: HoldemView | BlackjackView, canAct: boolean, raise: number | null) {
  if (match.family === 'blackjack') {
    const choices = match.dealerJack ? ['concede', 'challenge'] : ['stand', 'split', 'double', 'hit'];
    return `<div class="action-row chip-actions">${choices.map(kind => actionButton(chipLabels[kind], kind, canAct && match.options.includes(kind as ChipAction['kind']), kind === 'challenge' || kind === 'hit')).join('')}</div>`;
  }
  const opts = match.options;
  const legalRaise = canAct && opts?.canRaise && raise !== null && raise >= opts.min && raise <= opts.max;
  const check = !!opts?.check;
  const callDescription = canAct && !check && (opts?.call ?? 0) > 0 ? 'holdem-call-amount' : undefined;
  return `<div class="poker-actions" role="group" aria-label="德州扑克操作">
    ${actionButton('弃牌', 'fold', canAct && !!opts)}
    ${actionButton(check ? '过牌' : '跟注', check ? 'check' : 'call', canAct && !!opts, true, callDescription)}
    <div class="poker-stepper" role="group" aria-label="调整加注总额">
      <button type="button" data-action="raise-less" aria-label="减少一筹码" ${legalRaise && raise > opts.min ? '' : 'disabled'}>−</button>
      <output aria-label="加注总额">${raise ?? '—'}</output>
      <button type="button" data-action="raise-more" aria-label="增加一筹码" ${legalRaise && raise < opts.max ? '' : 'disabled'}>+</button>
    </div>
    ${actionButton('加注', 'raise', !!legalRaise)}
    ${actionButton('全下', 'all-in', canAct && !!opts?.canAllIn)}
  </div>`;
}

export function pokerResult(match: HoldemView | BlackjackView, state: CardTableSnapshot) {
  if (match.family === 'holdem') {
    return `<div class="result-detail call-result">${match.board.length ? strip(match.board) : ''}
      ${match.revealed.length ? `<div class="showdown">${match.revealed.map(({ seat, cards, category }) =>
        `<div>${strip(cards)}<span>${anchorName(state, seat)} · ${rankNames[category]}</span></div>`).join('')}</div>` : ''}
      ${state.result?.pots?.map((pot, index) => `<div>${index ? `边池 ${index}` : '主池'} ${pot.amount} · ${pot.winners.map(seat => anchorName(state, seat)).join('、')}</div>`).join('') ?? ''}
    </div>`;
  }
  const mySeat=match.handSeat ?? state.mySeat;
  const isDealer=match.dealer===mySeat;
  return `<div class="result-detail">${isDealer ? pokerHand(match,false,mySeat) : strip(match.dealerCards)}
    ${match.dealerScore ? `<div>庄家 · ${blackjackScore(match.dealerScore)}</div>` : ''}
    ${!isDealer && match.hands.length ? `<div class="result-personal" role="group" aria-label="你的手牌"><span>你的手牌</span>${pokerHand(match,false,mySeat)}</div>` : ''}
    ${match.breakdown.flatMap((hands, seat) => hands.map(({ kind, total, delta }, index) =>
      `<div>${anchorName(state, seat)}${hands.length > 1 ? ` 第 ${index + 1} 手` : ''} · ${kind === 'ordinary' ? `${total} 点` : blackjackNames[kind as keyof typeof blackjackNames]} · ${formatScore(delta)}</div>`)).join('')}
    ${state.result?.nextDealer != null ? `<div>下局庄家 · ${anchorName(state, state.result.nextDealer)}</div>` : ''}
  </div>`;
}

