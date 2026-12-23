// V1-A: only the avatar's ornament changes. No transfer payload or error text
// from another player is rendered; labels are local and all names are text.
type Reading = {id:string,state:string,received?:number,total?:number,cached?:number};
const stages:Record<string,[string,string,string,boolean?]>={
 checking:['校验缓存','校验','sync',true],verifying:['校验资源中','校验','sync',true],
 installing:['准备资源中','安装','sync',true],'refreshing-assets':['刷新正则中','刷新','sync',true],
 confirm:['等待确认','待确认','warn'],'enable-assets':['待启脚本','待启脚本','warn'],
 error:['同步失败','失败','err'],slow:['传输偏慢','','warn'],
 downloading:['正在同步','','sync'],pending:['等待同步','等待','sync',true],
};
const colors={
 sync:['#58dce0','#e8c47a','#e8ffff','rgba(88,220,224,0.18)'],
 warn:['#f0b65e','#ffe3a3','#fff0c8','rgba(240,182,94,0.2)'],
 err:['#e66363','#ffa6a6','#ffd2d2','rgba(235,115,115,0.22)'],
};
const radius=30.5,length=2*Math.PI*radius;
function percentage(row:Reading){
 if(row.total===undefined)return row.state==='confirm'||row.state==='enable-assets'?100:0;
 return row.total?Math.min(100,100*(row.received??0)/row.total):100;
}
function text(el:Element,value:string){if(el.textContent!==value)el.textContent=value;}
function mount(stage:HTMLElement,index:number){
 const gradient='mm-map-arc-'+index;
 stage.insertAdjacentHTML('beforeend',`<svg class="hex-ring-svg" viewBox="0 0 72 72" aria-hidden="true">
  <defs><linearGradient id="${gradient}" x1="0%" y1="0%" x2="100%" y2="100%">
    <stop offset="0%"/><stop offset="100%"/>
  </linearGradient></defs>
  <g class="hex-spin-slow"><circle data-hex-ticks cx="36" cy="36" r="34.8" fill="none" stroke-opacity=".34" stroke-width="1.2" stroke-dasharray="1.8 4.4"/></g>
  <circle data-hex-track cx="36" cy="36" r="30.5" fill="none" stroke-width="3.4"/>
  <g data-hex-spin><circle data-hex-arc cx="36" cy="36" r="30.5" fill="none" stroke="url(#${gradient})" stroke-width="3.4" stroke-linecap="round" transform="rotate(-90 36 36)"/></g>
  <circle data-hex-tip r="3" opacity="0"/>
 </svg><span class="hex-ring-badge" data-hex-badge></span>`);
}
function ring(seat:HTMLElement,row:Reading,index:number,inspect:boolean){
 const stage=seat.querySelector<HTMLElement>('.mm-avatar-stage')!;
 const [label,badge,tone,spinning]=stages[row.state]??stages.pending;
 const pct=percentage(row);
 const indeterminate=!!spinning||(!badge&&row.total===undefined);
 const changed=seat.dataset.syncState!==row.state||!stage.querySelector('svg');
 const control=seat.querySelector<HTMLButtonElement>('[data-inspect]')!;
 if(changed){
  if(!seat.classList.contains('is-syncing')){
   stage.querySelector('.hex-ring-burst')?.remove();
   mount(stage,index);
   seat.classList.add('is-syncing');
  }
  seat.dataset.syncState=row.state;
  seat.classList.toggle('is-warn',tone==='warn');
  seat.classList.toggle('is-err',tone==='err');
  control.className='mm-seat-status is-'+tone;
  text(control,label);
  const [a,b,spark,track]=colors[tone as keyof typeof colors];
  const stops=stage.querySelectorAll('stop');
  stops[0].setAttribute('stop-color',a);
  stops[1].setAttribute('stop-color',b);
  stage.querySelector('[data-hex-ticks]')!.setAttribute('stroke',a);
  stage.querySelector('[data-hex-track]')!.setAttribute('stroke',track);
  stage.querySelector<SVGCircleElement>('[data-hex-arc]')!.style.filter='drop-shadow(0 0 5px '+a+'99)';
  const tip=stage.querySelector<SVGCircleElement>('[data-hex-tip]')!;
  tip.setAttribute('fill',spark);
  tip.style.filter='drop-shadow(0 0 6px '+a+')';
 }
 if(control.getAttribute('aria-expanded')!==String(inspect))control.setAttribute('aria-expanded',String(inspect));
 const value=badge||(indeterminate?'读取':Math.floor(pct)+'%');
 if(!changed&&seat.dataset.draw===String(pct)&&stage.querySelector('.hex-ring-badge')?.textContent===value)return;
 seat.dataset.draw=String(pct);
 stage.querySelector('[data-hex-spin]')!.classList.toggle('hex-spin-fast',indeterminate);
 const draw=indeterminate?length*.28:Math.max(1.2,length*pct/100);
 stage.querySelector('[data-hex-arc]')!.setAttribute('stroke-dasharray',draw.toFixed(2)+' '+length.toFixed(2));
 const tip=stage.querySelector('[data-hex-tip]')!;
 const visible=!indeterminate&&pct>1&&pct<99.5;
 tip.setAttribute('opacity',visible?'1':'0');
 if(visible){
  const angle=(pct/100-.25)*2*Math.PI;
  tip.setAttribute('cx',(36+radius*Math.cos(angle)).toFixed(2));
  tip.setAttribute('cy',(36+radius*Math.sin(angle)).toFixed(2));
 }
 text(stage.querySelector('.hex-ring-badge')!,value);
}
function clear(seat:HTMLElement,complete:boolean){
 if(!seat.classList.contains('is-syncing'))return;
 seat.classList.remove('is-syncing','is-warn','is-err');
 delete seat.dataset.syncState;delete seat.dataset.draw;
 const stage=seat.querySelector<HTMLElement>('.mm-avatar-stage')!;
 stage.querySelector('svg')?.remove();stage.querySelector('.hex-ring-badge')?.remove();
 if(complete){
  const burst=stage.ownerDocument.createElement('span');
  burst.className='hex-ring-burst';burst.setAttribute('aria-hidden','true');
  const remove=()=>burst.remove();
  stage.append(burst);
  // A WebKit layer can be hidden/cancelled before its first animationstart.
  // In that case the CSS end/cancel events may both be absent.
  const motion=burst.getAnimations()[0];
  if(motion)void motion.finished.then(remove,remove);
  else remove();
 }
}
function size(n:number){
 if(n<1024)return n+' B';
 if(n<1024**2)return (n/1024).toFixed(2)+' KiB';
 return (n/1024**2).toFixed(2)+' MiB';
}
function details(slot:HTMLElement,row:Reading,name:string,index:number){
 if(!slot.firstChild)slot.innerHTML='<div class="mm-seat-inspector"><div><strong></strong><span></span></div><button type="button" data-act="close-inspect">收起</button></div>';
 text(slot.querySelector('strong')!,name+' (user'+index+')');
 const value=slot.querySelector('span')!;
 if(row.total===undefined){
  text(value,(stages[row.state]??stages.pending)[0]+'…');
  return;
 }
 const cached=row.cached;
 if(!value.querySelector('[data-size]')){
  value.innerHTML='<span data-cache>房间资源 <b></b> · 已缓存 <b></b> · </span>本次下载 <b data-size></b>';
 }
 const cache=value.querySelector<HTMLElement>('[data-cache]')!;
 if(cache.hidden!==(cached===undefined))cache.hidden=cached===undefined;
 if(cached!==undefined){
  text(cache.firstElementChild!,size(cached+row.total));
  text(cache.lastElementChild!,size(cached));
 }
 text(value.querySelector('[data-size]')!,size(row.received??0)+' / '+size(row.total)+' ('+Math.floor(percentage(row))+'%)');
}
export function seatMeters(container:HTMLElement){
 let selected:string|undefined;
 function dismissBursts(){
  for(const burst of container.querySelectorAll('.hex-ring-burst'))burst.remove();
 }
 function update(c:any,animate=true){
  if(!animate)dismissBursts();
  const view=c.view;
  const seats=container.querySelectorAll<HTMLElement>('.mm-seats > .mm-seat');
  if(!view||!seats.length){selected=undefined;return;}
  const rows:Reading[]=c.meter.readings();
  const slot=container.querySelector<HTMLElement>('[data-inspector-slot]')!;
  let transmitting=false,inspecting=false;
  for(const [index,seat] of seats.entries()){
   if(!index)continue;
   const p=view.players[index];
   const online=p?.online&&!view.lockedSeats?.[index];
   const row=online?rows.find(r=>r.id===p.id):null;
   if(!row||row.state==='ready'){clear(seat,animate&&row?.state==='ready');continue;}
   if(row.state!=='error')transmitting=true;
   ring(seat,row,index,p.id===selected);
   if(p.id===selected){inspecting=true;details(slot,row,p.name,index);}
  }
  if(!inspecting){selected=undefined;if(slot.firstChild)slot.replaceChildren();}
  seats[0].classList.toggle('is-host-tx',transmitting);
 }
 function click(c:any,target:Element){
  const seat=target.closest<HTMLElement>('.mm-seat.is-syncing');
  if(target.closest('[data-act="close-inspect"]'))selected=undefined;
  else if(seat&&(!target.closest('button:not([data-inspect])')||target.closest('.mm-avatar-stage'))){
   const id=c.view?.players[Number(seat.dataset.seat)]?.id;
   selected=id===selected?undefined:id;
  }else return false;
  update(c);
  return true;
 }
 return {update,click,dismissBursts};
}
