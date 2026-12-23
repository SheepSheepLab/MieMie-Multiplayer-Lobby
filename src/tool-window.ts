import {createMultiplayerLobbyNativeLauncher} from './presentation/native-launcher';
import {observeWindowLayer,raiseNativeWindow,supportsWindowLayer} from './presentation/window-layer';
import {activeLobbyModal,lobbyModalChange} from './presentation/lobby-modal';
import {teamChatMessageKey} from './activity.mjs';
import {CHAT_BASE_SIZE, type LauncherAppearance} from './presentation/launcher-appearance';
type ChatMessage={id:string;playerId:string;name:string;seat:number;content:string};
type ChatView={rows:ReadonlyArray<ChatMessage>;roomEpoch:number;myId:string;draft:string|undefined;feedback:string};
const icon=(path:string)=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
export const sendIcon=icon('m21 3-5.5 18-4-8.5L3 8.5 21 3ZM21 3l-9.5 9.5');
const boltPath='m20 3-9 15h7l-6 11L26 12h-8l5-9Z';
export const toolIcon=(kind:string)=>kind==='action'?`<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path class="mm-inline-bolt" d="${boltPath}" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" fill="currentColor"/><path class="mm-inline-bolt-energy" d="${boltPath}" fill="#ffe299"/></svg>`:'<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M5 7h22v16H15l-7 5v-5H5Z" stroke="currentColor" stroke-width="1.7"/><path d="M10 12h12M10 17h8" stroke="currentColor" stroke-width="1.7"/></svg>';
export function createChatWindow(host:Window,appearance:LauncherAppearance,onToggle:()=>void,onError:(e:unknown)=>void,lobby:HTMLElement){
 const doc=host.document,title='队伍聊天室';
 const panel=doc.createElement('section');panel.className='mm-lobby mm-utility mm-chat-window';panel.dataset.presentation='native';panel.hidden=true;panel.tabIndex=-1;panel.setAttribute('role','dialog');panel.setAttribute('aria-label',title);panel.style.setProperty('--mm-window-width','370');panel.style.setProperty('--mm-window-height','540');
 panel.innerHTML=`<header class="mm-chat-header" data-chat-drag tabindex="0" aria-label="移动聊天室窗口，方向键移动">
   <div class="mm-tool-title"><span class="mm-chat-title-icon" aria-hidden="true">${toolIcon('chat')}</span><div><b>${title}</b><small>PARTY CHANNEL</small></div></div><span class="mm-tool-live" aria-live="polite"></span></header>
   <div class="mm-tool-content"><div class="mm-scroll mm-chat-log" data-scroll="chat" aria-label="队伍消息">
     <div class="mm-empty-scene"><div class="mm-orbit-art" aria-hidden="true">◇</div><h3>队伍频道已就绪</h3><p>一起商量下一步。聊天不会作为 RP 行动提交。</p></div>
   </div><div class="mm-notice" role="status" hidden></div></div>
   <div class="pc-bottom-scrim" aria-hidden="true"></div>
   <div class="dock-c4">
    <div class="obsidian-glass c4-idle-pill">
      <button type="button" data-tool-back class="pc-back-icon-btn c4-idle-back" aria-label="收起聊天室">${icon('M19 12H5M11 6l-6 6 6 6')}返回</button>
      <span class="c4-idle-sep" aria-hidden="true"></span>
      <button type="button" data-chat-expand class="c4-idle-compose" aria-expanded="false">${icon('M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z')}发消息…</button>
    </div>
    <div class="c4-active-row" hidden>
      <button type="button" data-chat-collapse aria-label="收起输入栏" class="obsidian-glass pc-back-icon-btn c4-collapse-btn">${icon('m6 9 6 6 6-6')}</button>
      <div class="obsidian-glass c4-expand-capsule"><textarea class="pc-capsule-input" rows="1" data-field="chat" aria-label="发消息给队伍" placeholder="发消息给队伍…"></textarea>
      <button type="button" class="mm-chat-send pc-send-pill" data-act="chat" aria-label="发送" title="发送" disabled>${sendIcon}</button></div>
    </div>
   </div>`;
 doc.body.append(panel);let disposed=false,open=false,suspended=false;
 let position:{left:number;top:number}|undefined;
 const launcher=createMultiplayerLobbyNativeLauncher({host,icon:'data:image/png;base64,',appearance,product:{name:title,launcherName:title},dockKey:'miemie_multiplayer_lobby_chat_dock_v1',defaultRatio:.43,baseSize:CHAT_BASE_SIZE,freeMove:true,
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
 const log=content.querySelector<HTMLElement>('.mm-chat-log')!,empty=log.firstElementChild as HTMLElement;
 // The earlier-message batches adjust scrollTop explicitly to keep a reader's place.
 log.style.setProperty('overflow-anchor','none');
 const notice=content.querySelector<HTMLElement>('.mm-notice')!;
 const field=panel.querySelector<HTMLTextAreaElement>('[data-field="chat"]')!;
 const send=panel.querySelector<HTMLButtonElement>('[data-act="chat"]')!;
 const expand=panel.querySelector<HTMLButtonElement>('[data-chat-expand]')!;
 const collapse=panel.querySelector<HTMLButtonElement>('[data-chat-collapse]')!;
 const activeRow=collapse.parentElement!, idleRow=expand.parentElement!;
 let first=0,count=0,lastId='',epoch:number|undefined,viewer='',expanded=false,connected=false,keepBottom=true;
 let composerWidth=0,composing=false;
 let chatView:ChatView|undefined,scrollBeforeClosing=0,restoreScroll=false,historyFrame=0,readingHistory=false;
 const nearEnd=()=>log.scrollHeight-log.scrollTop-log.clientHeight<40;
 function rememberScroll(){
  if(!log.clientHeight)return;
  keepBottom=nearEnd();scrollBeforeClosing=log.scrollTop;
 }
 log.addEventListener('scroll',()=>{
  if(open&&!panel.inert){
   rememberScroll();
   if(first&&!keepBottom&&log.scrollTop<=log.clientHeight)readingHistory=true;
   requestHistory();
  }
 },{passive:true});
 function resizeComposer(){
  if(!expanded||!field.offsetWidth)return;
  composerWidth=field.offsetWidth;
  const follow=nearEnd(),scroll=field.scrollTop;
  field.style.height='0px';
  field.style.height=field.scrollHeight+field.offsetHeight-field.clientHeight+'px';
  field.scrollTop=scroll;
  panel.style.setProperty('--mm-chat-clearance',`max(84px, ${activeRow.offsetHeight+24}px)`);
  if(follow)log.scrollTop=log.scrollHeight;
 }
 function syncSend(){
  send.disabled=!connected||!field.value.trim();
  send.classList.toggle('is-ready',!send.disabled);
 }
 function setComposer(next:boolean,focus=true){
  if(expanded===next)return;
  const follow=log.clientHeight?nearEnd():keepBottom;
  expanded=next;idleRow.hidden=next;activeRow.hidden=!next;
  expand.setAttribute('aria-expanded',String(next));
  if(next){resizeComposer();if(focus)field.focus({preventScroll:true});}
  else{
   panel.style.removeProperty('--mm-chat-clearance');
   if(focus)expand.focus({preventScroll:true});
  }
  if(follow)log.scrollTop=log.scrollHeight;
 }
 expand.addEventListener('click',()=>setComposer(true));
 collapse.addEventListener('click',()=>setComposer(false));
 field.addEventListener('input',()=>{syncSend();resizeComposer();});
 field.addEventListener('compositionstart',()=>{composing=true;});
 field.addEventListener('compositionend',()=>{composing=false;});
 field.addEventListener('keydown',e=>{
  if(e.key!=='Enter'||composing||e.isComposing||e.keyCode===229||e.shiftKey)return;
  e.preventDefault();e.stopPropagation();
  if(!e.repeat&&!send.disabled)send.click();
 });
 panel.addEventListener('miemie:presentation-geometry',()=>{
  if(expanded&&field.offsetWidth!==composerWidth)resizeComposer();
  if(!log.clientHeight)return;
  if(keepBottom)log.scrollTop=log.scrollHeight;
  else if(restoreScroll)log.scrollTop=scrollBeforeClosing;
  restoreScroll=false;
 });
 const rowTemplate=doc.createElement('template');
 rowTemplate.innerHTML='<div class="mm-chat-message"><span class="mm-chat-avatar" aria-hidden="true"></span><div class="pc-msg-body"><small class="pc-msg-meta"><b></b><span></span></small><p></p></div></div>';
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
  // A manual popover outranks every ordinary dialog, regardless of z-index.
  // Raise the collapsed launcher only over our own lobby / game surfaces.
  const inline=surface===doc.body&&lobby.hidden&&panel.hidden&&!open;
  orb.toggleAttribute('data-chat-inline',inline);
  if(useWindowLayer&&inline){
   if(orb.matches(':popover-open'))orb.hidePopover();
   orb.removeAttribute('popover');
  }else if(useWindowLayer){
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
  open=true;restoreScroll=true;orb.dataset.chatExpanded='';orb.inert=true;
  if(chatView)paint(chatView);
  mountOutline();
  await launcher.show(panel);
  if(!disposed&&!suspended&&open){onToggle();requestHistory();}
 }
 async function close(){
  if(disposed||suspended||!open)return;
  rememberScroll();
  open=false;cancelHistory();stopDrag(false);outline.remove();
  await launcher.close(panel);
  if(!disposed&&!suspended&&!open){
   setComposer(false,false);delete orb.dataset.chatExpanded;orb.inert=false;foreground();launcher.highlight();onToggle();
  }
 }
 panel.querySelector('[data-tool-back]')!.addEventListener('click',()=>void close());
 const key=(e:KeyboardEvent)=>{if(e.key!=='Escape'||composing||e.isComposing||e.keyCode===229||panel.hidden||panel.inert||!panel.contains(doc.activeElement))return;e.preventDefault();e.stopImmediatePropagation();if(!e.repeat){if(expanded)setComposer(false);else void close();}};doc.addEventListener('keydown',key,true);
 foreground();
 function createRows({rows,myId}:ChatView,start:number,end:number){
  const fragment=doc.createDocumentFragment();
  for(let index=start;index<end;index++){
   const item=rows[index],row=rowTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
   row.dataset.chatId=teamChatMessageKey(item);row.classList.toggle('self',item.playerId===myId);
   row.querySelector('.mm-chat-avatar')!.textContent=String.fromCodePoint(item.name.codePointAt(0)??32);
   row.querySelector('b')!.textContent=item.name;row.querySelector('small span')!.textContent='user'+item.seat;
   row.querySelector('p')!.textContent=item.content;
   fragment.append(row);
  }
  return fragment;
 }
 function rowsPerViewport(){
  // The avatar is at least 26px high, even for a one-line message.
  const height=log.clientHeight||Math.min(540,host.visualViewport?.height??host.innerHeight);
  return Math.max(1,Math.ceil(height/26)+1);
 }
 function cancelHistory(){
  if(historyFrame)host.cancelAnimationFrame(historyFrame);
  historyFrame=0;readingHistory=false;
 }
 function requestHistory(){
  if(historyFrame||!open||panel.inert||panel.hidden||!chatView)return;
  if(count===chatView.rows.length&&(!first||!readingHistory))return;
  historyFrame=host.requestAnimationFrame(()=>{
   historyFrame=0;
   if(!open||panel.inert||panel.hidden||!chatView)return;
   if(count<chatView.rows.length)paint(chatView);
   if(first&&readingHistory){
    const oldHeight=log.scrollHeight,oldTop=log.scrollTop;
    const start=Math.max(0,first-rowsPerViewport());
    log.prepend(createRows(chatView,start,first));first=start;
    log.scrollTop=oldTop+log.scrollHeight-oldHeight;
    rememberScroll();
   }
   requestHistory();
  });
 }
 function paint({rows,roomEpoch,myId,draft,feedback}:ChatView){
   if(draft!==undefined&&field.value!==draft){field.value=draft;syncSend();resizeComposer();}
   if(notice.textContent!==feedback){notice.textContent=feedback;notice.hidden=!feedback;}
   // Team messages are immutable within an epoch. A new epoch clears history.
   const reset=epoch!==roomEpoch||viewer!==myId||count>rows.length||(count>0&&teamChatMessageKey(rows[count-1])!==lastId);
   if(!reset&&count===rows.length)return;
   const follow=log.clientHeight?nearEnd():keepBottom;
   if(reset){
    log.replaceChildren(empty);first=count=0;lastId='';epoch=roomEpoch;viewer=myId;
    scrollBeforeClosing=0;readingHistory=false;
   }
   if(count===rows.length)return;
   const batch=rowsPerViewport();
   if(!count||follow&&rows.length-count>batch&&panel.hidden){
    first=count=Math.max(0,rows.length-batch);
    readingHistory=false;
    log.replaceChildren(empty);
   }
   const previous=count,end=Math.min(count+batch,rows.length);
   const fragment=createRows({rows,roomEpoch,myId,draft,feedback},count,end);
   empty.remove();log.append(fragment);count=end;lastId=teamChatMessageKey(rows[count-1]);
   if(follow)log.scrollTop=log.scrollHeight;
   if(open&&previous>0&&follow&&panel.dataset.surfaceState==='open'&&!doc.hidden&&!host.matchMedia('(prefers-reduced-motion: reduce)').matches){
    for(let i=Math.max(previous,count-4);i<count;i++){
     log.children[i-first].animate([{opacity:.52,transform:'translateY(5px)'},{opacity:1,transform:'none'}],
      {duration:210,easing:'cubic-bezier(.2,.73,.35,1)'});
    }
   }
   requestHistory();
 }
 function setOrbAttribute(name:string,value:string|null){
  if(orb.getAttribute(name)===value)return;
  if(value===null)orb.removeAttribute(name);
  else orb.setAttribute(name,value);
 }
 return {panel,orb,show,close,
  isOpen:()=>open&&!panel.hidden&&!panel.inert&&panel.dataset.surfaceState==='open',foreground,
  render(rows:ReadonlyArray<ChatMessage>,roomEpoch:number,myId:string,draft:string|undefined,feedback:string){
   chatView={rows,roomEpoch,myId,draft,feedback};
   if(open&&!suspended)paint(chatView);
  },
  suspend(value:boolean){
   if(disposed||suspended===value)return;
   suspended=value;
   if(value){
    if(open)rememberScroll();
    open=false;cancelHistory();setComposer(false,false);stopDrag(false);outline.remove();launcher.release();delete orb.dataset.chatExpanded;orb.inert=false;
    if(useWindowLayer&&orb.matches(':popover-open'))orb.hidePopover();
    orb.removeAttribute('popover');orb.hidden=true;
   }else{orb.hidden=false;foreground();}
  },
  updateStatus({unread,online,connected:onlineConnection}:{unread:number;online:number;connected:boolean}){
   if(connected!==onlineConnection){connected=onlineConnection;syncSend();}
   const label=connected?`${online} 人在线`:'连接中';
   if(status.textContent!==label)status.textContent=label;
   panel.toggleAttribute('data-offline',!connected);
   setOrbAttribute('data-unread',String(unread>0));
   setOrbAttribute('aria-label',`${title}，${label}`);
   setOrbAttribute('aria-description',unread?`${unread} 条未读消息`:null);
   if(badge.hidden!==!unread)badge.hidden=!unread;
   const number=String(unread);
   if(badge.textContent!==number)badge.textContent=number;
   setOrbAttribute('title',`${title} · ${unread?`${number} 条未读`:label}`);
  },
  dispose(){if(disposed)return;disposed=true;open=false;cancelHistory();stopDrag(false);outline.remove();doc.removeEventListener(lobbyModalChange,modalChanged);doc.removeEventListener('keydown',key,true);launcher.dispose();stopLayer();panel.remove();}
 };
}
