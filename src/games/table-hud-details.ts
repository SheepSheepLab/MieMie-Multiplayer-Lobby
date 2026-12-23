import type { CardMatch } from './card-table';
import type { HoldemMatch, BlackjackMatch } from './chip-table';
import type { MahjongView } from './mahjong-desk/types';
import { escape, phaseName, tileFace } from './mahjong-desk/markup';
import handArt from './assets/table/mahjong-hand.png';
import backArt from './assets/table/wall-north.png';

type ChessView = { board: (string | null)[]; turn: 'r' | 'b' };
type TableHudSnapshot = {
  game: string;
  phase: 'seating' | 'playing' | 'finished';
  match: ChessView | CardMatch | HoldemMatch | BlackjackMatch | MahjongView | null;
};

const stat = (label: string, value: string, portraitOnly = false) =>
  `<span class="mm-hud-stat${portraitOnly ? ' mm-hud-portrait-only' : ''}">${escape(label)} <strong>${escape(value)}</strong></span>`;

export function tableHudDetails(table: TableHudSnapshot, showChessClock: boolean, showChessTurn = true) {
  const details = { center: '', right: '' };
  const { game, match } = table;
  if (table.phase !== 'playing' || !match) return details;

  if ((game === 'xiangqi' || game === 'jieqi') && 'board' in match && !('family' in match)) {
    const clock = showChessClock ? '<span class="mm-hud-stat mm-hud-step-clock" data-board-clock role="timer"></span>' : '';
    const turn = showChessTurn ? stat('轮到', match.turn === 'r' ? '红方行棋' : '黑方行棋', true) : '';
    details.center = clock + turn;
  } else if ('family' in match) {
    if (match.family === 'holdem') details.center = stat('底池', String(match.pot), true);
    if (match.family === 'sichuan') {
      const text = match.stage === 'exchange' || match.stage === 'lack' ? phaseName(match) : `已和 ${match.wins.length} 家`;
      details.right = stat('血战到底', text);
    }
    if (match.family === 'riichi') {
      const publicTiles = match.indicators.map(tile => tileFace(tile)).join('');
      const hiddenTiles = tileFace(null).repeat(Math.max(0, 5 - match.indicators.length));
      details.center = `<div class="mm-hud-stat mm-hud-dora" role="group" aria-label="宝牌指示牌"><span>宝牌</span><span class="mm-hud-dora-tiles">${publicTiles}${hiddenTiles}</span></div>`;
      details.right = stat(phaseName(match), `${match.honba} 本场`);
    }
  }
  return details;
}

// The HUD uses the same painted faces and backing as the original mahjong header.
export const tableHudDoraStyles = `
.mm-hud-dora{gap:4px;white-space:nowrap}
.mm-hud-dora-tiles{display:inline-flex;align-items:center;gap:2px}
.mm-hud-dora-tiles .tile{position:relative;display:block;flex:none;width:var(--mm-hud-dora-tile-width,13px);aspect-ratio:90/130}
.mm-hud-dora-tiles .glyph{position:absolute;inset:0;pointer-events:none;background:url("${handArt}") var(--x) var(--y) / 800% 500% no-repeat}
.mm-hud-dora-tiles .tile.back{aspect-ratio:85/125;background:url("${backArt}") center / contain no-repeat;opacity:.8}
`;
