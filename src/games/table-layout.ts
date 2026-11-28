export const tableSides = ['south','east','north','west'] as const;
export type TableSide = typeof tableSides[number];

export function tableSide(seat:number, viewer:number, seats:number):TableSide {
  const offset=(seat-Math.max(0,viewer)+seats)%seats;
  if(seats===2) return offset===0?'south':'north';
  if(seats===3&&offset===2) return 'west';
  return tableSides[offset];
}
