import styles from './table.css';
import tableOverlayStyles from '../table-overlays.css';
import { tableRulesMarkup } from '../table-overlays';
import { directions, setTileArt, sideways, type Direction } from './tile-art';
import { tileSuit } from '../mahjong-shapes.mjs';
import { createSound, type Cue } from '../card-desk/sound';
import {
  actionNames, escape, gameNames, glyph, meldRow, phaseName, player, resultDetails, rules, seatName, seats,
  sideOf, signed, suits, tileFace, tileName, titleForResult, winds,
} from './markup';
import type { GameId, MahjongAction, MahjongSnapshot, MahjongView, Option, RoundAction } from './types';
export type * from './types';

export type TableOptions = {
  onAction(action: MahjongAction): void | Promise<void>;
  onRoundAction(action: RoundAction, control: HTMLElement): void | Promise<void>;
  sound?: boolean;
  externalRules?: boolean;
  audioContext: () => AudioContext | undefined;
  onAudioStatus: (status: string, failed: boolean) => void;
};

const rounds = ['顺序换牌', '对家换牌', '逆序换牌'];
const distance = (a: DOMRect, b: DOMRect) => ({ x: a.x + a.width / 2 - b.x - b.width / 2, y: a.y + a.height / 2 - b.y - b.height / 2 });
const fit = (min: number, value: number, max: number) => Math.min(max, Math.max(min, value));
const button = (label: string, name: string, active = true, tone = '') =>
  `<button type="button" class="command ${tone}" data-cmd="${name}" ${active ? '' : 'disabled'}>${label}</button>`;

function compassSeat(match: MahjongView) {
  return match.pending?.source ?? match.turn;
}

function availableTile(match: MahjongView, index: number, selected: number[], reach: boolean) {
  const tile = match.hand[index];
  if (match.stage === 'exchange') return match.options.some(option => option.kind === 'exchange')
    && (!selected.length || tileSuit(tile) === tileSuit(match.hand[selected[0]]));
  if (match.family === 'riichi' && match.reach[match.turn] && match.drawn != null && index !== match.hand.lastIndexOf(match.drawn)) return false;
  return match.options.some(option => option.kind === (reach ? 'riichi' : 'discard') && option.tiles?.includes(tile));
}

type RiverLine = { depth: number; start: number; count: number; origin?: number };

type RiverBank = {
  front: boolean; backwards: boolean; pitch: number; axis: number; half: number;
  cross: number; inset: number; depthPitch: number; fullDepth: number; lines: RiverLine[];
};
type RiverFit = { core: number; banks: RiverBank[]; fits: boolean };
type RiverCache = { previous?: { key: string; unit: number; center: number; layout: RiverFit } };

