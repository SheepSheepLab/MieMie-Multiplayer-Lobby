import { rankOf, rankLabels, suitOf } from '../cards.mjs';
import { classicCardArt } from '../table-art';

const suitNames = ['黑桃', '红桃', '梅花', '方块'];

export function cardFace(card: number, interactive = false, selected = false, enabled = false) {
  const suit = suitOf(card);
  const rank = rankLabels[rankOf(card)];
  const label = suit < 0 ? rank : `${suitNames[suit]}${rank}`;
  const face = classicCardArt(card);
  return interactive
    ? `<button type="button" class="card" data-card="${card}" aria-label="${label}" aria-pressed="${selected}" ${enabled ? '' : 'disabled'}>${face}</button>`
    : `<span class="card" data-face="${card}" role="img" aria-label="${label}">${face}</span>`;
}
