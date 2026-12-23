import {mountMieMieAbout} from '../about/page.js';
import {createActionReceipt} from './action-receipt';
import {seatMeters} from './seat-meter';
import {createRoomFloorDisplay} from './room-floor-display';
import {Controller} from './controller.mjs';
import {createAdapter} from './adapter.mjs';
import {startLobbyPresentation} from './presentation/lobby-presentation';
import {createLobbyHeader} from './presentation/lobby-header';
import {createLauncherAppearance} from './presentation/launcher-appearance';
import {observeWindowLayer} from './presentation/window-layer';
import {createLauncherSettings} from './launcher-settings';
import {createIcon} from './presentation/icons';
import {MULTIPLAYER_LOBBY_PRODUCT as PRODUCT} from './presentation/product-identity';
import {createChatWindow} from './tool-window';
import {actionDock,updateDockOverflow} from './action-dock';
import {createActivityTracker,turnState} from './activity.mjs';
import {createViews,paint,paintRound,escape,button,updateActionDraft,startSeconds} from './views';
import styles from './ui.css';
import syncCenterStyles from './sync-center.css';
import dockStyles from './action-dock.css';
import {syncCenterArtworkStyle} from './sync-center';
import {personalImportPlan} from './personal-import.mjs';
import {createSyncResourceDetail} from './sync-resource-detail';
import {createOpeningCeremony} from './opening-ceremony';
import {createOpeningMaterial} from './opening-material';
import {createChatComposerLock} from './chat-composer-lock';
import {createLobbyConfirmation} from './confirmation';
import {createAttachmentPreview} from './attachment-preview';
import {createRoomOverlay} from './room-overlay';
import {createDialogMotion} from './presentation/dialog-motion';
import {createGameRoom} from './games/game-room';
import gameStyles from './games/game-room.css';
import gameSurfaces from './games/game-surfaces.css';
import type {RoomArchive,RoomPage} from './views';
import ICON from '../assets/multiplayer-lobby-icon.png';
const host=window.parent?.SillyTavern?window.parent:window;
const key='__miemieMultiplayerLobbyV1';
const previous = host[key];
if (!previous) boot();
else if (previous.disposed) {
 const cancel = () => {cancelled=true;};
 let cancelled=false;
 window.addEventListener('pagehide',cancel,{once:true});
 window.addEventListener('unload',cancel,{once:true});
 void previous.settled.then(() => {
  window.removeEventListener('pagehide',cancel);window.removeEventListener('unload',cancel);
  if(!cancelled&&!host[key])boot();
 });
}
function boot(){
 const doc=host.document,adapter=createAdapter(host,host.TavernHelper||window.TavernHelper);
 const panel=doc.createElement('section');panel.className='mm-lobby mm-main';panel.hidden=true;panel.inert=true;panel.tabIndex=-1;panel.setAttribute('role','dialog');panel.setAttribute('aria-label',PRODUCT.name);
 const frame=doc.createElement('div');frame.className='mm-frame';panel.append(frame);
 frame.innerHTML=`<header class="mm-lobby-header">
  <div class="mm-brand">
   <img class="mm-product-icon" data-tool-icon="multiplayer-lobby" src="${ICON}" alt="" draggable="false">
   <div class="mm-brand-text"><h2>${PRODUCT.name} <span class="mm-brand-version">${PRODUCT.version}</span></h2><p class="mm-subtitle"></p></div>
  </div>
  <button type="button" data-act="settings" class="mm-settings-button" aria-label="悬浮球设置" title="悬浮球设置" aria-haspopup="dialog" aria-controls="mm-lobby-launcher-settings"></button>
 </header><div class="mm-main-body mm-lobby-dock-surface"></div>`;
 const about=mountMieMieAbout({panel,heading:frame.querySelector<HTMLElement>('.mm-brand-text h2')!,
  image:frame.querySelector<HTMLImageElement>('.mm-product-icon')!});
 const content=frame.querySelector<HTMLElement>('.mm-main-body')!;
 let dockNavigation:HTMLElement|null=null;
 const dockSize=new ResizeObserver(()=>{
  if(dockNavigation)updateDockOverflow(dockNavigation);
 });
 content.addEventListener('scroll',event=>{
  if(dockNavigation&&event.target===dockNavigation)updateDockOverflow(dockNavigation);
 },{capture:true,passive:true});
 const header=createLobbyHeader(frame.querySelector<HTMLElement>('.mm-subtitle')!,()=>host.SillyTavern?.getContext(),
  ()=>{
   controller?.refreshHostChat();void controller?.checkRoomAssets();
   if(refreshLinkedChat()||controller&&!controller.view&&entryTab==='create'&&hostChatAvailable!==canHost())render();
  },refreshPersonas);
 frame.querySelector('[data-act="settings"]')!.append(createIcon(doc,'settings'));
 const css=doc.createElement('style');css.textContent=styles+'\n'+syncCenterStyles+'\n'+syncCenterArtworkStyle+'\n'+gameStyles+'\n'+gameSurfaces+'\n'+dockStyles;doc.head.append(css);doc.body.append(panel);
 const roomOverlay=createRoomOverlay(panel,frame);
 const archiveOverlay=createRoomOverlay(roomOverlay.container,roomOverlay.sheet,'mm-sync-sheet mm-sync-archive mm-room-sheet-inset','mm-sync-library-title');
 const ceremony=createOpeningCeremony(host,ICON);let previousPhase='',previousRoom='',openingRoom='';
 const actionPanel=doc.createElement('section');
 actionPanel.className='mm-lobby mm-inline-action';
 actionPanel.setAttribute('aria-label','回合行动');
 actionPanel.tabIndex=-1;
 const openingMaterial=createOpeningMaterial(host,actionPanel);
 const floorDisplay=createRoomFloorDisplay(doc,()=>host.SillyTavern.getContext());
 Object.assign(adapter,{presentFloor:floorDisplay.presentFloor});
 const historyStyle=doc.createElement('style');
 doc.head.appendChild(historyStyle);
 const composerLock=createChatComposerLock(doc,actionPanel,()=>{
  const binding=controller?.chatBinding();
  return !disposed&&!!binding&&controller.view?.phase!=='ended'&&adapter.matchesChat(binding);
 },(button,floor)=>{
  if(!presentation.isActive())return;
  const binding=controller.chatBinding();
  const resultId=binding&&adapter.floorMessage(binding,floor)?.resultId;
  if(!resultId||!controller.view?.branchFloors?.some(target=>target.id===resultId))return;
  if(!views.canProposeBranch(controller)){
   failAction(Error('请在队友在线、房主尚未提交行动时发起分支投票。'));
   return;
  }
  void proposeVote('branch',resultId,button).catch(failAction);
 });
 let actionMounted=false,openingFolded=false,expandedVote:string|undefined;
 const confirmation=createLobbyConfirmation(doc);
 const resourceDetail=createSyncResourceDetail(escape);
 const gameRoom=createGameRoom(host,{
  send:(action,fields)=>{
   const task=controller.submitGame(action,fields);
   if(task?.then)void task.catch((error:Error)=>{controller.gameError=error.message;controller.emit('game');});
  },
  confirm:(question,control)=>confirmation.ask(question,control),
  backToStory:()=>void returnToStory().catch(fail),
 });
 const attachmentPreview=createAttachmentPreview(doc);
 let mapProgressFrame=0,countdownTick:number|undefined;
 let openAttachment:{resultId:string,hash:string,path:string,branchId:string|null} | null=null;
 const appearance=createLauncherAppearance(host),settings=createLauncherSettings(panel,frame,appearance,syncChatToolVisibility),tracker=createActivityTracker(host.localStorage);
 let disposed=false,composing=false,entryTab='join',busy=0,lobbyNotice='',controller:any,roomId:string|null=null,chatWindow:ReturnType<typeof createChatWindow>|null=null;
 let actionNotice='',chatNotice='',chatComposing=false;
 const inviteReceipt=createActionReceipt(),diagnosticReceipt=createActionReceipt(),writeReceipt=createActionReceipt();
 let actionDraftRevision=0,chatDraftRevision=0;
 const drafts={...adapter.profile(),title:'今晚一起冒险',invite:'',chat:'',action:'',network:'',password:'',joinMode:'short',intro:'',resumePassword:'',roomPasswords:new Map<string,string>()};
 const personaDraft={personas:adapter.personas(),personaId:''};
 Object.assign(drafts,personaDraft);
 let lastTavernPersonaId='';
 let hostChatAvailable=false;
 function syncPersonas(){
  const personas=adapter.personas(),activeId=adapter.activePersonaId(personas);
  const selected=personas.find(p=>p.id===(activeId!==lastTavernPersonaId?activeId:personaDraft.personaId))
   ?? personas.find(p=>p.id===activeId);
  lastTavernPersonaId=activeId;
  const {name,description}=selected??adapter.profile(),personaId=selected?.id??'';
  const changed=personaId!==personaDraft.personaId||name!==drafts.name||description!==drafts.description
   || JSON.stringify(personas)!==JSON.stringify(personaDraft.personas);
  Object.assign(personaDraft,{personas,personaId});
  Object.assign(drafts,personaDraft,{name,description});
  return changed;
 }
 function refreshPersonas(){
  if(disposed||controller?.view||!syncPersonas())return;
  const active=doc.activeElement as HTMLElement|null;
  const picker=active?.closest('.mm-persona-picker');
  const action=picker?active?.dataset.act:undefined;
  render();
  if(picker){
   const next=frame.querySelector('.mm-persona-picker');
   const button=action?[...next?.querySelectorAll<HTMLButtonElement>('button')??[]].find(node=>node.dataset.act===action):undefined;
   (button??next?.querySelector('summary'))?.focus({preventScroll:true});
  }
 }
 const roomIcons=Object.fromEntries((['vision','shadow','split-vision','script-sync','identity'] as const)
  .map(name=>[name,createIcon(doc,name).outerHTML])) as Parameters<typeof createViews>[1];
 const views=createViews(drafts,roomIcons);
 const meters=seatMeters(content);
 const showMeters=()=>!panel.hidden&&!panel.inert&&!doc.hidden;
 // Hidden pages can suspend their animation timeline. Reconcile the live
 // readings on return without replaying a transfer that already finished.
 function reconcileMeters(){
  if(disposed)return;
  if(mapProgressFrame){host.cancelAnimationFrame(mapProgressFrame);mapProgressFrame=0;}
  if(showMeters())meters.update(controller,false);
  else meters.dismissBursts();
 }
 const meterVisibility=new host.MutationObserver(reconcileMeters);
 meterVisibility.observe(panel,{attributes:true,attributeFilter:['hidden','inert']});
 controller=new Controller(host.localStorage,adapter,(_controller,reason)=>{
  if(reason==='map-progress'){
   if(showMeters()&&!mapProgressFrame)mapProgressFrame=host.requestAnimationFrame(()=>{
    mapProgressFrame=0;
    if(disposed||!showMeters())return;
    meters.update(controller);
   });
  }else if(reason==='game')refreshGames();
  else if(reason==='chat')renderTeamChat();
  else render();
 },undefined,host.sessionStorage);
 function refreshMapFromNativeEvent(){
  if(!disposed)controller.scheduleMapRefresh();
 }
 const floorEvents=adapter.onFloorChange(messageId=>{
  controller.scheduleNativeSync(messageId);
  refreshAttachmentRails();
 },refreshMapFromNativeEvent,id=>controller.scheduleNativeSync(id,false));
 const roomCardEvents=adapter.onRoomCardChange(()=>{
  controller.refreshHostChat();
  refreshMapFromNativeEvent();
 },refreshMapFromNativeEvent);
 let roomPage: RoomPage|null=null;
 let archive: RoomArchive|null=null;
 const stopLayer=observeWindowLayer(host,panel);
 const presentation=startLobbyPresentation({
  host,panel,icon:ICON,appearance,
  dismissLayer,resetLayers,
  onChange(){
   if(panel.hidden||panel.inert)inviteReceipt.clear();
   header.refresh(presentation.isActive());floorEvents.connect();roomCardEvents.connect();
   if(presentation.isActive())controller.refreshHostChat();
   render();foreground(!panel.hidden);
  },
  onStop(){controller.close();drafts.password='';drafts.resumePassword='';drafts.roomPasswords.clear();},
  onError:fail,
 });
 function dismissLayer(){
  if(about.back())return true;
  if(confirmation.cancel())return true;
  if(resourceDetail.isOpen()){void resourceDetail.close();return true;}
  if(archive){void closeArchive();return true;}
  const picker=frame.querySelector<HTMLDetailsElement>('.mm-persona-picker[open]');
  if(settings.close())return true;
  if(picker?.contains(doc.activeElement)){
   picker.open=false;picker.querySelector('summary')?.focus({preventScroll:true});return true;
  }
  if(!roomPage)return false;
  void closeRoomPage();
  return true;
 }
 function resetRoomPages(){
  resourceDetail.reset();archive=null;archiveOverlay.reset();roomPage=null;roomOverlay.reset();
 }
 function resetLayers(){
  inviteReceipt.clear();
  about.reset();settings.reset();ceremony.close(false);confirmation.cancel();attachmentPreview.close();resetRoomPages();composing=false;
 }
 function refreshGames(){
  const turn=turnState(controller.view,controller.myId,controller.connected,controller.mode==='host');
  gameRoom.update({
   table:controller.gameView??null,isHost:controller.mode==='host',connected:controller.connected,
   busy:!!controller.gameRequest,rpTurn:turn.canAct,error:controller.gameError||'',currency:controller.view?.rpCurrency??null,
   onlineCount:controller.view?.players.filter(player=>player?.online).length??0,
  });
 }
 async function returnToStory(){
  const room=controller.view;
  if(!room)return;
  if(!actionMounted&&!await controller.returnToLinkedChat())return;
  if(disposed||controller.view?.id!==room.id)return;
  if(!panel.hidden)await presentation.close();
  if(disposed||controller.view?.id!==room.id)return;
  refreshLinkedChat();
  const round=actionPanel.querySelector<HTMLDetailsElement>('.mm-inline-round');
  const summary=round?.querySelector<HTMLElement>('summary');
  if(!round||summary?.getAttribute('aria-disabled')==='true')return;
  const input=actionPanel.querySelector<HTMLTextAreaElement>('[data-field="action"]:enabled');
  if(input){
   openingFolded=false;
   syncOpeningRound();
   round.open=true;
  }
  (input??summary)?.focus({preventScroll:true});
 }
 function foreground(raise=false){if(presentation.canUseTools())chatWindow?.foreground(raise);}
 function syncChatToolVisibility(){
  const canUseTools=presentation.canUseTools()&&!roomPage&&!settings.isOpen();
  if(!canUseTools)chatComposing=false;
  chatWindow?.suspend(!canUseTools);
 }
 function fail(error:any){if(disposed)return;lobbyNotice=error?.message||String(error);render();}
 function failAction(error:any){if(disposed)return;actionNotice=error?.message||String(error);render();}
 function failChat(error:any){if(disposed)return;chatNotice=error?.message||String(error);renderTeamChat();}
 function refreshLinkedChat(){
  const binding=controller?.chatBinding();
  const inLinkedChat=!!binding&&controller.view?.phase!=='ended'&&adapter.matchesChat(binding);
  // Release the native form before any optional floor rendering or synchronization.
  if(!inLinkedChat)composerLock.sync(false);
  if(inLinkedChat&&binding.isolated&&controller.mapSync?.state==='ready'){
   const pending=adapter.syncGuestOpening(binding);
   if(pending)void pending.catch(fail);
  }
  floorEvents.watchMedia(inLinkedChat&&controller?.mode==='host');
  floorDisplay.sync(inLinkedChat&&binding?.isolated?binding:null);
  if(inLinkedChat&&binding.chatRef)adapter.rememberChat(controller.view.id,binding.chatRef);
  const filter=adapter.listFilter();
  if(historyStyle.textContent!==filter)historyStyle.textContent=filter;
  const mounted=composerLock.sync(inLinkedChat,controller?.mode==='host',()=>{
   if(controller.view?.phase==='generating'||controller.view?.operation)return null;
   return adapter.nativeOpeningState(binding);
  });
  const changed=mounted!==actionMounted;
  if(changed&&!mounted)composing=false;
  actionMounted=mounted;
  if(changed&&inLinkedChat)controller.scriptSync.chatChanged();
  if(binding)void controller.syncTranscript();
  refreshAttachmentRails();
  return changed;
 }
 async function showAttachment(resultId:string,index:number){
  const room=controller.view;
  const result=room?.results.find(row=>row.id===resultId);
  const attachment=result?.attachments?.[index];
  if(!attachment)return;
  if(controller.attachments.status(attachment.hash)==='failed'){controller.attachments.retry(attachment.hash);return;}
  const url=await controller.attachments.open(attachment);
  if(!url)throw Error('附件尚未存储成功');
  if(!disposed&&controller.view?.id===room.id&&controller.view.branch?.id===room.branch?.id){
   openAttachment={resultId,hash:attachment.hash,path:attachment.path,branchId:room.branch?.id??null};
   attachmentPreview.open(attachment.path,attachment.type,url);
  }
 }
 function refreshAttachmentRails(){
  const view=controller?.view,binding=controller?.chatBinding();
  const active=new Set<HTMLElement>();
  if(binding&&view?.results.some(row=>row.attachments?.length)&&adapter.matchesChat(binding)){
   const withAttachments=new Map(view.results.filter(row=>row.attachments?.length).map(row=>[row.id,row]));
   for(const {id,floor} of adapter.resultFloors(binding)){
    const result=withAttachments.get(id);
    if(!result?.attachments?.length)continue;
    const message=doc.querySelector<HTMLElement>('#chat .mes[mesid="'+floor+'"] .mes_text');
    if(!message)continue;
    const ready=result.attachments.map(entry=>controller.mode==='host'?'ready':controller.attachments.status(entry.hash));
    let rail=message.nextElementSibling as HTMLElement;
    const signature=JSON.stringify([id,result.attachments.map(entry=>[entry.hash,entry.path,entry.receipts?.sent,entry.receipts?.total]),ready]);
    if(!rail?.classList.contains('mm-lobby-native-attachments')){
     rail=doc.createElement('div');rail.className='mm-lobby-native-attachments';message.after(rail);
    }
    active.add(rail);
    if(rail.dataset.entries===signature)continue;
    rail.dataset.entries=signature;
    rail.replaceChildren(...result.attachments.map((entry,index)=>{
     const control=doc.createElement('button');
     control.type='button';
     control.textContent=(ready[index]==='failed'?'重试 · ':'')+entry.path.split('/').at(-1);
     const state=ready[index]==='failed'?'同步失败，点击重试':ready[index]==='pending'?'同步中':
      entry.receipts?'已送达 '+entry.receipts.sent+'/'+entry.receipts.total:'已同步';
     control.title=state;
     control.setAttribute('aria-label',control.textContent+'，'+state);
     control.disabled=ready[index]==='pending';
     control.addEventListener('click',()=>void showAttachment(id,index).catch(failAction));
     return control;
    }));
   }
  }
  for(const rail of doc.querySelectorAll<HTMLElement>('.mm-lobby-native-attachments'))if(!active.has(rail))rail.remove();
 }
 function canHost(){
  try{adapter.hostChat();return true;}catch{return false;}
 }
 function showRoomPage(page:RoomPage,trigger:HTMLElement){
  if(roomPage)return;
  const anchor=trigger.getBoundingClientRect();
  if(page.kind==='scripts')views.syncCenter.reset();
  roomOverlay.container.classList.toggle('mm-sync-sheet',page.kind==='scripts');
  roomOverlay.container.classList.toggle('mm-room-sheet-inset',page.kind==='scripts'||page.kind==='library');
  roomOverlay.container.classList.toggle('mm-room-library',page.kind==='library');
  inviteReceipt.clear();roomPage=page;lobbyNotice='';render();
  roomOverlay.open(trigger,anchor);
 }
 async function closeRoomPage(){
  const page=roomPage;
  if(page?.kind==='persona'&&page.detail){
   const action='room-persona-detail:'+encodeURIComponent(page.detail);
   delete page.detail;
   render();
   [...roomOverlay.sheet.querySelectorAll<HTMLElement>('[data-act]')].find(node=>node.dataset.act===action)?.focus({preventScroll:true});
   return;
  }
  if(await roomOverlay.close()&&roomPage===page){
   roomPage=null;lobbyNotice='';
   render();
  }
 }
 async function closeArchive(){
  const current=archive;
  if(await archiveOverlay.close()&&archive===current)archive=null;
 }
 roomOverlay.scrim.addEventListener('click',()=>dismissLayer());
 archiveOverlay.scrim.addEventListener('click',()=>dismissLayer());
 function bindInput(node:HTMLElement,onClick:(event:Event)=>void=handleClick,
  onComposition=(active:boolean)=>{composing=active;if(!active)render();}){
  node.addEventListener('input',e=>{
   const target=e.target as HTMLInputElement;
   if(!target.dataset.field)return;
   const rowId=target.closest<HTMLElement>('[data-room-row]')?.dataset.roomRow;
   if(rowId&&target.dataset.field==='resumePassword'){drafts.roomPasswords.set(rowId,target.value);return;}
   drafts[target.dataset.field]=target.value;
   if(target.dataset.field==='chat')chatDraftRevision++;
   if(target.dataset.field==='action'){
    actionDraftRevision++;
    updateActionDraft(node,target.value);
   }
  });
  node.addEventListener('compositionstart',()=>onComposition(true));
  node.addEventListener('compositionend',()=>onComposition(false));
  node.addEventListener('click',onClick);
 }
 let sendingChatRevision:number|undefined;
 async function submitChat(e:Event){
  if(!(e.target as Element).closest('[data-act="chat"]')||disposed||chatComposing||!presentation.isActive())return;
  const room=controller.view,chat=drafts.chat,revision=chatDraftRevision;
  // A second click on this edit is a duplicate. New text has its own receipt.
  if(sendingChatRevision===revision)return;
  sendingChatRevision=revision;
  chatNotice='';
  try{if(await controller.send('chat',{content:chat})===false)return;}
  catch(error){if(controller.view?.id===room?.id)failChat(error);return;}
  finally{if(sendingChatRevision===revision)sendingChatRevision=undefined;}
  if(disposed||controller.view?.id!==room?.id)return;
  if(chatDraftRevision===revision)drafts.chat='';
  renderTeamChat();
 }
 function roomAlerts(){
  const round=actionPanel.querySelector<HTMLDetailsElement>('.mm-inline-round');
  return tracker.update(controller.view,controller.myId,{chatOpen:chatWindow?.isOpen()&&!doc.hidden,actionOpen:actionMounted&&round?.open});
 }
 function renderTeamChat(unread?:number){
  const v=controller.view;
  if(disposed||!v||!chatWindow)return;
  chatWindow.updateStatus({unread:unread??roomAlerts().chatUnread,online:v.players.filter(p=>p?.online).length,
   connected:controller.connected});
  chatWindow.render(v.chat,v.chatEpoch,controller.myId,chatComposing?undefined:drafts.chat,chatNotice||controller.chatError||'');
 }
 function clearOpening(){
  openingRoom='';
  openingMaterial.stop();
 }
 function applyOpeningStyle(){
  const view=controller.view;
  const sealed=!!view&&view.id===openingRoom;
  actionPanel.toggleAttribute('data-opening-cover',sealed);
  actionPanel.toggleAttribute('data-dormant',view?.phase==='lobby'||sealed);
 }
 function syncOpeningRound(){
  const locked=controller.view?.phase==='lobby'||!!openingRoom||actionPanel.hasAttribute('data-opening-impact');
  actionPanel.toggleAttribute('data-round-locked',locked);
  actionPanel.toggleAttribute('data-opening-folded',openingFolded);
  const round=actionPanel.querySelector<HTMLDetailsElement>('.mm-inline-round');
  const summary=round?.querySelector('summary');
  if(!round||!summary)return;
  if(locked){
   round.open=false;
   summary.setAttribute('aria-disabled','true');
   summary.setAttribute('aria-label','展开面板，开局后解锁');
   summary.tabIndex=-1;
  }else{
   summary.removeAttribute('aria-disabled');
   summary.removeAttribute('aria-label');
   summary.removeAttribute('tabindex');
  }
 }
 function settleOpening(room:string,light?:HTMLElement){
  if(openingRoom!==room)return;
  openingRoom='';
  applyOpeningStyle();
  if(light&&actionMounted)openingMaterial.reveal(light,syncOpeningRound);
  else openingMaterial.stop();
  syncOpeningRound();
  foreground();
 }
 function render(){
  if(disposed||!controller)return;
  const v=controller.view;
  if(openAttachment&&(openAttachment.branchId!==(v?.branch?.id??null)||!v?.results.some(row=>
   row.id===openAttachment.resultId&&row.attachments?.some(entry=>entry.hash===openAttachment.hash&&entry.path===openAttachment.path)))){
   attachmentPreview.close();openAttachment=null;
  }
  hostChatAvailable=!v&&entryTab==='create'&&canHost();
  refreshLinkedChat();
  if(!v)syncPersonas();
  const started = v?.id === previousRoom && previousPhase === 'lobby' && v.phase === 'host-action';
  if(previousPhase!==v?.phase||previousRoom!==v?.id){
   actionNotice='';diagnosticReceipt.clear();writeReceipt.clear();
  }
  if(previousRoom&&(previousRoom!==v?.id||v?.phase==='ended')){
   clearOpening();
   ceremony.close(false);
   openingFolded=false;
  }
  if(started){
   openingRoom=v.id;
   openingFolded=true;
  }
  applyOpeningStyle();
  previousRoom=v?.id||'';previousPhase=v?.phase||'';
  if(roomId!==(v?.id||null)){
   inviteReceipt.clear();
   confirmation.cancel();
   attachmentPreview.close();
   const lobbyScroll=content.querySelector('[data-scroll="lobby"]');
   if(lobbyScroll)lobbyScroll.scrollTop=0;
   roomId=v?.id||null;resetRoomPages();composing=false;drafts.action='';drafts.chat='';
   actionDraftRevision++;
   chatDraftRevision++;
   actionNotice='';chatNotice='';chatComposing=false;
   expandedVote=undefined;actionPanel.replaceChildren();
   actionPanel.removeAttribute('data-action-charged');
   actionPanel.removeAttribute('data-action-draining');
   chatWindow?.dispose();chatWindow=null;tracker.update(null,controller.myId);
   gameRoom.reset();
  }
  refreshGames();
  if(v&&presentation.isActive()&&!chatWindow){
   chatWindow=createChatWindow(host,appearance,()=>renderTeamChat(),failChat,panel);
   bindInput(chatWindow.panel,submitChat,active=>{chatComposing=active;if(!active)renderTeamChat();});
  }
  syncChatToolVisibility();
  if(started){
   resetRoomPages();
   void Promise.resolve(panel.hidden?undefined:presentation.close()).then(()=>{
    if(!disposed&&openingRoom===v.id&&controller.view?.id===v.id&&controller.view.phase!=='ended'&&presentation.isActive()){
     if(actionMounted)openingMaterial.prepare();
     ceremony.show({
      focus:()=>actionPanel.isConnected?actionPanel:presentation.origin(),
      target:()=>actionMounted&&actionPanel.isConnected?actionPanel:null,
      settled:light=>settleOpening(v.id,light),
     });
    }else settleOpening(v.id);
   }).catch(error=>{settleOpening(v.id);fail(error);});
  }
  if(v&&chatWindow){
   const turn=turnState(v,controller.myId,controller.connected,controller.mode==='host');
   const alerts=roomAlerts();
   renderTeamChat(alerts.chatUnread);
   actionPanel.toggleAttribute('data-turn',actionMounted&&turn.attention);
   const charged=actionMounted&&turn.canAct&&!busy;
   if(charged||!actionMounted||v.phase==='ended')actionPanel.removeAttribute('data-action-draining');
   else if(actionPanel.hasAttribute('data-action-charged')&&!actionPanel.hasAttribute('data-round-locked')
    &&v.actions.some(entry=>entry.playerId===controller.myId&&!entry.skip)){
    actionPanel.toggleAttribute('data-action-draining',!host.matchMedia('(prefers-reduced-motion: reduce)').matches);
   }
   actionPanel.toggleAttribute('data-action-charged',charged);
   actionPanel.toggleAttribute('data-game-entry',!!v.gameProtocol);
   if(!composing){
    const previousScroll=actionPanel.querySelector<HTMLElement>('.mm-action-feed')?.scrollTop??0;
    const focused=actionPanel.contains(doc.activeElement)?doc.activeElement as HTMLElement:null;
    const action=focused?.dataset.act;
    const summary=focused?.matches('summary')?focused.parentElement?.dataset.detail:undefined;
    const diagnosticButton=controller.mode==='host'&&controller.diagnostics.length?
     button('copy-diagnostic','复制失败诊断',false,'mm-text-button'):'';
    const roundMessage=v.phase==='lobby'||v.phase==='ended'?'':actionNotice||controller.actionError||v.error;
    const feedback=roundMessage?`<div class="mm-action-feedback">${message(roundMessage)}${v.error?diagnosticButton:''}</div>`:'';
    const updated=paintRound(actionPanel,views.action(controller,!!busy,turn,alerts.storyUnread,feedback,v.error?'':diagnosticButton));
    if(!openingFolded&&v.vote?.id&&v.vote.id!==expandedVote)actionPanel.querySelector<HTMLDetailsElement>('.mm-inline-round')!.open=true;
    expandedVote=v.vote?.id;
    diagnosticReceipt.reconcile();
    if(updated&&previousScroll){
     const feed=actionPanel.querySelector<HTMLElement>('.mm-action-feed');
     if(feed)feed.scrollTop=previousScroll;
    }
    if(focused&&!focused.isConnected){
     const next=action?[...actionPanel.querySelectorAll<HTMLElement>('[data-act]')].find(node=>node.dataset.act===action):summary?
      [...actionPanel.querySelectorAll<HTMLElement>('[data-detail]')].find(node=>node.dataset.detail===summary)?.querySelector<HTMLElement>('summary'):null;
     next?.focus({preventScroll:true});
    }
   }
  }
  syncOpeningRound();
  openingMaterial.sync();
  if(composing)return;
  const status=!v?'为下一场故事，集结你的队伍':controller.connected?'联机已建立 · 收起大厅不离开房间':
   controller.waitingForHost?'暂未联系到房主 · 将自动重连':'正在自动重连 · 收起大厅也会继续';
  const body=`<div class="mm-scroll" data-scroll="lobby">${v?views.lobby(controller,!!busy):views.entry(controller,!!busy,entryTab,hostChatAvailable)}
   <p class="mm-lobby-statusline"><span>${status}</span><small>SheepSheep</small></p>
  </div>${roomPage?'':message(lobbyNotice||controller.error)}`;
  const footer=actionDock(button('close','返回',false,'mm-lobby-dock-back'),v?'':views.entryNavigation(entryTab));
  function paintView(surface:HTMLElement,markup:string,fallback?:()=>void){
   const active=surface.contains(doc.activeElement)?doc.activeElement as HTMLElement:null;
   paintRound(surface,markup,surface===content&&v?'.mm-seats':undefined);
   if(surface===content)writeReceipt.reconcile();
   if(active&&!active.isConnected){
    const action=active.dataset.act;
    const next=action&&[...surface.querySelectorAll<HTMLElement>('[data-act]')].find(item=>item.dataset.act===action);
    if(next&&next.matches(':enabled'))next.focus({preventScroll:true});
    else fallback?.();
   }
  }
  paintView(content,body+footer);
  inviteReceipt.reconcile();
  meters.update(controller,showMeters());
  const navigation=content.querySelector<HTMLElement>('.mm-lobby-dock-nav');
  if(navigation!==dockNavigation){
   dockSize.disconnect();
   dockNavigation=navigation;
   if(navigation)dockSize.observe(navigation);
  }
  if(roomPage&&!roomOverlay.isClosing()){
   paintView(roomOverlay.sheet,views.roomSettings(controller,roomPage,!!busy,lobbyNotice||controller.error),roomOverlay.focusTitle);
  }
  if(archive&&!archiveOverlay.isClosing())paintView(archiveOverlay.sheet,views.archive(archive),archiveOverlay.focusTitle);
  if((!v?.startAt||!controller.connected)&&countdownTick!==undefined){host.clearInterval(countdownTick);countdownTick=undefined;}
  if(v?.startAt&&controller.connected&&countdownTick===undefined){
   countdownTick=host.setInterval(()=>{
    const count=content.querySelector('[data-start-countdown]');
    if(count&&controller.view?.startAt)count.textContent=String(startSeconds(controller.view.startAt));
   },200);
  }
 }
 function message(text?:string){return text?`<div class="mm-notice" role="status">${escape(text)}</div>`:'';}
 async function proposeVote(kind:'branch'|'reroll',resultId:string,origin:HTMLElement){
  const view=controller.view,reroll=kind==='reroll';
  const confirmed=await confirmation.ask({
   title:reroll?'发起重 Roll 投票':'发起分支投票',
   description:(reroll?'用原行动重新生成上轮回复。':'从该剧情楼层另存一段对话，再带全队进入分支。')+
    '发起计为一票赞成，60 秒内须获得在线玩家一致同意。',
   confirm:'发起投票',
  },origin);
  const current=controller.view;
  if(!confirmed||disposed||!current||current.id!==view.id||current.branch?.id!==view.branch?.id)return;
  const binding=controller.chatBinding();
  if(!binding||!adapter.matchesChat(binding))return;
  if(!current.branchFloors?.some(target=>target.id===resultId)||reroll&&current.results.at(-1)?.id!==resultId)return;
  await controller.send('propose-vote',{kind,resultId});
 }
 async function handleClick(e:Event){
  if(!disposed&&presentation.isActive()&&meters.click(controller,e.target as Element))return;
  const control=(e.target as Element).closest<HTMLElement>('[data-act]');
  const action=control?.dataset.act;if(!action||disposed||!presentation.isActive())return;
  if(action==='action'&&control.matches(':disabled'))return;
  const room=controller.view?.id;
  const fromAction=actionPanel.contains(control);
  const ask=async (title:string,description:string,confirm:string,danger=false)=>
   await confirmation.ask({title,description,confirm,danger},control)
   &&!disposed&&room===controller.view?.id;
  if(action==='settings'){settings.open();return;}
  if(action==='open:games'){
   if(controller.view?.gameProtocol&&actionPanel.contains(control)){
    refreshGames();
    gameRoom.show(control,()=>actionPanel.querySelector<HTMLElement>('[data-act="open:games"]')?.focus({preventScroll:true}));
   }
   return;
  }
  if(action==='close'){await presentation.back();foreground();return;}
  if(action==='entry:join'||action==='entry:create'){
   const next=action.slice(6);
   if(next===entryTab)return;
   entryTab=next;lobbyNotice='';render();
   const form=frame.querySelector<HTMLElement>('.mm-entry-form');
   if(form)createDialogMotion(form,true).enter();
   frame.querySelector<HTMLElement>(`[data-act="${action}"]`)?.focus({preventScroll:true});
   return;
  }
  if(roomOverlay.isClosing()||archiveOverlay.isClosing())return;
  const syncPage=archive?archiveOverlay:roomPage?.kind==='scripts'?roomOverlay:null;
  if(action.startsWith('sync-resource:')&&syncPage){
   const groups=archive?.groups??controller.inventory??[];
   const bundle=views.syncCenter.resource(action.slice('sync-resource:'.length),groups);
   const id=archive?.id??controller.view?.id;
   const row=controller.library.list().find(row=>row.id===id);
   if(!bundle||!row)return;
   resourceDetail.show(bundle,control,syncPage,async signal=>{
    const card=bundle.bound&&bundle.root.kind==='角色卡';
    const map=card?(bundle.cardMap??await controller.storedMap(row)):null;
    signal.throwIfAborted();
    if(card&&!map)throw Error('还没有收到这张角色卡的完整绑定资源，未导入。');
    await adapter.importPersonalMap(personalImportPlan(id,bundle,map),signal);
   });
   return;
  }
  if(/^sync-(section|group|page):/.test(action)&&syncPage){
   views.syncCenter.navigate(action);
   const area=syncPage.sheet;
   render();
   if(action.startsWith('sync-section:'))area.querySelector<HTMLElement>('.mm-sync-content')!.scrollTop=0;
   const next=[...area.querySelectorAll<HTMLElement>('[data-act]')].find(node=>node.dataset.act===action);
   (next?.matches(':enabled')?next:area.querySelector<HTMLElement>('.mm-sync-item'))?.focus({preventScroll:true});
   if(!host.matchMedia('(prefers-reduced-motion: reduce)').matches){
    const target=area.querySelector(action.startsWith('sync-section:')?'.mm-sync-content':'.mm-sync-inventory');
    target?.animate?.([{opacity:.4,transform:'translateY(5px)'},{opacity:1,transform:'none'}],{duration:180,easing:'ease-out'});
   }
   return;
  }
  if(action==='script-sync-refresh'){controller.scriptSync.refresh();return;}
  if(action==='room-page-close'){await closeRoomPage();return;}
  if(action==='open:library'&&!room){
   showRoomPage({kind:'library'},control);
   void controller.library.load().then(()=>{if(!disposed&&roomPage?.kind==='library')render();},fail);
   return;
  }
  if(action==='open:visibility'||action==='open:scripts'||action==='open:intro'){
   if(!room)return;
   showRoomPage(action==='open:visibility'?{kind:'visibility',selected:controller.view.actionVisibility}:{kind:action==='open:intro'?'intro':'scripts'},control);
   return;
  }
  if(action.startsWith('room-persona-detail:')&&roomPage?.kind==='persona'){
   const id=decodeURIComponent(action.slice('room-persona-detail:'.length));
   if(!roomPage.personas.some(persona=>persona.id===id))return;
   roomPage.detail=id;
   render();
   roomOverlay.sheet.querySelector<HTMLElement>('#mm-room-page-title')?.focus({preventScroll:true});
   return;
  }
  if(action==='room-page-confirm'){
   try{
    if(roomPage?.kind==='persona'){
     const id=roomPage.selected;
     const chosen=adapter.personas().find(persona=>persona.id===id);
     if(!chosen)throw Error('找不到选中的酒馆身份，请重新选择');
     await controller.send('persona',{profile:{name:chosen.name,description:chosen.description}});
    }else if(roomPage?.kind==='visibility'&&roomPage.selected!==controller.view.actionVisibility){
     await controller.setActionMode(roomPage.selected);
    }
    await closeRoomPage();
   }catch(error){fail(error);}
   return;
  }
  if(action==='room-persona-manage'){
   await closeRoomPage();
   await presentation.close();
   if(!doc.querySelector('#PersonaManagement.openDrawer'))doc.querySelector<HTMLElement>('#persona-management-button > .drawer-toggle')?.click();
   return;
  }
  if(action==='hide-action-text'){
   const input=control.closest('.mm-composer')?.querySelector<HTMLTextAreaElement>('[data-field="action"]');
   if(!input)return;
   const {selectionStart:start,selectionEnd:end,value}=input;
   input.focus({preventScroll:true});
   if(start===end){input.setRangeText('~~~~',start,end,'end');input.setSelectionRange(start+2,start+2);}
   else if(!value.slice(start,end).includes('~~')&&value.slice(0,start).split('~~').length%2===1){
    input.setRangeText('~~'+value.slice(start,end)+'~~',start,end,'end');
   }else return;
   input.dispatchEvent(new host.Event('input',{bubbles:true}));
   return;
  }
  if(action==='cancel-connection'){
   if(!controller.view&&(controller.mode==='host'||controller.mode==='guest'))controller.close();
   render();return;
  }
  // No full render, focus change or error dismissal for clipboard-only operations.
  if(action==='copy'||action==='copy-full'){
   const full=action==='copy-full';
   const invitation=()=>full?controller.invite:controller.roomCode||controller.invite;
   const value=invitation();
   const receipt=inviteReceipt.begin(()=>!panel.hidden&&!panel.inert&&room===controller.view?.id&&value===invitation()
    ?content.querySelector<HTMLElement>(`[data-act="${action}"]`):null);
   try{
    await host.navigator.clipboard.writeText(value);
   }catch{
    if(!receipt.target())return;
    if(full)host.prompt('请手动复制完整邀请（不含密码）',value);
    else{
     content.querySelector<HTMLInputElement>('.mm-invite')?.select();
     receipt.show('请手动复制','无法访问剪贴板，请手动复制邀请',true);
    }
    return;
   }
   receipt.show(full?'已复制 · 不含密码':'已复制',full?'完整邀请已复制（不含密码）':'房间邀请已复制');
   return;
  }
  if(action==='copy-diagnostic'&&controller.mode==='host'){
   const record=controller.diagnostics[0];
   const receipt=diagnosticReceipt.begin(()=>record===controller.diagnostics[0]&&room===controller.view?.id
    ?actionPanel.querySelector<HTMLElement>('[data-act="copy-diagnostic"]'):null);
   const report=JSON.stringify({联机大厅:PRODUCT.version,最近失败:controller.diagnostics},null,2);
   try{await host.navigator.clipboard.writeText(report);}
   catch{if(receipt.target())host.prompt('请复制以下诊断发给开发者',report);return;}
   receipt.show('已复制','诊断已复制');
   return;
  }
  const operation=['host','join','restore','resume-guest','start','generate','leave','suspend-host','return-chat'].includes(action)||/^(resume-room|delete-room):/.test(action);if(operation&&busy)return;
  const restorePicker = action.startsWith('select-persona:');
  const restoreControl = ['mode:public','mode:hidden','mode:mixed','persona','return-chat','join-mode:short','join-mode:long'].includes(action);
  if(operation)busy++;
  if(fromAction)actionNotice='';
  else lobbyNotice='';
  try{
   if(action==='library-next'||action==='library-prev'){
    controller.libraryPage=(controller.libraryPage??0)+(action==='library-next'?1:-1);render();return;
   }
   if(action==='library-back'){
    await closeArchive();
    return;
   }
   if(/^(browse-room|resume-room|delete-room):/.test(action)){
    const [kind,id]=action.split(':');
    const row=controller.library.list().find(row=>row.id===id);
    if(!row)throw Error('找不到本地房间');
    if(kind==='browse-room'){
      if(archive||roomPage?.kind!=='library')return;
      const anchor=control.getBoundingClientRect();
      views.syncCenter.reset();
      const current=archive={id,title:row.title,loading:true,groups:[]} as RoomArchive;
      render();
      archiveOverlay.open(control,anchor);
      try{current.groups=await controller.readInventory(id)??[];}
      catch(error){current.error=error instanceof Error?error.message:'无法读取房间资源。';}
      current.loading=false;
      if(archive===current)render();
      return;
    }else if(kind==='resume-room'){
      const password=row.needsPassword?drafts.roomPasswords.get(id)??'':'';
      await controller.resumeRoom(row,password);
      if(drafts.roomPasswords.get(id)===password)drafts.roomPasswords.delete(id);
    }else if(kind==='delete-room'){
      if(await ask('删除本地房间','删除「'+row.title+'」的联机楼层、资源和附件。已导入个人酒馆的副本会保留。','删除',true)){
        render();
        await controller.deleteLocalRoom(row);
        tracker.forget(row.id);
        drafts.roomPasswords.delete(id);
      }
    }
    render();return;
   }
   if(action==='suspend-host'){
    if(!await controller.suspendHost())lobbyNotice='房间已保存并退出。请从酒馆对话列表打开你的单人聊天。';
    return;
   }
   if(action==='room-persona'){
    if(controller.view?.phase==='lobby'){
     const personas=adapter.personas(),self=controller.view.players.find(p=>p?.id===controller.myId);
     const selected=personas.find(p=>p.name===self?.name&&p.description===self?.description)?.id??'';
     showRoomPage({kind:'persona',personas,selected,canManage:!!doc.querySelector('#persona-management-button > .drawer-toggle')},control);
    }
    return;
   }
   if(action.startsWith('room-persona-select:')){
    const id=decodeURIComponent(action.slice('room-persona-select:'.length));
    if(roomPage?.kind==='persona'&&roomPage.personas.some(persona=>persona.id===id))roomPage.selected=id;
    return;
   }
   if(action.startsWith('select-persona:')){
    const id=decodeURIComponent(action.slice(15));
    if(adapter.personas().some(persona=>persona.id===id))personaDraft.personaId=id;
    const picker=control?.closest('details');
    if(picker)picker.open=false;
    return;
   }
   if(action==='join-mode:short'||action==='join-mode:long'){drafts.joinMode=action.slice(10);return;}
   if(action.startsWith('mode:')){
    if(roomPage?.kind==='visibility')roomPage.selected=action.slice(5);
    return;
   }
   if(action==='persona'){syncPersonas();}
   else if(action==='map-confirm'){
    await controller.installRoomMap();
   }
   else if(action==='map-check'){
    if(!await controller.checkRoomAssets()&&controller.mapSync?.state!=='asset-error')
     lobbyNotice='请打开联机对话并启用随包脚本和正则后再准备。';
   }
   else if(action==='map-retry')controller.prepareRoomMap();
   else if(action==='transcript-retry'){controller.transcriptError='';refreshLinkedChat();}
   else if(action==='resume-guest'){
    render();await controller.resumeGuest(drafts.resumePassword);drafts.resumePassword='';
   }
   else if(action==='return-chat'){
    render();
    if(await controller.returnToLinkedChat()){await presentation.close();foreground();}
   }
   else if(['host','join','restore'].includes(action)){
    render();controller.config=drafts.network.trim()?JSON.parse(drafts.network):{};
    if(action==='restore')await controller.host(null,null,true);
    else{
     const selected=personaDraft.personas.find(p=>p.id===personaDraft.personaId);
     if(!selected)throw Error('请先在酒馆笑脸中创建身份，再从列表选择');
     Object.assign(drafts,{name:selected.name,description:selected.description});
     const persona={name:selected.name,description:selected.description};
     if(action==='join')await controller.join(drafts.invite,persona,undefined,{password:drafts.password});
     else await controller.host(persona,drafts.title,false,'public',{
      mode:drafts.joinMode,password:drafts.password,scene:{intro:drafts.intro},
     });
    }
    drafts.password='';
   }
   else if(action.startsWith('lock:')){const seat=Number(action.split(':')[1]);await controller.lock(seat,!controller.view.lockedSeats?.[seat]);}
   else if(action.startsWith('move:'))await controller.send('move',{seat:Number(action.slice(5))});
   else if(action.startsWith('kick:')){
    const seat=Number(action.slice(5)),player=controller.view?.players[seat];
    if(player&&await ask('移出队友',`将「${player.name}」移出房间？开局后的角色与已提交行动会保留。`,'移出',true)
     &&controller.view.players[seat]?.id===player.id)await controller.kick(seat);
   }
   else if(action.startsWith('skip:')){
    const seat=Number(action.slice(5)),round=controller.view.round;
    if(await ask('跳过离线角色','该角色本轮会按跳过行动处理。','跳过',true)&&controller.view.round===round)await controller.skip(seat);
   }
   else if(action==='ready')await controller.send('ready',{ready:!controller.view.players.find(p=>p?.id===controller.myId)?.ready});
   else if(action==='start')await controller.start();
   else if(action==='generate'){render();await controller.generate();}
   else if(action==='cancel')await controller.cancel();
   else if(action==='action'){
    const actionDraft=drafts.action;
    const revision=actionDraftRevision;
    const accepted=await controller.send('action',{content:actionDraft});
    if(accepted!==false&&drafts.action===actionDraft&&room===controller.view?.id&&actionDraftRevision===revision)drafts.action='';
   }
   else if(action.startsWith('reroll:'))await proposeVote('reroll',action.slice(7),control);
   else if(action.startsWith('vote:')&&controller.view?.vote){
    await controller.send('cast-vote',{voteId:controller.view.vote.id,yes:action==='vote:yes'});
   }
   else if(action.startsWith('processor:'))await controller.toggleProcessor(action.slice(10));
   else if(action.startsWith('attachment:')){
    const [,result,index]=action.split(':');
    await showAttachment(result,Number(index));
   }
   else if(action==='leave'){
    if(await ask('离开房间','联机记录和房间资源将保留。主机在线时，可从「我的房间」返回。','离开房间',true))await controller.leave();
   }
   else if(action==='reconnect')await controller.reconnect();
   else if(action.startsWith('takeover:'))controller.requestTakeover(Number(action.slice(9)));
   else if(action.startsWith('approve:'))await controller.approve(Number(action.split(':')[1]));
   else if(action.startsWith('append:')){
    controller.refreshHostChat();
    if(controller.hostChatPaused)throw Error('请返回联机房间绑定的酒馆聊天');
    const index=Number(action.split(':')[1]),r=controller.view.results[index];
    if(await ask('写入酒馆聊天','将这一轮的剧情和你的状态栏写入当前打开的酒馆聊天。','写入')){
     controller.refreshHostChat();
     if(controller.hostChatPaused)throw Error('请返回联机房间绑定的酒馆聊天');
     const receipt=writeReceipt.begin(()=>room===controller.view?.id&&controller.view?.results[index]?.id===r.id
      ?content.querySelector<HTMLElement>(`[data-act="${action}"]`):null);
     await adapter.append(r);
     receipt.show('已写入','已写入当前聊天');
    }
   }
  }catch(error){
   if(fromAction)failAction(error);
   // The controller clears its own connection errors on recovery. Copying one
   // into a second, persistent notice would keep showing it after reconnect.
   else if(error!==controller.retryFailure)fail(error);
  }finally{
   if(operation)busy--;
   render();
   if (restorePicker) frame.querySelector<HTMLElement>('.mm-persona-picker > summary')?.focus({preventScroll:true});
   else if (restoreControl) frame.querySelector<HTMLElement>(`[data-act="${action}"]`)?.focus({preventScroll:true});
  }
 }
bindInput(frame);bindInput(roomOverlay.sheet);bindInput(archiveOverlay.sheet);bindInput(actionPanel);
roomOverlay.sheet.addEventListener('change',event=>{
 const target=event.target as HTMLSelectElement;
 if(!target.dataset.scriptSyncChannel)return;
 try{controller.scriptSync.pair(target.dataset.scriptSyncChannel,target.value);}catch(error){fail(error);}
});
 actionPanel.addEventListener('animationend',event=>{
  if(event.target===actionPanel&&event.animationName==='mm-action-drain')actionPanel.removeAttribute('data-action-draining');
 });
 actionPanel.addEventListener('click',event=>{
  if(actionPanel.hasAttribute('data-round-locked')&&(event.target as Element).closest?.('.mm-inline-round > summary'))event.preventDefault();
 },true);
 actionPanel.addEventListener('toggle',event=>{
  const node=event.target as HTMLDetailsElement;
  if(!node.isConnected)return;
  if(node.matches('.mm-inline-round')&&node.open){
   if(actionPanel.hasAttribute('data-round-locked')){
    node.open=false;
    return;
   }
   if(openingFolded){
    openingFolded=false;
    actionPanel.removeAttribute('data-opening-folded');
   }
  }
  if(node.matches('.mm-inline-round')&&node.open&&actionMounted){
   tracker.update(controller.view,controller.myId,{chatOpen:chatWindow?.isOpen()&&!doc.hidden,actionOpen:true});
   node.querySelector('.mm-story-unread')?.remove();
  }
 },true);
 const resumeConnection=()=>controller.resumeConnection();
 const reflectVisibility=()=>{reconcileMeters();if(!doc.hidden){resumeConnection();if(chatWindow?.isOpen())renderTeamChat();}};
 host.addEventListener('online',resumeConnection);
 doc.addEventListener('visibilitychange',reflectVisibility);
 panel.querySelector('.mm-settings-layer')!.addEventListener('click',handleClick);
 frame.addEventListener('toggle',event=>{
  const details=event.target as HTMLDetailsElement;
  if(details.open&&details.classList.contains('mm-persona-picker'))refreshPersonas();
 },true);
 const onKey=(e:KeyboardEvent)=>{
  if(e.key!=='Escape'||e.isComposing||presentation.isSurface()||panel.hidden||panel.inert||!panel.contains(doc.activeElement))return;
  e.preventDefault();e.stopImmediatePropagation();
  if(!e.repeat)void presentation.back();
 };doc.addEventListener('keydown',onKey,true);
 let releaseTask=Promise.resolve();
 const rounds=Object.freeze({version:1,apiVersion:2,supportsRecipients:true,register:controller.scriptSync.register,
  registerRoundProcessor:controller.processors.register,
  generationContext:adapter.generationContext,
  nativeToolProjection:adapter.nativeToolProjection,
  legacyV1:Object.freeze({apiVersion:1,register:controller.extensions.register})});
 const instance={
  get disposed(){return disposed;},
  get settled(){return releaseTask;},
  get hostPresetTurn(){return controller.hostPresetTurn;},
  afterPresetTurn:(apply:(current:()=>boolean)=>Promise<void>)=>controller.afterPresetTurn(apply),
  trackPresetChange:(task:Promise<unknown>)=>controller.trackPresetChange(task),
  open:presentation.open,
  dispose(){
   if(disposed)return;
   inviteReceipt.clear();diagnosticReceipt.clear();writeReceipt.clear();
   disposed=true;composerLock.dispose();host.clearInterval(presenceTimer);
   window.removeEventListener('pagehide',onPageHide);
   window.removeEventListener('unload',onPageHide);
   doc.removeEventListener('keydown',onKey,true);
   host.removeEventListener('online',resumeConnection);
   doc.removeEventListener('visibilitychange',reflectVisibility);
   meterVisibility.disconnect();
   if(mapProgressFrame)host.cancelAnimationFrame(mapProgressFrame);
   if(countdownTick!==undefined)host.clearInterval(countdownTick);
   dockSize.disconnect();historyStyle.remove();floorDisplay.close();gameRoom.dispose();confirmation.dispose();resetRoomPages();
   attachmentPreview.dispose();floorEvents.disconnect();roomCardEvents.disconnect();controller.extensions.dispose();controller.scriptSync.dispose();
   controller.close();
   if(host.MieMieMultiplayerLobby===rounds)delete host.MieMieMultiplayerLobby;
   chatWindow?.dispose();chatWindow=null;clearOpening();ceremony.dispose();about.dispose();settings.dispose();header.dispose();
   const clear=()=>{if(host[key]===instance)delete host[key];};
   releaseTask=presentation.dispose().then(clear,error=>{clear();fail(error);});
   stopLayer();panel.remove();css.remove();
  },
 };
 const presenceTimer=host.setInterval(()=>{
  if(disposed||panel.hidden||doc.hidden||controller.view||roomPage?.kind!=='library'||archive||busy)return;
  const rows=controller.library.list();
  for(const el of roomOverlay.sheet.querySelectorAll<HTMLElement>('[data-room-row]')){
    const row=rows.find(row=>row.id===el.dataset.roomRow);
    const last=row&&controller.presence.get(row.id);
    if(row?.role==='guest'&&!row.ended&&!last?.pending&&Date.now()-(last?.at??0)>10000)void controller.probeRoom(row);
  }
 },1500);
 const onPageHide=()=>instance.dispose();
 host[key]=instance;
 host.MieMieMultiplayerLobby=rounds;
 host.dispatchEvent(new host.CustomEvent('miemie:lobby:ready',{detail:rounds}));
 window.addEventListener('pagehide',onPageHide,{once:true});
 window.addEventListener('unload',onPageHide,{once:true});
 render();
 void controller.library.load().then(()=>{if(!disposed)render();},fail);
}