function fitCourt(arena: HTMLElement, handUnit: number, game: GameId, phoneLandscape: boolean, cache: RiverCache) {
  const width = arena.clientWidth, height = arena.clientHeight;
  if (!width || !height) return;
  const courtLeft = arena.getBoundingClientRect().left;
  const pixelRatio = arena.ownerDocument.defaultView?.devicePixelRatio ?? 1;
  const snapX = (x: number) => Math.round((courtLeft + x) * pixelRatio) / pixelRatio - courtLeft;
  const small = width < 490;
  const tightCorners = width < 340;
  const shallow = height < 275 && width > height * 1.6;
  const top = shallow ? 37 : small ? 62 : 81;
  const bottom = height - (shallow ? 6 : small ? 40 : 49);
  const initialCenter = (top + bottom) / 2;
  const eastTailTop = tightCorners ? top : Math.max(top, height * (shallow ? .16 : .19) + (small ? 34 : 42));
  const rackTop = Math.max(height * (shallow ? .31 : .23), eastTailTop);
  const rackBottom = height - (shallow ? 18 : 32);
  const rackSpace = Math.max(0, rackBottom - rackTop);
  const sideEdge = width * .025;
  const twoMeldColumns = shallow || (!small && height < 385);
  const sideMeldUnit = fit(11, Math.min(width * (small ? .055 : .036), rackSpace * (shallow ? .14 : .10)), 32);
  // Reserve the whole lane before any calls. Existing discards keep their slots when melds appear.
  const meldLane = sideEdge + sideMeldUnit * (80 / 53) * (twoMeldColumns ? 2 : 1) + (twoMeldColumns ? 7 : 4);
  const sideInset = Math.max(meldLane, small ? 29 : width < 760 ? 53 : 76);
  const reserve = 36;
  const perLine = 6;
  const flankPitch = .65;
  const flankReachExtra = .40;
  const target = Math.floor(handUnit * (small ? .97 : .88) * 4) / 4;

  const turnLine = phoneLandscape ? arena.nextElementSibling?.querySelector<HTMLElement>('.turn-line') : null;
  // Both offsets are local to the table; a parent window's transition cannot
  // resize a river. Timer text changes never enter this code path.
  const floor = turnLine ? turnLine.offsetTop - arena.offsetTop - 2 : bottom;
  const outerFloor = turnLine ? floor + turnLine.offsetHeight + 5 : bottom;
  if (turnLine) arena.style.setProperty('--river-extension', `${Math.max(0, outerFloor - height)}px`);
  else arena.style.removeProperty('--river-extension');
  const key = [game, width, height, target, floor, outerFloor].join('/');
  const solve = () => {
    let center = initialCenter;
    const plan = (unit: number, extendFront: boolean): RiverFit => {
      const core = shallow ? fit(30, unit * 3.3, 64) : fit(32, unit * 4.35, 106);
      const frontPitch = .91 * unit;
      const sidePitch = flankPitch * unit;
      const sidewaysFront = (80 / 53 - 1) * unit;
      const sidewaysFlank = flankReachExtra * unit;
      const frontHalf = (5 * frontPitch + unit + sidewaysFront) / 2;
      const sideHalf = (5 * sidePitch + unit + sidewaysFlank) / 2;
      const frontInset = Math.max(core / 2 + unit * .07, extendFront ? sideHalf - unit * .94 + 1 : 0);
      const flankInset = Math.max(core / 2 + unit * .18, frontHalf + unit * .03);

      const banks = directions.map(side => {
        const front = side === 'south' || side === 'north';
        const backwards = side === 'north' || side === 'east';
        const pitch = front ? frontPitch : sidePitch;
        const axis = front ? width / 2 : center;
        const half = front ? frontHalf : sideHalf;
        const cross = front ? center : width / 2;
        const inset = front ? frontInset : flankInset;
        const fullDepth = unit * (side === 'south' ? 80 / 60 : front ? 67 / 50 : 80 / 53);
        // The sprites include bevels and padding. Only that part overlaps the next tile.
        const depthPitch = unit * (side === 'south' ? 1.03 : front ? .94 : 1.33);
        const depthRoom = front ? Math.min(center - top, bottom - center) - inset : width / 2 - inset - sideInset;
        const depthCount = fit(0, 1 + Math.floor((depthRoom - fullDepth) / depthPitch), reserve / perLine);
        // The right river grows towards its player badge. Wrap its extension before reaching it.
        const alongRoom = half + (front ? width / 2 - sideInset : backwards ? center - eastTailTop : bottom - center);
        const extend = front === extendFront;
        const extra = front ? sidewaysFront : sidewaysFlank;
        const longest = extend ? Math.max(perLine, 1 + Math.floor((alongRoom - unit - extra) / pitch)) : perLine;
        const spread = shallow && front && extendFront;
        const lines: RiverLine[] = Array.from({ length: depthCount }, (_, depth) => {
          if (spread && depth > 0) return { depth, start: 0, count: Math.min(longest, reserve - perLine) };
          return { depth, start: 0, count: depth >= 2 && game === 'riichi' ? longest : perLine };
        });
        const room = lines.reduce((count, line) => count + line.count, 0);
        if (!spread && room < reserve && longest > perLine) {
          // On a small court the end of an outer row can hold the last few discards of a long hand.
          for (const line of [...lines].reverse()) {
            if (line.depth > 0 && line.count < longest) lines.push({ depth: line.depth, start: line.count, count: longest - line.count });
          }
        }
        return { front, backwards, pitch, axis, half, cross, inset, depthPitch, fullDepth, lines };
      });
      return { core, banks, fits: banks.every(bank => bank.lines.reduce((count, line) => count + line.count, 0) >= reserve) };
    };

    // Fit the whole hand of discards once, so drawing and claiming cannot move existing tiles.
    const preferFront = width > height * 1.15;
    let unit = target;
    let layout = plan(unit, preferFront);
    while (!layout.fits && unit > 5) {
      if (!shallow) {
        const alternate = plan(unit, !preferFront);
        if (alternate.fits) { layout = alternate; break; }
      }
      unit -= .25;
      layout = plan(unit, preferFront);
    }

    // Phone tables have room beside the center. Reserve all four full rivers at the
    // final scale before dealing, including the extra width of a riichi declaration.
    if (turnLine) {
      const baseline = unit;
      const originalDial = layout.core;
      const mid = (top + floor) / 2;
      const phonePlan = (size: number, mid: number) => {
        const dial = originalDial * size / baseline;
        const banks = layout.banks.map(bank => ({ ...bank, lines: [] as RiverLine[] }));
        const occupied: { left: number; right: number; near: number; north: boolean }[] = [];
        for (const side of ['north', 'south'] as const) {
          const bank = banks[directions.indexOf(side)], north = side === 'north';
          const pitch = .91 * size, reachWidth = size * 80 / 53;
          const depth = size * (north ? 67 / 50 : 80 / 60);
          const step = size * (north ? .94 : 1.03), inset = dial / 2 + 1;
          const half = ((perLine - 1) * pitch + reachWidth) / 2;
          const origin = width / 2 + (north ? half : -half);
          Object.assign(bank,{ pitch, cross:mid, inset, depthPitch:step, fullDepth:depth });
          type Segment = { near: number; left: number; line: RiverLine };
          const middle: Segment[] = [], wings: Segment[] = [];
          // Fill the six conventional slots in each available row first. Long
          // hands fan out into the side wings, clear of the far wall and clock.
          for (let row = 0; row < reserve / perLine; row++) {
            const near = mid + (north ? -1 : 1) * (inset + row * step);
            const far = near + (north ? -depth : depth);
            if (north ? far < top : far > outerFloor) break;
            const clearCenter = north || far <= floor;
            const centerHalf = width * .25;
            const outsideRack = north ? near < rackTop : near > rackBottom;
            const edge = outsideRack ? sideEdge + 2 : sideInset;
            const limit = Math.ceil(width / pitch);
            const slots: Segment[] = [];
            for (let k = -limit; k <= limit; k++) {
              const left = north ? origin - k * pitch - reachWidth : origin + k * pitch;
              if (left < edge || left + reachWidth > width - edge) continue;
              if (!clearCenter && left < width / 2 + centerHalf && left + reachWidth > width / 2 - centerHalf) continue;
              slots.push({ near, left, line:{ depth:row, start:k, count:1, origin } });
            }
            middle.push(...slots.filter(slot => slot.line.start >= 0 && slot.line.start < perLine));
            // Outer rows use the horizontal surplus first, leaving more space
            // for the vertical players alongside the center.
            wings.unshift(...slots.filter(slot => slot.line.start >= perLine), ...slots.filter(slot => slot.line.start < 0).reverse());
          }
          const available = [...middle,...wings].slice(0,reserve);
          if (available.length < reserve) return null;
          for (const slot of available) {
            const previous = bank.lines.at(-1);
            if (previous && previous.depth === slot.line.depth && previous.start + previous.count === slot.line.start) previous.count++;
            else bank.lines.push(slot.line);
            occupied.push({ left:slot.left, right:slot.left+reachWidth, near:slot.near, north });
          }
        }
        for (const side of ['east', 'west'] as const) {
          const bank = banks[directions.indexOf(side)], east = side === 'east';
          const pitch = size * flankPitch, depth = size * 80 / 53;
          const step = size * 1.33, inset = dial / 2 + size * .18;
          Object.assign(bank,{ pitch, cross:width / 2, inset, depthPitch:step, fullDepth:depth });
          const tails: RiverLine[] = [];
          let capacity = 0;
          for (let col = 0; ; col++) {
            const left = east ? width / 2 + inset + col * step : width / 2 - inset - col * step - depth;
            const right = left + depth;
            if (left < sideInset || right > width - sideInset) break;
            let lower = floor, upper = top;
            if (left >= width * .75 || right <= width * .25) lower = outerFloor;
            for (const row of occupied) {
              if (left >= row.right + 1 || right <= row.left - 1) continue;
              if (row.north) upper = Math.max(upper, row.near + 1);
              else lower = Math.min(lower, row.near - 1);
            }
            const reachHeight = size * (1 + flankReachExtra);
            const count = 1 + Math.floor((lower - upper - reachHeight) / pitch);
            if (count < 1) continue;
            const span = (count - 1) * pitch + reachHeight;
            const first = Math.min(perLine, count);
            const start = fit(upper, mid - ((first - 1) * pitch + reachHeight) / 2, lower - span);
            const end = fit(upper + span, mid + ((first - 1) * pitch + reachHeight) / 2, lower);
            const line = { depth:col, start:0, count:first, origin:east ? end : start };
            bank.lines.push(line);
            if (count > first) tails.push({ ...line, start:first, count:count - first });
            capacity += count;
            if (bank.lines.reduce((sum,line) => sum + line.count, 0) >= reserve) break;
          }
          if (capacity < reserve) return null;
          bank.lines.push(...tails);
        }
        return {core:dial, banks, fits:true};
      };
      // Keep native sprite proportions even on very short split-screen viewports.
      for (let size = baseline * 1.5; size > baseline; size -= .25) {
        for (const offset of [0, 3, -3, 6, -6, 9, -9]) {
          const candidate = phonePlan(size, mid + offset);
          if (candidate) { unit = size; center = mid + offset; layout = candidate; break; }
        }
        if (unit > baseline) break;
      }
    }
    return { key, center, unit, layout };
  };
  if (cache.previous?.key !== key) cache.previous = solve();
  const { center, unit, layout } = cache.previous;

  const rackWidth = fit(12, width * (small ? .052 : .029), 28);
  const rackPitch = shallow ? .34 : .43;
  const standingHeight = Math.min(rackWidth * 88 / 32, rackSpace / (1 + 13 * rackPitch));
  const farRowTop = shallow ? 22 : small ? 38 : 41;
  const farRowHeight = top - farRowTop - 3;
  const farMeldUnit = Math.min(width * .051, farRowHeight * 50 / 67, 26);
  const farRackWidth = Math.min(small ? Math.min(19, handUnit * .8) : rackWidth, farRowHeight * 85 / 125);
  arena.style.setProperty('--core-size', `${layout.core}px`);
  arena.style.setProperty('--court-y', `${center}px`);
  arena.style.setProperty('--river-unit', `${unit}px`);
  arena.style.setProperty('--far-row-top', `${farRowTop}px`);
  arena.style.setProperty('--far-meld-unit', `${farMeldUnit}px`);
  arena.style.setProperty('--rack-unit', `${farRackWidth}px`);
  arena.style.setProperty('--side-edge', `${sideEdge}px`);
  arena.style.setProperty('--side-edge-top', `${rackTop}px`);
  arena.style.setProperty('--side-edge-bottom', `${height - rackBottom}px`);
  arena.toggleAttribute('data-shallow', shallow);
  arena.toggleAttribute('data-tight-corners', tightCorners);
  arena.toggleAttribute('data-two-meld-columns', twoMeldColumns);

  for (const edge of arena.querySelectorAll<HTMLElement>('.side-edge')) {
    const open = edge.querySelector<HTMLElement>('.open-tiles');
    const count = edge.querySelector('.rack')?.childElementCount ?? 0;
    edge.style.setProperty('--side-meld-unit', `${sideMeldUnit}px`);
    const openLimit = Math.max(0, rackSpace - (count ? 15 : 0));
    if (open && open.offsetHeight > openLimit) {
      edge.style.setProperty('--side-meld-unit', `${sideMeldUnit * openLimit / open.offsetHeight}px`);
    }
    const available = rackSpace - (open && count ? open.offsetHeight + 4 : 0);
    const tileHeight = Math.max(0, Math.min(standingHeight, available / (1 + Math.max(0, count - 1) * rackPitch)));
    edge.style.setProperty('--side-rack-width', `${tileHeight * 32 / 88}px`);
    edge.style.setProperty('--side-rack-overlap', `${tileHeight * (1 - rackPitch)}px`);
  }

  for (const river of arena.querySelectorAll<HTMLElement>('.river')) {
    const side = river.dataset.side as Direction;
    const { front, backwards, pitch, axis, half, cross, inset, depthPitch, fullDepth, lines } = layout.banks[directions.indexOf(side)];
    const nearEdge = side === 'north' || side === 'west';
    const tiles = [...river.children] as HTMLElement[];
    const sidewaysRoom = new Map<number, number>();
    let index = 0;
    for (const line of lines) {
      for (let offset = 0; offset < line.count && index < tiles.length; offset++) {
        const tile = tiles[index++];
        const sideways = tile.hasAttribute('data-sideways');
        const extra = sideways ? unit * ((front ? 80 / 53 : tile.dataset.face === 'south' ? 80 / 60 : 67 / 50) - 1) : 0;
        const occupied = sidewaysRoom.get(line.depth) ?? 0;
        const step = (line.start + offset) * pitch + occupied;
        const origin = line.origin ?? (backwards ? axis + half : axis - half);
        const along = backwards ? origin - step - unit - extra : origin + step;
        const depth = inset + line.depth * depthPitch;
        const away = nearEdge ? cross - depth - (sideways ? unit : fullDepth) : cross + depth;
        const y = front ? away : along;
        tile.style.left = `${front ? along : away}px`;
        tile.style.top = `${y}px`;
        tile.style.zIndex = `${Math.max(0, Math.round(y * 4))}`;
        if (!front && !sideways) {
          // Snap the two visible sides, so all tiles in a column use the same painted edges.
          const inset = fullDepth * .11;
          tile.style.setProperty('--river-clip-left', `${snapX(away + inset) - away}px`);
          tile.style.setProperty('--river-clip-right', `${away + fullDepth - snapX(away + fullDepth - inset)}px`);
        }
        sidewaysRoom.set(line.depth, occupied + (sideways && !front ? flankReachExtra * unit : extra));
      }
    }
  }
}

