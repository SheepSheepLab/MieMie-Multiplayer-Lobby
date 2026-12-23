import { tileRank, tileSuit } from '../mahjong-shapes.mjs';
import { directions, sideways, type TileFacing, type Direction } from './tile-art';
import type { GameId, MahjongSnapshot, MahjongView, Meld } from './types';

export const seats = [0, 1, 2, 3];
export const suits = ['万', '筒', '条'];
export const winds = ['东', '南', '西', '北'];
const honors = [...winds, '白', '发', '中'];
const ranks = '一二三四五六七八九';
export const escape = (value: string) => value.replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
export const tileName = (tile: number) => tile >= 27 ? honors[tile - 27] : ranks[tileRank(tile) - 1] + suits[tileSuit(tile)];
export const sideOf = (seat: number, viewer: number) => directions[(seat - Math.max(0, viewer) + 4) % 4];
export const seatName = (state: MahjongSnapshot, seat: number) => escape(state.players[seat] ?? `座位 ${seat + 1}`);
export const signed = (n: number) => n > 0 ? `+${n.toLocaleString('zh-CN')}` : n.toLocaleString('zh-CN').replace('-', '−');

export const rules = {
  sichuan: [
    ['换三张和定缺', '四人用万、筒、条共 108 张。开启换三张时，先交换同花色的三张手牌。手里有定缺花色时要先打这一门，打完后可以出其他两门，也可以碰、杠或和牌。之后再次摸到缺门的牌，仍要优先打出。'],
    ['血战到底', '可以碰、杠、自摸、点和和一炮多响。已和的玩家退出本手，其余玩家继续，三家和牌或摸完牌墙结算。'],
    ['番数和流局', '封顶三番。点和由出牌者付分，自摸每位在打的对手多付一分。杠即时计分，杠后点炮转给和牌者。流局查花猪、查叫，并退还未听者未转移的杠分。'],
  ],
  riichi: [
    ['东风场', '四人起始 30,000 点，136 张牌，无赤宝牌。经过东一至东四局，庄家和牌或流局听牌时连庄。每手先结算，再继续东风场。'],
    ['吃碰杠与和牌', '只能吃上家的牌。和牌须有役，宝牌用于加番。断幺九可以副露，振听时只可自摸。多人荣和时按离放铳者最近的一家处理。'],
    ['立直与积分', '门前听牌可付 1,000 点立直，点击立直后选择符合条件的舍牌。牌墙耗尽时罚符共 3,000 点，本场和供托跨手保留，终局按点数排名。'],
  ],
} satisfies Record<GameId, string[][]>;

export const gameNames = { sichuan: '四川麻将', riichi: '日本麻将' };
export const phaseName = (match: MahjongView) => match.family === 'riichi' ? `东${ranks[match.kyoku - 1]}局`
  : match.stage === 'exchange' ? '换三张' : match.stage === 'lack' ? '定缺' : '血战到底';
export const actionNames: Record<string, string> = {
  chi: '吃', pon: '碰', open: '明杠', closed: '暗杠', upgrade: '加杠', pass: '过',
  riichi: '立直', ron: '荣和', tsumo: '自摸', hu: '和牌', continue: '继续东风场', discard: '打出',
};
const sichuanTags: Record<string, string> = { flat: '平和', triplets: '碰碰和', pairs: '七对', pure: '清一色',
  'single-wait': '金钩钓', roots: '根', rinshan: '杠上开花', 'discard-kong': '杠上炮', rob: '抢杠', last: '海底' };
const riichiTags: Record<string, string> = {
  riichi:'立直','double-riichi':'两立直',ippatsu:'一发','menzen-tsumo':'门前清自摸和',pinfu:'平和',
  iipeikou:'一杯口',ryanpeikou:'二杯口',tanyao:'断幺九',haku:'白',hatsu:'发',chun:'中',
  'seat-wind':'自风','round-wind':'场风',chankan:'抢杠',rinshan:'岭上开花',haitei:'海底摸月',
  houtei:'河底捞鱼',chiitoitsu:'七对子',ittsuu:'一气通贯',sanshoku:'三色同顺','sanshoku-sets':'三色同刻',
  toitoi:'对对和',sanankou:'三暗刻',sankantsu:'三杠子',chanta:'混全带幺九',junchan:'纯全带幺九',
  honroutou:'混老头',shousangen:'小三元',honitsu:'混一色',chinitsu:'清一色',renhou:'人和',
  dora:'宝牌',ura:'里宝牌',tenhou:'天和',chiihou:'地和',kokushi:'国士无双',chuuren:'九莲宝灯',
  ryuuiisou:'绿一色',suuankou:'四暗刻',suukantsu:'四杠子',chinroutou:'清老头',tsuuiisou:'字一色',
  daisangen:'大三元',shousuushii:'小四喜',daisuushii:'大四喜',
  mangan:'满贯',haneman:'跳满',baiman:'倍满',sanbaiman:'三倍满','four-baiman':'四倍满',yakuman:'役满',
};

export function glyph(tile: number | null, facing: TileFacing = 'hand') {
  if (tile == null && facing === 'hand') return '';
  const index = tile ?? 34;
  return `<i class="glyph" style="--x:${index % 8 * 100 / 7}%;--y:${Math.floor(index / 8) * 25}%" aria-hidden="true"></i>`;
}

export function tileFace(tile: number | null, attrs = '', facing: TileFacing = 'hand') {
  return `<span class="tile${tile == null ? ' back' : ''}" data-face="${facing}" role="img" aria-label="${tile == null ? '盖牌' : tileName(tile)}" ${attrs}>${glyph(tile, facing)}</span>`;
}

