// Positions come from the viewer's rendered table, including reversed boards and narrow layouts.
export type TableSpot = {x:number; y:number; width:number};
export function spot(element:Element|null|undefined):TableSpot|undefined {
  if(!element)return;
  const r=element.getBoundingClientRect();
  if(r.width && r.height)return {x:r.left+r.width/2,y:r.top+r.height/2,width:r.width};
}
type Flight = {target?:string; mask?:HTMLElement; animation:Animation; token:HTMLElement};
type Reveal = {selector:string; kind:string; element:HTMLElement; effect:KeyframeEffect; animation:Animation};
type Travel = {target?:string; delay?:number; duration?:number; fromScale?:number; endScale?:number;
  tilt?:number; angle?:number; collect?:boolean; flip?:boolean; solid?:boolean};

export function tableMotion(surface:HTMLElement, content:HTMLElement) {
  const doc=surface.ownerDocument, win=doc.defaultView!;
  const reduced=win.matchMedia('(prefers-reduced-motion: reduce)');
  const layer=doc.createElement('div');
  layer.setAttribute('aria-hidden','true');
  layer.inert=true;
  layer.style.cssText='position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:4;border-radius:inherit';
  const active=new Set<Flight>();
  const reveals=new Set<Reveal>();
  const enabled=()=>!doc.hidden&&!win.matchMedia(reduced.media).matches&&typeof layer.animate==='function';
  function finish(flight:Flight) {
    if(!active.delete(flight))return;
    if(flight.mask)flight.mask.style.removeProperty('opacity');
    flight.token.remove();
    flight.animation.cancel();
  }
  function endReveal(reveal:Reveal) {
    if(!reveals.delete(reveal))return;
    delete reveal.element.dataset.tableMotion;
    reveal.animation.cancel();
  }
  function clear(){
    for(const flight of active)finish(flight);
    for(const reveal of reveals)endReveal(reveal);
  }
  function reveal(kind:string,selector:string,delay=0) {
    const element=content.querySelector<HTMLElement>(selector);
    if(!enabled()||!element)return;
    for(const pending of reveals)if(pending.selector===selector)endReveal(pending);
    const animation=element.animate([
      {clipPath:'inset(100% 0 0)',translate:'0 8px'},
      {clipPath:'inset(0 -3px -3px)',translate:'0 0'},
    ],{duration:170,delay,easing:'ease-out',fill:'both'});
    const entry={selector,kind,element,animation,effect:animation.effect as KeyframeEffect};
    element.dataset.tableMotion=kind;
    reveals.add(entry);
    void animation.finished.then(()=>endReveal(entry),()=>endReveal(entry));
  }
  function refresh() {
    for(const reveal of reveals){
      if(reveal.element.isConnected)continue;
      const next=content.querySelector<HTMLElement>(reveal.selector);
      if(!next){endReveal(reveal);continue;}
      reveal.element=next;
      reveal.effect.target=next;
      next.dataset.tableMotion=reveal.kind;
    }
    for(const flight of active) {
      if(!flight.target || flight.mask?.isConnected)continue;
      const next=content.querySelector<HTMLElement>(flight.target);
      if(next){next.style.opacity='0';flight.mask=next;}
      else finish(flight);
    }
  }
  function fly(kind:string, face:HTMLElement|null, from:TableSpot|undefined, to:TableSpot|undefined, opts:Travel={}) {
    if(!enabled()||!face||!from||!to)return;
    if(!layer.isConnected)surface.append(layer);
    const frame=layer.getBoundingClientRect();
    if(!frame.width||!frame.height)return;
    if(opts.target)for(const prior of active)if(prior.target===opts.target)finish(prior);
    const sx=layer.clientWidth/frame.width, sy=layer.clientHeight/frame.height;
    const style=win.getComputedStyle(face);
    const token=doc.createElement('span');
    token.dataset.tableMotion=kind;
    // Copy the material and the face only. The real controls keep their hit areas and focus.
    token.style.cssText='position:absolute;display:grid;place-items:center;box-sizing:border-box;pointer-events:none';
    Object.assign(token.style,{background:style.background,border:style.border,borderRadius:style.borderRadius,
      boxShadow:style.boxShadow,color:style.color,overflow:style.overflow,
      width:face.offsetWidth+'px',height:face.offsetHeight+'px',
      left:(to.x-frame.left)*sx-face.offsetWidth/2+'px',top:(to.y-frame.top)*sy-face.offsetHeight/2+'px'});
    const art=face.querySelector('.mm-classic-card-art');
    if(art)token.append(art.cloneNode(true));
    const glyph=face.querySelector('b');
    if(glyph&&!art) {
      const b=doc.createElement('b'), ink=win.getComputedStyle(glyph);
      b.textContent=glyph.textContent;
      Object.assign(b.style,{fontFamily:ink.fontFamily,fontWeight:ink.fontWeight,fontSize:ink.fontSize,
        lineHeight:ink.lineHeight,color:ink.color,transform:ink.transform,webkitTextStroke:ink.webkitTextStroke});
      token.append(b);
    }
    layer.append(token);
    const dx=(from.x-to.x)*sx,dy=(from.y-to.y)*sy, end=opts.endScale??1;
    const angle=opts.angle??0;
    const translate=(x:number,y:number,scale:number,rotation:number,flip=0)=>
      'translate('+x+'px,'+y+'px) rotate('+rotation+'deg) scale('+scale+') rotateY('+flip+'deg)';
    const frames:Keyframe[]=[
      {transform:translate(dx,dy,opts.fromScale??1,opts.tilt??angle,opts.flip?78:0),opacity:opts.collect||opts.solid?1:opts.delay?0:.85,offset:0},
      {transform:translate(dx*.22,dy*.22-Math.min(12,Math.hypot(dx,dy)*.06),end*1.04,angle),opacity:opts.collect ? .18 : 1,offset:.66},
      {transform:translate(0,0,end,angle),opacity:opts.collect?0:1},
    ];
    if(opts.solid&&opts.delay)token.style.opacity='0';
    const animation=token.animate(frames,{duration:opts.duration??260,delay:opts.delay??0,
      easing:'cubic-bezier(.22,.68,.32,1)',fill:opts.solid?'forwards':'both'});
    const flight:Flight={target:opts.target,animation,token};
    active.add(flight);
    refresh();
    void animation.finished.then(()=>finish(flight),()=>finish(flight));
  }
  function arrive(kind:string,selector:string,from:TableSpot|undefined,options:Travel={}) {
    const face=content.querySelector<HTMLElement>(selector);
    fly(kind,face,from,spot(face),{...options,target:selector});
  }
  const onVisibility=()=>{if(doc.hidden)clear();};
  reduced.addEventListener('change',clear);
  doc.addEventListener('visibilitychange',onVisibility);
  win.addEventListener('resize',clear);
  return {enabled,fly,arrive,reveal,refresh,clear,destroy(){
    clear();layer.remove();reduced.removeEventListener('change',clear);
    doc.removeEventListener('visibilitychange',onVisibility);win.removeEventListener('resize',clear);
  }};
}
export type TableMotion=ReturnType<typeof tableMotion>;

// Individual translate/scale preserve the centering transform on settlement sheets.
export function enterPanel(panel:HTMLElement|null){
  if(!panel||panel.ownerDocument.defaultView!.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  panel.animate([{opacity:0,translate:'0 7px',scale:'.985'},{opacity:1,translate:'0 0',scale:'1'}],
    {duration:185,easing:'cubic-bezier(.2,.76,.29,1)'});
}
