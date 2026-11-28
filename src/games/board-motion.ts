import {spot,type TableMotion} from './table-motion';

export function prepareChessMove(motion:TableMotion,body:HTMLElement,move:{from:number;to:number;revealed?:boolean}) {
  const piece=(cell:number)=>'[data-cell="'+cell+'"] .mm-xq-piece';
  const moving=body.querySelector<HTMLElement>(piece(move.from));
  const origin=spot(moving), destination=spot(body.querySelector('[data-cell="'+move.to+'"]'));
  const captured=body.querySelector<HTMLElement>(piece(move.to));
  motion.fly('capture',captured,spot(captured),destination,{duration:160,endScale:.7,collect:true});
  if(move.revealed)motion.fly('move-covered',moving,origin,destination,{duration:200});
  return ()=>motion.arrive(move.revealed?'reveal':'move',piece(move.to),move.revealed?destination:origin,
    move.revealed?{duration:170,delay:175,flip:true}:{duration:245});
}