export function meldRow(melds: Meld[], seat: number, side: Direction) {
  if (!melds.length) return '';
  return `<div class="melds" data-meld="${seat}" aria-label="副露">${melds.map(meld => {
    const name = actionNames[meld.kind] ?? '副露';
    const tiles = [...meld.tiles];
    const from = meld.source == null ? 0 : (meld.source - seat + 4) % 4;
    let calledIndex = -1;
    if (meld.kind === 'chi') {
      const acquired = meld.claimed == null ? -1 : tiles.indexOf(meld.claimed);
      if (acquired >= 0) {
        tiles.unshift(tiles.splice(acquired, 1)[0]);
        calledIndex = 0;
      }
    } else if (meld.kind !== 'closed' && from) {
      calledIndex = from === 3 ? 0 : from === 2 ? 1 : tiles.length - 1;
    }
    const label = `${name} ${tiles.map(tile => tile == null ? '盖牌' : tileName(tile)).join('、')}`;
    return `<div class="meld" role="group" aria-label="${label}" title="${label}">
      ${tiles.map((tile, index) => {
        const called = index === calledIndex;
        return tileFace(tile, called ? 'data-called' : '', called ? sideways(side) : side);
      }).join('')}
    </div>`;
  }).join('')}</div>`;
}

export function player(state: MahjongSnapshot, seat: number) {
  const match = state.match;
  const side = sideOf(seat, state.mySeat);
  const wind = winds[(seat - (match?.dealer ?? 0) + 4) % 4];
  const reach = match?.family === 'riichi' ? match.reach[seat] : 0;
  const lack = match?.family === 'sichuan' ? (seat === state.mySeat ? match.choice : match.lack[seat]) : null;
  const won = match?.family === 'sichuan' && match.wins.some(item => item.seat === seat);
  const active = match?.turn === seat && match.stage === 'discard' || match?.pending?.source === seat && match.stage === 'claim';
  const balance = match ? (match.points[seat] ?? 0).toLocaleString('zh-CN') : state.players[seat] ? '已入座' : '等待入座';
  const tag = won ? '已和' : reach ? '立直' : lack != null ? `缺${suits[lack]}` : match?.submitted[seat] && (match.stage === 'lack' || match.stage === 'exchange')
    ? '已确认' : match?.dealer === seat ? '庄' : '';
  return `<div class="player ${side}" data-seat="${seat}" ${active ? 'data-active aria-current="true"' : ''}>
    <span class="wind" aria-label="${wind}风">${wind}</span>
    <div class="player-info"><span class="player-name" title="${seatName(state, seat)}">${seatName(state, seat)}${seat === state.mySeat ? ' <small>你</small>' : ''}</span>
      <span class="balance">${balance}${tag ? ` <span class="tag">${tag}</span>` : ''}</span></div>
  </div>`;
}

export function resultDetails(state: MahjongSnapshot, match: MahjongView) {
  if (match.family === 'sichuan') {
    return `<div class="round-details">${match.wins.map(win => `<div><b>${seatName(state, win.seat)}</b> ${win.seat === win.source ? '自摸' : '和牌'} · ${win.score.fan} 番
      <small>${win.score.tags.map(tag => sichuanTags[tag.key] ?? tag.key).join(' · ')}</small></div>`).join('')}
      ${match.drawResults.map(row => `<div><b>${seatName(state, row.seat)}</b> · ${row.pig ? '花猪' : row.points ? '已听牌' : '未听牌'}</div>`).join('')}
      ${state.result?.nextDealer == null ? '' : `<div>下局庄家 · ${seatName(state, state.result.nextDealer)}</div>`}</div>`;
  }
  const result = match.handResult;
  if (!result) return '';
  const score = result.kind === 'win' ? result.score : null;
  return `<div class="round-details">${score ? `<div><b>${score.yakuman ? `${score.yakuman} 倍役满` : `${score.han} 番 · ${score.fu} 符`}</b>${score.limit && score.limit !== 'yakuman' ? ` · ${riichiTags[score.limit] ?? score.limit}` : ''} · ${score.value.toLocaleString('zh-CN')} 点</div>
    <div>${score.tags.map(tag => riichiTags[tag.key] ?? tag.key).join(' · ')}</div>` : `<div>${result.kind === 'draw' ? result.tenpai.filter(Boolean).length : 0} 家听牌</div>`}
    ${result.kind === 'win' && result.ura.length ? `<div class="reveal-row"><span>里宝牌指示</span>${result.ura.map(tile => tileFace(tile)).join('')}</div>` : ''}
    ${match.revealed.map(row => `<div class="reveal-row" aria-label="${seatName(state, row.seat)}公开手牌"><span>${seatName(state, row.seat)}</span><div>
      ${row.tiles.map(tile => tileFace(tile)).join('')}${row.winning == null ? '' : tileFace(row.winning, 'data-winning')}</div></div>`).join('')}</div>`;
}

export function titleForResult(state: MahjongSnapshot, match: MahjongView, finished: boolean) {
  if (finished && state.result?.reason.endsWith('-retired')) return '玩家退出 · 本局结算';
  if (finished && match.family === 'riichi') return '东风场结束';
  if (match.family === 'sichuan') return match.wins.length ? '血战结算' : '牌墙摸尽';
  const result = match.handResult;
  return result?.kind === 'win' ? `${seatName(state, result.seat)}${result.seat === result.source ? '自摸' : '荣和'}` : '荒牌流局';
}
