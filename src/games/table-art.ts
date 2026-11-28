import cardAtlas from './assets/classic-card-faces.png';

function atlasPosition(index: number, rows: number) {
  const x = index % 8 * 100 / 7;
  const y = Math.floor(index / 8) * 100 / (rows - 1);
  return `${x}% ${y}%`;
}

export const classicCardStyles = `
.table[data-game="sevens"], .mm-game-dialog[data-game="sevens"] {
  --mm-sevens-card-ratio: calc(102 / 152);
}
.mm-classic-card-art {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: url("${cardAtlas}") var(--card-position) / 800% 700% no-repeat;
  pointer-events: none;
}
`;

export function classicCardArt(card: number) {
  return `<span class="mm-classic-card-art" aria-hidden="true" style="--card-position:${atlasPosition(card, 7)}"></span>`;
}

export function classicCardBack(red = false) {
  return classicCardArt(red ? 55 : 54);
}