export function mountMahjong(host: HTMLElement, options: TableOptions) {
  const doc = host.ownerDocument;
  const browser = doc.defaultView!;
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const sheet = doc.createElement('style');
  sheet.textContent = styles + tableOverlayStyles;
  const board = doc.createElement('section');
  board.className = 'mahjong';
  setTileArt(board);
  const art = doc.createElement('div');
  art.className = 'table-edge';
  art.setAttribute('aria-hidden', 'true');
  const body = doc.createElement('div');
  body.className = 'table-layout';
  const layer = doc.createElement('div');
  layer.className = 'motion-layer';
  const modal = doc.createElement('div');
  modal.className = 'mm-table-rules-overlay';
  modal.hidden = true;
  board.append(art, body, layer, modal);
  root.replaceChildren(sheet, board);
  const sound = createSound(browser, options.sound ?? true, options.audioContext, options.onAudioStatus);
  const reduced = browser.matchMedia('(prefers-reduced-motion: reduce)');
  let state: MahjongSnapshot | undefined;
  let selected: number[] = [];
  let reach = false;
  let warning = '';
  let actions: MahjongAction[] = [];
  let busy = false;
  let request = 0;
  let clock = 0;
  let destroyed = false;
  let input: { id: number; index: number; x: number; y: number; box: DOMRect; ghost?: Element;
    exchange?: { before: number[]; row: {index: number; x: number}[]; endpoint: number } } | null = null;
  let suppressClick = false;
  let rulesTrigger: HTMLElement | null = null;
  let finishedKey = '';
  let recentAction = false;
  let dropOrigin: DOMRect | undefined;

  function visibleKey(snapshot: MahjongSnapshot) {
    const match = snapshot.match;
    if (!match) return JSON.stringify(snapshot);
    const { ply, submitted, ...visible } = match;
    // Another player can confirm the hand while the local player is pressing Continue.
    // Keep that button mounted until the local choice or the displayed hand changes.
    return JSON.stringify({
      ...snapshot,
      match: { ...visible, submitted: match.stage === 'between' ? submitted[snapshot.mySeat] : submitted },
    });
  }

  const resize = new browser.ResizeObserver(() => size());
  resize.observe(host);

  const riverCache: RiverCache = {};

  function size() {
    const width = board.clientWidth, height = board.clientHeight;
    board.toggleAttribute('data-compact', width < 520);
    const wide = width >= height * 1.38;
    const handSpan = width * (wide ? .70 : width < 520 ? .94 : .87);
    const handUnit = fit(12, Math.min((handSpan - 22) / 14, height * .17 * 90 / 130), 57);
    board.style.setProperty('--hand-face', `${handUnit}px`);
    board.toggleAttribute('data-shallow', height < 455);
    board.toggleAttribute('data-low', height < 355);
    board.toggleAttribute('data-wide-low', height < 355 && width > height * 1.65);
    const arena = body.querySelector<HTMLElement>('.court');
    const phoneLandscape = !!options.externalRules && width > height * 1.38 && height < 455 && width < 1024 && !board.hasAttribute('data-results');
    board.toggleAttribute('data-phone-landscape', phoneLandscape);
    if (arena && state) fitCourt(arena, handUnit, state.game, phoneLandscape, riverCache);

  }

  function active() { return !!state?.canAct && state.phase === 'playing' && !busy; }

  function offer(label: string, option: MahjongAction, tone = '', enabled = true) {
    const index = actions.push(option) - 1;
    return button(label, `move-${index}`, enabled && active(), tone);
  }

  const commandArt: Record<string, number> = { chi: 0, pon: 1, open: 2, closed: 2, upgrade: 2,
    tsumo: 3, ron: 4, riichi: 5, pass: 6 };

  function medallion(option: Option, match: MahjongView, command: string, pressed = false) {
    const label = option.kind === 'hu' && !match.pending ? '自摸' : actionNames[option.kind];
    const index = option.kind === 'hu' ? (match.pending ? 4 : 3) : commandArt[option.kind];
    const detail = option.using?.map(tileName).join('、') ?? (option.tile == null ? '' : tileName(option.tile));
    const caption = option.using?.length ? option.using.map(tile => tileFace(tile)).join('')
      : ['open','closed','upgrade'].includes(option.kind) ? `${label}${detail ? ` · ${detail}` : ''}` : '';
    const name = pressed ? '取消立直' : `${label}${detail ? ` ${detail}` : ''}`;
    return `<button type="button" class="medallion" data-cmd="${command}" aria-label="${name}" title="${name}"
      ${option.kind === 'riichi' ? `aria-pressed="${pressed}"` : ''} ${active() ? '' : 'disabled'}>
      <i class="medal-art" style="--medal-x:${index * 100 / 7}%" aria-hidden="true"></i>
      ${caption ? `<span class="medal-caption" aria-hidden="true">${caption}</span>` : ''}
    </button>`;
  }

  function controls(match: MahjongView) {
    if (!match.options.length) return '';
    if (match.stage === 'exchange') {
      return `<div class="commands setup">${offer(`换三张 <small>${selected.length}/3</small>`, { kind: 'exchange', tiles: selected.map(index => match.hand[index]) }, 'primary', selected.length === 3)}</div>`;
    }
    if (match.stage === 'lack') {
      return `<div class="commands setup">${suits.map((suit, index) =>
        offer(`${tileFace(index * 9)} 缺${suit}`, { kind: 'lack', suit: index })).join('')}</div>`;
    }
    const choices = match.options.filter(option => option.kind !== 'discard' && option.kind !== 'continue');
    if (!choices.length) return '';
    return `<div class="commands medal-strip" style="--medal-count:${choices.length}">${choices.map(option => {
      if (option.kind === 'riichi') return medallion(option, match, 'reach', reach);
      const command = actions.push({kind:option.kind,tile:option.tile}) - 1;
      return medallion(option, match, `move-${command}`);
    }).join('')}</div>`;
  }

  function status(match: MahjongView, snapshot: MahjongSnapshot) {
    if (snapshot.waitingFor) return escape(snapshot.waitingFor);
    const mine = snapshot.mySeat;
    if (match.stage === 'exchange' || match.stage === 'lack') {
      if (!match.options.length) return '已确认，等待其他玩家';
      return match.stage === 'exchange' ? '选三张同花色的牌交换' : '请选择要缺的花色';
    }
    if (match.pending) {
      const call = match.pending.kind === 'upgrade' ? '加杠' : match.pending.reach ? '宣告立直' : '打出';
      return `${seatName(snapshot, match.pending.source)}${call} ${tileFace(match.pending.tile)}${match.options.length ? ' · 请应牌' : ''}`;
    }
    if (match.turn !== mine) return match.turn >= 0 ? `等待${seatName(snapshot, match.turn)}出牌` : '等待下一手';
    if (reach) return '点选舍牌，再点一次宣告立直';
    if (match.family === 'sichuan' && match.choice != null) {
      const count = match.hand.filter(tile => tileSuit(tile) === match.choice).length;
      return count ? `先打缺门 · 还有 ${count} 张${suits[match.choice]}牌` : '缺门已清 · 可打其他花色';
    }
    if (match.family === 'riichi' && match.reach[mine]) return '已立直 · 请选择摸到的牌';
    return '轮到你出牌';
  }

  function hand(match: MahjongView, snapshot: MahjongSnapshot) {
    const visible = match.hand.map((tile, index) => ({ tile, index }));
    const drawn = match.drawn == null ? -1 : match.hand.lastIndexOf(match.drawn);
    if (drawn >= 0) visible.push(visible.splice(drawn, 1)[0]);
    return `<div class="hand-row" role="group" aria-label="你的手牌">
      ${visible.map(({ tile, index }) => `<button type="button" class="tile hand-tile" data-face="hand" aria-label="${tileName(tile)}" data-tile="${tile}"
        data-index="${index}" aria-pressed="${selected.includes(index)}" ${index === drawn ? 'data-drawn' : ''}
        ${active() && availableTile(match, index, selected, reach) ? '' : 'disabled'}>${glyph(tile)}</button>`).join('')}</div>`;
  }

  function result(match: MahjongView, snapshot: MahjongSnapshot) {
    const final = snapshot.phase === 'finished';
    const points = final ? snapshot.result?.points : match.family === 'riichi' ? match.handResult?.delta : [];
    const close = snapshot.mySeat >= 0 || final ? button('离开牌桌', 'leave', !busy && snapshot.canLeave) : '';
    const next = final ? (snapshot.mySeat >= 0 || snapshot.canReplay
      ? button(snapshot.replayReady ? '已准备 · 等待队友' : '再来一局', 'replay', !busy && snapshot.canReplay && !snapshot.replayReady, 'primary') : '')
      : snapshot.mySeat >= 0 ? offer(match.submitted[snapshot.mySeat] ? '已确认 · 等待队友' : '继续东风场',
        { kind: 'continue' }, 'primary', match.options.some(option => option.kind === 'continue')) : '';
    return `<div class="result-layer">
      <section class="result" aria-label="${final ? '整局结算' : '本手结算'}">
        <div class="result-content" tabindex="0">
          <h3>${titleForResult(snapshot, match, final)}</h3>
          <ul class="pointcards">${seats.map(seat => {
            const value = points?.[seat] ?? 0;
            return `<li><span>${seatName(snapshot, seat)}</span><strong ${value < 0 ? 'data-loss' : ''}>${signed(value)}</strong>
              ${match.family === 'riichi' ? `<small>${match.points[seat].toLocaleString('zh-CN')} 点</small>` : ''}</li>`;
          }).join('')}</ul>
          ${resultDetails(snapshot, match)}
          ${final && snapshot.settlementNote ? `<div class="warning">${escape(snapshot.settlementNote)}</div>` : ''}
          ${warning || snapshot.message || snapshot.waitingFor ? `<div class="warning" role="alert">${escape(warning || snapshot.message || snapshot.waitingFor || '')}</div>` : ''}
        </div>
        <div class="result-footer">${close}${next}</div>
      </section></div>`;
  }

  function render() {
    if (!state || destroyed) return;
    actions = [];
    const snapshot = state;
    const match = snapshot.match;
    const mine = snapshot.mySeat >= 0 ? snapshot.mySeat : 0;
    const previous = root.activeElement as HTMLElement | null;
    const focused = previous?.dataset.index != null ? `[data-index="${previous.dataset.index}"]` : previous?.dataset.cmd ? `[data-cmd="${previous.dataset.cmd}"]` : '';
    const scored = match && (snapshot.phase === 'finished' || match.stage === 'between');
    board.dataset.game = snapshot.game;
    board.setAttribute('aria-label', `${gameNames[snapshot.game]}牌桌`);
    board.toggleAttribute('data-results', !!scored);
    const indicators = !options.externalRules && match?.family === 'riichi'
      ? `<div class="dora" aria-label="宝牌指示牌"><span>宝牌</span><div>${match.indicators.map(tile => tileFace(tile)).join('')}${tileFace(null).repeat(Math.max(0, 5 - match.indicators.length))}</div></div>` : '';
    const direction = match?.family === 'sichuan' && match.direction ? rounds[match.direction - 1] : '';
    body.innerHTML = `<header class="table-header">
      <div class="table-title"><span class="game-seal" aria-hidden="true">${snapshot.game === 'sichuan' ? '川' : '東'}</span>
        <div><h2>${gameNames[snapshot.game]}</h2><span>${snapshot.game === 'sichuan' ? '血战到底' : '立直 · 东风场'}</span></div></div>
      ${indicators}
      ${options.externalRules ? '' : '<div class="table-tools"><button type="button" class="command" data-cmd="rules" aria-haspopup="dialog" aria-controls="mahjong-rules" aria-expanded="false">规则</button><slot name="table-menu"></slot></div>'}
    </header>
    ${match ? `<div class="court">
      <div class="inlay" aria-hidden="true"></div>
      ${seats.filter(seat => seat !== mine).map(seat => {
        const side = sideOf(seat, snapshot.mySeat);
        const rack = `<div class="wall ${side}" data-wall="${seat}" aria-hidden="true"><div class="rack">${'<i></i>'.repeat(match.counts[seat])}</div></div>`;
        const shown = meldRow(match.melds[seat], seat, side);
        const open = shown ? `<div class="open-tiles ${side}">${shown}</div>` : '';
        const edge = side === 'north' ? `<div class="far-edge">${open}${rack}</div>`
          : `<div class="side-edge ${side}" ${shown ? 'data-open' : ''}>${side === 'east' ? open + rack : rack + open}</div>`;
        return player(snapshot, seat) + edge;
      }).join('')}
      <div class="compass">
        ${seats.map(seat => `<span class="pointer ${sideOf(seat, snapshot.mySeat)}" ${compassSeat(match) === seat ? 'data-lit' : ''}>${winds[(seat + 4 - match.dealer) % 4]}</span>`).join('')}
        <div class="compass-text"><span>${phaseName(match)}</span><strong>${match.tilesLeft}</strong><small>余牌</small></div>
      </div>
      ${seats.map(seat => {
        const side = sideOf(seat, snapshot.mySeat);
        return `<div class="river" data-side="${side}" data-river="${seat}" aria-label="${seatName(snapshot, seat)}的牌河">
          ${match.rivers[seat].map((tile, index) => {
            const reachTile = match.family === 'riichi' && match.reachMarks[seat] === index;
            const last = index === match.rivers[seat].length - 1 && (match.pending?.source === seat && match.pending.kind === 'discard' || match.last?.seat === seat && ['discard', 'riichi'].includes(match.last.kind));
            return tileFace(tile, `${last ? 'data-last' : ''} ${reachTile ? 'data-sideways' : ''}`, reachTile ? sideways(side) : side);
          }).join('')}</div>`;
      }).join('')}
      ${scored ? '' : `<div class="action-layer">${controls(match)}</div>`}
      ${recentAction && match.last && ['hu','pon','chi','open','closed','upgrade','riichi'].includes(match.last.kind) ? `<div class="call-stamp" data-side="${sideOf(match.last.seat, mine)}">
        ${match.last.kind === 'hu' ? match.family === 'riichi' && match.handResult?.kind === 'win' ? match.handResult.seat === match.handResult.source ? '自摸' : '荣和'
          : match.family === 'sichuan' && match.wins.at(-1)?.seat === match.wins.at(-1)?.source ? '自摸' : '和牌' : actionNames[match.last.kind]}</div>` : ''}
    </div>
    <section class="tray" aria-label="手牌与操作">
      <div class="turn-line"><div class="turn-info" aria-live="polite" ${active() ? 'data-mine' : ''}>${scored ? '本手结束' : status(match, snapshot)}</div>
        <time class="clock" role="timer" ${!scored && snapshot.turnDeadline != null ? '' : 'hidden'} aria-label="剩余时间"></time></div>
      ${!scored && (warning || snapshot.message) ? `<div class="notice" role="alert">${escape(warning || snapshot.message || '')}</div>` : ''}
      <div class="tray-tiles">${scored || snapshot.mySeat < 0 ? '' : `${hand(match, snapshot)}${meldRow(match.melds[mine], mine, 'south')}`}</div>
      <div class="tray-foot" ${snapshot.mySeat >= 0 ? 'data-self' : ''}>${player(snapshot, mine)}
        <div class="round-meta">${match.family === 'riichi' ? `${match.honba} 本场 · 供托 ${match.sticks} 枚${match.furiten ? ' · 振听' : ''}`
          : direction || (match.wins.length ? `已和 ${match.wins.length} 家` : `第 ${snapshot.round} 手`)}</div></div>
    </section>` : `<div class="court seating-court">
      ${seats.map(seat => player(snapshot, seat)).join('')}
      <div class="ready-layer"><slot name="table-ready"></slot></div>
      ${snapshot.message ? `<div class="seating-notice" role="alert">${escape(snapshot.message)}</div>` : ''}
    </div>`}
    ${scored ? result(match, snapshot) : ''}`;
    size();
    updateClock();
    if (focused && modal.hidden) body.querySelector<HTMLElement>(focused)?.focus({ preventScroll: true });
    const key = scored ? `${snapshot.id}-${snapshot.round}-${match.window}-${snapshot.phase}` : '';
    if (key && key !== finishedKey && modal.hidden) body.querySelector<HTMLElement>('.result-content')?.focus({ preventScroll: true });
    finishedKey = key;
  }

  function updateClock() {
    browser.clearTimeout(clock);
    const remaining = state?.turnDeadline == null ? 0 : Math.max(0, state.turnDeadline - Date.now());
    const label = body.querySelector('.clock');
    if (!label) return;
    label.textContent = `${Math.ceil(remaining / 1000)} 秒`;
    label.toggleAttribute('data-low', remaining <= 5000);
    if (remaining) clock = browser.setTimeout(updateClock, (remaining - 1) % 1000 + 1);
  }

  function animate(kind: string, node: HTMLElement | null, origin?: DOMRect, duration = 260, delay = 0) {
    if (!node || reduced.matches) return;
    const shift = origin ? distance(origin, node.getBoundingClientRect()) : { x: 0, y: 9 };
    node.dataset.tableMotion = kind;
    const flight = node.animate([
      { translate: `${shift.x}px ${shift.y}px`, opacity: .78 },
      { translate: '0 0', opacity: 1 },
    ], { duration, delay, easing: 'cubic-bezier(.2,.72,.22,1)', fill: 'backwards' });
    const cleanup = () => { delete node.dataset.tableMotion; };
    void flight.finished.then(cleanup, cleanup);
  }

  function update(next: MahjongSnapshot) {
    const old = state;
    if (old && visibleKey(old) === visibleKey(next)) {
      state = next;
      return;
    }
    const match = next.match, before = old?.match;
    const same = old?.id === next.id && old.round === next.round && old.game === next.game && old.mySeat === next.mySeat;
    const changed = same && !!match && !!before && match.ply === before.ply + 1;
    const reset = !same || before?.window !== match?.window || before?.hand.join() !== match?.hand.join();
    const oldRivers = same ? before?.rivers : undefined;
    const source = match?.last?.seat;
    const sourceTile = match?.last?.tile;
    const origins = match?.rivers.map((_river, seat) => {
      const own = seat === next.mySeat && source === seat && sourceTile != null;
      if (own && dropOrigin) return dropOrigin;
      const selectedTile = own ? body.querySelector(`[data-tile="${sourceTile}"][aria-pressed=true]`)
        ?? body.querySelector(`[data-tile="${sourceTile}"][data-drawn]`) ?? body.querySelector(`[data-tile="${sourceTile}"]`) : null;
      return (selectedTile ?? body.querySelector(`[data-wall="${seat}"] .rack`) ?? body.querySelector(`[data-seat="${seat}"]`))?.getBoundingClientRect();
    });
    const claimed = before?.pending && body.querySelector(`[data-river="${before.pending.source}"] .tile:last-child`)?.getBoundingClientRect();
    if (reset || changed || next.message) dropOrigin = undefined;
    if (reset) {
      release();
      selected = [];
      reach = false;
      warning = '';
    }
    if (reset || changed || old?.phase !== next.phase) {
      request++;
      busy = false;
    }
    state = next;
    recentAction = changed && match.last !== before.last &&
      (match.last?.kind !== before.last?.kind || match.last?.seat !== before.last?.seat || match.last?.tile !== before.last?.tile);
    render();
    recentAction = false;
    if (!match) return;
    if (same && before && compassSeat(match) !== compassSeat(before) && !reduced.matches) {
      body.querySelector('.pointer[data-lit]')?.animate([{ opacity: .55 }, { opacity: 1 }], { duration: 200, easing: 'ease' });
    }
    if (old && (!before || !same || before.stage === 'between' && match.stage === 'discard')) {
      body.querySelectorAll<HTMLElement>('.hand-tile').forEach((tile, index) => animate('deal-tile', tile, body.querySelector('.compass')?.getBoundingClientRect(), 230, index * 13));
      void sound.play('shuffle');
    } else if (before?.stage === 'exchange' && match.stage === 'lack') {
      body.querySelectorAll<HTMLElement>('.hand-tile').forEach((tile, index) => animate('exchange', tile, undefined, 220, index * 11));
      void sound.play('shuffle');
    } else if (changed && before) {
      const kind = match.last?.kind ?? '';
      let cue: Cue | undefined;
      match.rivers.forEach((river, seat) => {
        if (river.length > (oldRivers?.[seat]?.length ?? 0)) {
          animate('discard', body.querySelector(`[data-river="${seat}"] .tile:last-child`), origins?.[seat]);
          cue = 'mjTile';
        }
      });
      if (match.melds.some((melds, index) => melds.length > before.melds[index].length)) {
        const seat = match.melds.findIndex((melds, index) => melds.length > before.melds[index].length);
        animate('claim', body.querySelector(`[data-meld="${seat}"] .meld:last-child`), claimed || undefined);
        cue = 'mjMeld';
      }
      if (match.drawn != null && match.tilesLeft < before.tilesLeft) {
        animate('draw-tile', body.querySelector('.hand-tile[data-drawn]'), body.querySelector('.compass')?.getBoundingClientRect(), 235, 80);
        if (!cue) cue = 'mjDraw';
      }
      const newEvent = !before.last || match.last?.seat !== before.last.seat || kind !== before.last.kind || match.last?.tile !== before.last.tile;
      if (newEvent && kind === 'riichi') cue = 'mjReach';
      if (newEvent && ['open', 'closed', 'upgrade'].includes(kind)) cue = 'mjKan';
      if (newEvent && kind === 'hu') {
        const win = match.family === 'sichuan' ? match.wins.at(-1) : match.handResult?.kind === 'win' ? match.handResult : null;
        cue = win && win.seat === win.source ? 'mjSelf' : 'mjHu';
      }
      if (cue) void sound.play(cue);
    }
  }

  async function send(action: MahjongAction | RoundAction, control?: HTMLElement) {
    if (busy) return;
    const ticket = ++request;
    busy = true;
    warning = '';
    // Keep the source tile and selection in place for the next view's discard animation.
    // Keep the opener focusable while the hall asks for confirmation.
    if (typeof action !== 'string' || state?.phase === 'finished')
      body.querySelectorAll<HTMLButtonElement>('button:not([data-cmd=rules])').forEach(item => { item.disabled = true; });
    try {
      if (typeof action === 'string' && control) await options.onRoundAction(action, control);
      else await options.onAction(action);
    } catch (error) {
      if (ticket === request) warning = error instanceof Error ? error.message : '操作未完成';
    } finally {
      if (!destroyed && ticket === request) {
        busy = false;
        if (state?.canAct) dropOrigin = undefined;
        render();
      }
    }
  }

  function pick(index: number) {
    const match = state?.match;
    if (!match || !active() || !availableTile(match, index, selected, reach)) return;
    if (match.stage === 'exchange') {
      if (selected.includes(index)) selected = selected.filter(item => item !== index);
      else if (selected.length < 3) selected = [...selected, index];
    } else if (selected[0] === index) {
      dropOrigin = body.querySelector(`[data-index="${index}"]`)?.getBoundingClientRect();
      void send({ kind: reach ? 'riichi' : 'discard', tile: match.hand[index] });
      return;
    } else selected = [index];
    warning = '';
    render();
  }

  function showRules(open: boolean, control?: HTMLElement) {
    if (!state) return;
    const trigger = control ?? (rulesTrigger?.isConnected ? rulesTrigger : body.querySelector<HTMLElement>('[data-cmd=rules]'));
    trigger?.setAttribute('aria-expanded', String(open));
    modal.hidden = !open;
    host.toggleAttribute('data-rules-open', open);
    body.inert = open;
    if (!open) {
      trigger?.focus({ preventScroll: true });
      rulesTrigger = null;
      return;
    }
    rulesTrigger = trigger;
    release();
    modal.innerHTML = tableRulesMarkup('mahjong-rules', gameNames[state.game], state.game, `${rules[state.game].map(([title, text]) => `<h4>${title}</h4><p>${text}</p>`).join('')}
      ${state.game === 'sichuan' ? `<p>本桌换三张已${state.exchange ? '开启' : '关闭'}。</p>` : ''}
      <h4>操作</h4><p>点选提起手牌，再点一次出牌，也可以拖进桌内松手。出牌限时 30 秒，超时优先打出刚摸的合法牌。应牌窗口为 15 秒。${state.game === 'sichuan' ? '换牌和定缺各限时 15 秒。' : ''}</p>`, 'data-cmd="close-rules"');
    modal.querySelector<HTMLButtonElement>('button')?.focus();
  }

  function release() {
    if (!input) return;
    const previous = input;
    input = null;
    previous.ghost?.remove();
    if (board.hasPointerCapture(previous.id)) board.releasePointerCapture(previous.id);
    board.removeAttribute('data-drop');
    body.querySelector('[data-moving]')?.removeAttribute('data-moving');
  }

  function dropAt(event: PointerEvent) {
    const court = body.querySelector('.court')?.getBoundingClientRect();
    return court && event.clientX >= court.left && event.clientX <= court.right && event.clientY >= court.top && event.clientY <= court.bottom;
  }

  board.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>('.hand-tile:not([disabled])');
    const stage = state?.match?.stage;
    if (!target || !active() || (stage !== 'discard' && stage !== 'exchange')) return;
    input = { id: event.pointerId, index: Number(target.dataset.index), x: event.clientX, y: event.clientY, box: target.getBoundingClientRect() };
    if (stage === 'exchange') {
      input.exchange = {
        before:[...selected], endpoint:input.index,
        row:[...body.querySelectorAll<HTMLElement>('.hand-tile')].map(tile => {
          const rect = tile.getBoundingClientRect();
          return {index:Number(tile.dataset.index), x:rect.x + rect.width / 2};
        }),
      };
    }
  });
  board.addEventListener('pointermove', event => {
    if (!input || input.id !== event.pointerId) return;
    if (input.exchange) {
      const match = state?.match;
      if (!match || Math.abs(event.clientX - input.x) < 8 && !suppressClick) return;
      if (!board.hasPointerCapture(event.pointerId)) board.setPointerCapture(event.pointerId);
      suppressClick = true;
      const { row, before, endpoint } = input.exchange;
      const nearest = row.reduce((a,b) => Math.abs(a.x - event.clientX) <= Math.abs(b.x - event.clientX) ? a : b);
      if (nearest.index === endpoint) return;
      input.exchange.endpoint = nearest.index;
      const start = row.findIndex(item => item.index === input!.index);
      const end = row.indexOf(nearest);
      const range = row.slice(Math.min(start,end),Math.max(start,end)+1).map(item => item.index);
      if (end < start) range.reverse();
      const sameSuit = range.filter(index => tileSuit(match.hand[index]) === tileSuit(match.hand[input!.index]));
      selected = before.includes(input.index) ? before.filter(index => !sameSuit.includes(index))
        : [...new Set([...before,...sameSuit])].slice(0,3);
      warning = '';
      render();
      return;
    }
    if (!input.ghost && input.y - event.clientY > 10 && input.y - event.clientY > Math.abs(event.clientX - input.x) / 1.5) {
      const original = body.querySelector<HTMLButtonElement>(`[data-index="${input.index}"]`);
      if (!original) return;
      board.setPointerCapture(event.pointerId);
      layer.innerHTML = tileFace(Number(original.dataset.tile));
      input.ghost = layer.firstElementChild!;
      original.setAttribute('data-moving', '');
      suppressClick = true;
    }
    if (input.ghost instanceof HTMLElement) {
      const box = layer.getBoundingClientRect();
      input.ghost.style.cssText = `width:${input.box.width}px;height:${input.box.height}px;left:${event.clientX - box.left - (input.x - input.box.left)}px;top:${event.clientY - box.top - (input.y - input.box.top)}px`;
      board.toggleAttribute('data-drop', !!dropAt(event));
    }
  });
  board.addEventListener('pointerup', event => {
    if (!input || input.id !== event.pointerId) return;
    const { index, ghost } = input;
    const landed = ghost?.getBoundingClientRect();
    const match = state?.match;
    release();
    if (ghost && match && dropAt(event) && active() && availableTile(match, index, selected, reach)) {
      dropOrigin = landed;
      sound.unlock();
      void send({ kind: reach ? 'riichi' : 'discard', tile: match.hand[index] });
    }
  });
  board.addEventListener('pointercancel', event => { if (input?.id === event.pointerId) release(); });
  board.addEventListener('lostpointercapture', event => {
    if (event.target === board && input?.id === event.pointerId) release();
  });
  board.addEventListener('click', event => {
    if (suppressClick) { suppressClick = false; return; }
    const target = event.target as HTMLElement;
    const item = target.closest<HTMLButtonElement>('button');
    const cmd = item?.dataset.cmd;
    if (!modal.hidden) {
      if (target === modal || cmd === 'close-rules') showRules(false);
      return;
    }
    sound.unlock();
    if (cmd === 'rules') showRules(true);
    else if ((cmd === 'leave' || cmd === 'replay') && item) void send(cmd, item);
    else if (cmd === 'reach' && active() && state?.match) {
      reach = !reach;
      if (selected.length && !availableTile(state.match, selected[0], selected, reach)) selected = [];
      render();
    }
    else if (cmd?.startsWith('move-') && active()) void send(actions[Number(cmd.slice(5))]);
    else if (item?.dataset.index != null) pick(Number(item.dataset.index));
    else if (!item && selected.length && target.closest('.court') && target.closest('.tile,.player') == null) {
      selected = []; warning = ''; render();
    }
  });
  board.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !modal.hidden) {
      event.preventDefault();
      event.stopPropagation();
      showRules(false);
    } else if (event.key === 'Tab' && !modal.hidden) {
      event.preventDefault();
      const close = modal.querySelector<HTMLElement>('button');
      (root.activeElement === close ? modal.querySelector<HTMLElement>('.mm-table-rules-copy') : close)?.focus();
    }
  });
  return {
    update, setSound: sound.setEnabled, unlockSound: sound.unlock, previewSound: () => sound.play('mjTile'),
    openRules: (control: HTMLElement) => showRules(true, control),
    destroy() {
      rulesTrigger?.setAttribute('aria-expanded', 'false');
      host.removeAttribute('data-rules-open');
      destroyed = true;
      release();
      browser.clearTimeout(clock);
      sound.destroy();
      resize.disconnect();
      sheet.remove();
      board.remove();
    },
  };
}
