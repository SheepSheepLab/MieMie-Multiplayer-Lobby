import hand from '../assets/table/mahjong-hand.png';
import north from '../assets/table/mahjong-north.png';
import south from '../assets/table/mahjong-south.png';
import east from '../assets/table/mahjong-east.png';
import west from '../assets/table/mahjong-west.png';
import northBack from '../assets/table/wall-north.png';
import eastBack from '../assets/table/wall-east.png';
import westBack from '../assets/table/wall-west.png';
import riichi from '../assets/riichi/actions.png';
import compass from '../assets/riichi/compass.png';

export const directions = ['south', 'east', 'north', 'west'] as const;
export type Direction = typeof directions[number];
export type TileFacing = 'hand' | Direction;
export const sideways = (side: Direction) => directions[(directions.indexOf(side) + 3) % 4];

const art = {
  hand, north, south, east, west,
  'back-north': northBack, 'back-east': eastBack, 'back-west': westBack,
  commands: riichi, compass,
};

export function setTileArt(element: HTMLElement) {
  for (const [name, url] of Object.entries(art)) element.style.setProperty(`--art-${name}`, `url("${url}")`);
}
