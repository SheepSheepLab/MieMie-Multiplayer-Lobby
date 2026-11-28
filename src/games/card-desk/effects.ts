import bombBurst from './assets/bomb-burst.png';
import rocketLaunch from './assets/rocket-launch.png';
import rocketBurst from './assets/rocket-burst.png';
import planePass from './assets/plane-pass.png';
import planeFormation from './assets/plane-formation.png';
import landlordFlare from './assets/landlord-flare.png';
import {patternLabels} from '../climbing-patterns.mjs';

export const cardEffectDuration = 1080;
export const rocketImpactDelay = 494;

const sprites = {
  'bomb-burst': {image:bombBurst, frames:22, width:232, height:190, time:850},
  'rocket-launch': {image:rocketLaunch, frames:14, width:88, height:144, time:520},
  'rocket-burst': {image:rocketBurst, frames:18, width:227, height:232, time:565, delay:rocketImpactDelay},
  'plane-pass': {image:planePass, frames:20, width:400, height:187, time:900},
  'plane-formation': {image:planeFormation, frames:20, width:400, height:207, time:960},
  'landlord-flare': {image:landlordFlare, frames:18, width:246, height:168, time:670},
};

type Sprite = keyof typeof sprites;
const effects = {
  bomb: ['bomb-burst'],
  rocket: ['rocket-launch', 'rocket-burst'],
  plane: ['plane-pass'],
  formation: ['plane-formation'],
  landlord: ['landlord-flare'],
} satisfies Record<string, Sprite[]>;

export type CardEffect = keyof typeof effects;

export function cardPatternEffect(pattern = '') {
  if (pattern === 'bomb' || pattern === 'rocket' || pattern === 'plane') return pattern;
  return pattern.startsWith('plane-') ? 'formation' : null;
}

export function cardEffectMarkup(kind: CardEffect, pattern: string, position: string) {
  const title = kind === 'rocket' ? '王炸' : kind === 'landlord' ? '地主确定' : patternLabels[pattern as keyof typeof patternLabels] ?? '飞机';
  const layers = effects[kind].map(name => {
    const {image, frames, width, height, time, ...timing} = sprites[name];
    const delay = 'delay' in timing ? timing.delay : 0;
    return `<span class="effect-sprite" data-sprite="${name}" style="--sprite-art:url('${image}');--sprite-size:${100 * frames}%;--sprite-steps:${frames - 1};--sprite-ratio:${width / height};--sprite-time:${time}ms;--sprite-delay:${delay}ms"></span>`;
  }).join('');
  return `<div class="effect from-${position}" data-effect="${kind}">${layers}<strong>${title}</strong></div>`;
}
