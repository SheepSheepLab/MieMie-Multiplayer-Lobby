import {createMultiplayerLobbyNativeLauncher} from './presentation/native-launcher';
import {observeWindowLayer,raiseNativeWindow,supportsWindowLayer} from './presentation/window-layer';
import {activeLobbyModal,lobbyModalChange} from './presentation/lobby-modal';
import type {LauncherAppearance} from './presentation/launcher-appearance';
const boltPath='m20 3-9 15h7l-6 11L26 12h-8l5-9Z';
export const toolIcon=(kind:string)=>kind==='action'?`<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path class="mm-inline-bolt" d="${boltPath}" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" fill="currentColor"/><path class="mm-inline-bolt-energy" d="${boltPath}" fill="#ffe299"/></svg>`:'<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M5 7h22v16H15l-7 5v-5H5Z" stroke="currentColor" stroke-width="1.7"/><path d="M10 12h12M10 17h8" stroke="currentColor" stroke-width="1.7"/></svg>';
export function createChatWindow(host:Window,appearance:LauncherAppearance,onToggle:()=>void,onError:(e:unknown)=>void){
 const doc=host.document,title='队伍聊天室';
 const panel=doc.createElement('section');panel.className='mm-lobby mm-utility mm-chat-window';panel.dataset.presentation='native';panel.hidden=true;panel.tabIndex=-1;panel.setAttribute('role','dialog');panel.setAttribute('aria-label',title);panel.style.setProperty('--mm-window-width','370');panel.style.setProperty('--mm-window-height','540');
 panel.innerHTML=`<header data-chat-drag tabindex="0" aria-label="移动聊天室窗口，方向键移动">
   <div class="mm-tool-title">${toolIcon('chat')}<div><b>${title}</b><small>PARTY CHANNEL</small></div></div><span class="mm-tool-live" aria-live="polite"></span></header>
   <div class="mm-tool-content"></div>
   <footer><button type="button" data-tool-back aria-label="收起聊天室">返回</button></footer>`;
 doc.body.append(panel);let disposed=false,open=false,suspended=false;
 let position:{left:number;top:number}|undefined;
 const phonePortrait=host.matchMedia('(max-width:440px) and (orientation:portrait)');
 const launcher=createMultiplayerLobbyNativeLauncher({host,icon:'data:image/png;base64,',appearance,product:{name:title,launcherName:title},dockKey:'miemie_multiplayer_lobby_chat_dock_v1',defaultRatio:.43,baseSize:50,freeMove:true,
  canReposition:()=>!(phonePortrait.matches&&orb.matches('.mm-game-dialog > [data-lobby-tool=chat]:not([data-ml-tucked])')),
  panelPosition:()=>position,open:()=>show(),requestBack:()=>close(),onError});
 const orb=launcher.getOrigin()!;orb.dataset.lobbyTool='chat';orb.innerHTML=`<span class="mm-orb-icon">${toolIcon('chat')}</span><span class="mm-orb-badge" aria-hidden="true" hidden></span>`;
 const badge=orb.querySelector<HTMLElement>('.mm-orb-badge')!;
 const content=panel.querySelector<HTMLElement>('.mm-tool-content')!,bar=panel.querySelector<HTMLElement>('[data-chat-drag]')!;
 const status=bar.querySelector<HTMLElement>('.mm-tool-live')!;
 const stopLayer=observeWindowLayer(host,panel,false);
 const useWindowLayer=supportsWindowLayer(orb);
 const outline=doc.createElement('div');
 outline.className='mm-chat-drag-outline';outline.setAttribute('aria-hidden','true');outline.inert=true;
 function mountOutline(){
  if(useWindowLayer)outline.setAttribute('popover','manual');
  (activeLobbyModal(doc)??doc.body).append(outline);
  if(useWindowLayer)outline.showPopover();
  else{
   const layer=Number(host.getComputedStyle(panel).zIndex);
   if(Number.isFinite(layer))outline.style.zIndex=String(layer-1);
  }
 }
 let drag:{id:number;x:number;y:number;rect:DOMRect;moved:boolean}|null=null,frame=0;
 let html='',messages=new Set<string>();
 const editor=()=>content.querySelector<HTMLTextAreaElement>('[data-field="chat"]');
 let composerWidth=0;
 function resizeComposer(field=editor()){
  if(!field?.offsetWidth)return;
  composerWidth=field.offsetWidth;
  const log=content.querySelector<HTMLElement>('.mm-chat-log')!;
  const follow=log.scrollHeight-log.scrollTop-log.clientHeight<40;
  const scroll=field.scrollTop;
  field.style.height='';
  field.style.overflowY='hidden';
  field.style.height=`${field.scrollHeight+field.offsetHeight-field.clientHeight}px`;
  field.style.overflowY='';
  field.scrollTop=scroll;
  if(follow)log.scrollTop=log.scrollHeight;
 }
 content.addEventListener('input',e=>{if(e.target===editor())resizeComposer();});
 panel.addEventListener('miemie:presentation-geometry',()=>{
  const field=editor();
  if(field&&field.offsetWidth!==composerWidth)resizeComposer(field);
 });
 function commitPosition(){
  place();
  const {left,top,width,height}=panel.getBoundingClientRect();
  position=undefined;
  launcher.moveToCenter(left+width/2,top+height/2);
 }
 function place(){
  frame=0;
  if(!panel.hidden)launcher.presentation.place(panel);
 }
 function stopDrag(commit:boolean){
  const gesture=drag;
  if(!gesture)return;
  drag=null;
  if(frame){host.cancelAnimationFrame(frame);frame=0;}
  if(gesture.moved){
   if(commit)commitPosition();
   else{position=undefined;place();}
  }
  if(bar.hasPointerCapture(gesture.id))bar.releasePointerCapture(gesture.id);
  delete panel.dataset.dragging;
  delete outline.dataset.visible;
 }
 bar.addEventListener('pointerdown',e=>{
  if(panel.dataset.surfaceState!=='open'||drag||!e.isPrimary||e.button!==0)return;
  bar.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,rect:panel.getBoundingClientRect(),moved:false};
 });
 bar.addEventListener('pointermove',e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(!drag.moved){
   if(Math.hypot(dx,dy)<4)return;
   drag.moved=true;panel.dataset.dragging='';
   const {left,top,width,height}=drag.rect;
   Object.assign(outline.style,{left:left+'px',top:top+'px',width:width+'px',height:height+'px'});
   outline.dataset.visible='';
  }
  position={left:drag.rect.left+dx,top:drag.rect.top+dy};
  if(!frame)frame=host.requestAnimationFrame(place);
 });
 bar.addEventListener('pointerup',e=>{if(drag?.id===e.pointerId)stopDrag(true);});
 bar.addEventListener('pointercancel',e=>{if(drag?.id===e.pointerId)stopDrag(false);});
 bar.addEventListener('lostpointercapture',e=>{if(drag?.id===e.pointerId)stopDrag(false);});
 bar.addEventListener('keydown',e=>{
  if(panel.dataset.surfaceState!=='open'||drag||!['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(e.key))return;
  e.preventDefault();
  const {left,top}=panel.getBoundingClientRect(),step=e.shiftKey?36:12;
  position={left:left+(e.key==='ArrowRight'?step:e.key==='ArrowLeft'?-step:0),
   top:top+(e.key==='ArrowDown'?step:e.key==='ArrowUp'?-step:0)};
  commitPosition();
 });
 const keepChatArrow=(event:KeyboardEvent)=>{
  if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))event.stopPropagation();
 };
 panel.addEventListener('keydown',keepChatArrow);
 panel.addEventListener('keyup',keepChatArrow);
 function foreground(raise=false){
  if(disposed||suspended)return;
  const surface=activeLobbyModal(doc)??doc.body;
  const active=doc.activeElement as HTMLElement|null;
  const restore=active&&(active===orb||panel.contains(active));
  if(orb.parentNode!==surface){
   if(outline.isConnected)surface.append(outline);
   surface.append(orb,panel);
   if(useWindowLayer&&outline.isConnected&&!outline.matches(':popover-open'))outline.showPopover();
   if(!panel.hidden)raiseNativeWindow(panel,orb);
  }
  if(useWindowLayer){
   if(!panel.hidden){
    if(raise)raiseNativeWindow(panel,orb,true);
   }else if(!open){
    if(!orb.hasAttribute('popover'))orb.setAttribute('popover','manual');
    if(raise&&orb.matches(':popover-open'))orb.hidePopover();
    if(!orb.matches(':popover-open'))orb.showPopover();
   }
  }
  if(restore&&doc.activeElement!==active)active?.focus({preventScroll:true});
 }
 const modalChanged=()=>foreground();
 doc.addEventListener(lobbyModalChange,modalChanged);
 async function show(){
  if(disposed||suspended||open)return;
  open=true;orb.dataset.chatExpanded='';orb.inert=true;
  mountOutline();
  await launcher.show(panel);
  if(!disposed&&!suspended&&open)onToggle();
 }
 async function close(){
  if(disposed||suspended||!open)return;
  open=false;stopDrag(false);outline.remove();
  await launcher.close(panel);
  if(!disposed&&!suspended&&!open){
   delete orb.dataset.chatExpanded;orb.inert=false;foreground();launcher.highlight();onToggle();
  }
 }
 panel.querySelector('[data-tool-back]')!.addEventListener('click',()=>void close());
 const key=(e:KeyboardEvent)=>{if(e.key!=='Escape'||panel.hidden||panel.inert||!panel.contains(doc.activeElement))return;e.preventDefault();e.stopImmediatePropagation();if(!e.repeat)void close();};doc.addEventListener('keydown',key,true);
 foreground();
 return {panel,orb,show,close,
  isOpen:()=>open&&!panel.hidden&&!panel.inert&&panel.dataset.surfaceState==='open',foreground,
  render(next:string,paint:(target:HTMLElement,html:string)=>void){
   if(next===html)return;
   html=next;
   const log=content.querySelector<HTMLElement>('.mm-chat-log');
   const follow=!log||log.scrollHeight-log.scrollTop-log.clientHeight<40;
   paint(content,next);
   resizeComposer();
   const rows=[...content.querySelectorAll<HTMLElement>('[data-chat-id]')];
   if(open&&follow&&panel.dataset.surfaceState==='open'&&!doc.hidden&&!host.matchMedia('(prefers-reduced-motion: reduce)').matches){
    const incoming=rows.filter(row=>!messages.has(row.dataset.chatId!));
    for(const row of incoming.slice(-4)){
     const shift=row.classList.contains('self')?7:-7;
     row.querySelector('p')?.animate?.([{opacity:.52,transform:`translate(${shift}px, 5px) scale(.98)`},
      {opacity:1,transform:'none'}],{duration:210,easing:'cubic-bezier(.2,.73,.35,1)'});
    }
   }
   messages=new Set(rows.map(row=>row.dataset.chatId!));
  },
  suspend(value:boolean){
   if(disposed||suspended===value)return;
   suspended=value;
   if(value){
    open=false;stopDrag(false);outline.remove();launcher.release();delete orb.dataset.chatExpanded;orb.inert=false;
    if(useWindowLayer&&orb.matches(':popover-open'))orb.hidePopover();
    orb.removeAttribute('popover');orb.hidden=true;
   }else{orb.hidden=false;foreground();}
  },
  updateStatus({unread,online,connected}:{unread:number;online:number;connected:boolean}){
   const label=connected?`${online} 人在线`:'连接中';
   if(status.textContent!==label)status.textContent=label;
   panel.toggleAttribute('data-offline',!connected);
   orb.dataset.unread=String(unread>0);orb.setAttribute('aria-label',`${title}，${label}`);
   if(unread)orb.setAttribute('aria-description',`${unread} 条未读消息`);
   else orb.removeAttribute('aria-description');
   badge.hidden=!unread;
   const number=String(unread);
   if(badge.textContent!==number)badge.textContent=number;
   orb.title=`${title} · ${unread?`${number} 条未读`:label}`;
  },
  dispose(){if(disposed)return;disposed=true;open=false;stopDrag(false);outline.remove();doc.removeEventListener(lobbyModalChange,modalChanged);doc.removeEventListener('keydown',key,true);launcher.dispose();stopLayer();panel.remove();}
 };
}
