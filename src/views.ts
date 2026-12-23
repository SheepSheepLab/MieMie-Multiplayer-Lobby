import {createSyncCenter} from './sync-center';
import {actionDock} from './action-dock';
import {sendIcon,toolIcon} from './tool-window';
import {sceneFields} from './room.mjs';
import {maskActionSegments,ownHiddenActionText,parseActionSegments} from './action-segments.mjs';
export const escape=(s:unknown)=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export const button=(action:string,label:string,disabled=false,kind='')=>`<button type="button" data-act="${escape(action)}" class="${kind}" ${disabled?'disabled':''}>${label}</button>`;
const gameRoomButton=()=>`<button type="button" class="mm-game-entry" data-act="open:games" aria-haspopup="dialog">
 <span class="mm-game-entry-mark" aria-hidden="true"></span>游戏室</button>`;
export const phaseName={lobby:'队伍集结','host-action':'房主行动',actions:'队友行动',ready:'等待自动生成',generating:'剧情生成中',error:'等待重试',ended:'已结束'};
const actionModeNames={public:'公开行动',hidden:'暗行动',mixed:'混合行动'};
const actionModeDetails={public:'协同冒险',hidden:'隐秘博弈',mixed:'按段落选择可见性'};
export const startSeconds=(at:number)=>Math.max(0,Math.ceil((at-Date.now())/1000));
const retryLabels:Record<string,string>={signaling:'联系房主',connecting:'建立连接',relay:'中继连接',seating:'恢复席位',waiting:'等候房主'};
function renderActionParts(parts:{text?:string,hidden?:boolean,length?:number,encoded?:string}[]){
 return parts.map(part=>part.length!==undefined&&!part.encoded
  ?`<span class="mm-action-mask" aria-label="已隐藏 ${part.length} 字" data-mask-length="${part.length}">${'█'.repeat(part.length)}</span>`
  :part.hidden?`<span class="mm-action-own-secret">${escape(ownHiddenActionText(part))}</span>`:escape(part.text)).join('');
}
function actionText(action:any){
 return action.submitted?'暗行动已锁定':action.segments?renderActionParts(action.segments):escape(action.content);
}
// An action's permission belongs to the round. Its content belongs to the
// draft. Parse mixed text once for both the button and the party preview.
function actionDraftState(text:string,mixed:boolean){
 if(!mixed)return {ready:/\S/.test(text),preview:''};
 let parts;
 try{parts=parseActionSegments(text);}
 catch{return {ready:false,preview:'请用成对的 ~~ 标记隐藏段落'};}
 return {ready:parts.some(part=>/\S/.test(part.text)),
  preview:renderActionParts(maskActionSegments(parts))||'队友视角预览'};
}
export function updateActionDraft(panel:HTMLElement,text:string){
 const send=panel.querySelector<HTMLButtonElement>('.mm-action-send');
 if(!send)return;
 const preview=panel.querySelector('[data-action-preview]');
 const state=actionDraftState(text,!!preview);
 const disabled=!send.hasAttribute('data-can-submit')||!state.ready;
 if(send.disabled!==disabled)send.disabled=disabled;
 if(preview)preview.innerHTML=state.preview;
}
type PersonaChoice={id:string,name:string,description:string};
export type RoomPage =
 | {kind:'visibility',selected:string}
 | {kind:'scripts'|'intro'|'library'}
 | {kind:'persona',selected:string,personas:PersonaChoice[],canManage:boolean,detail?:string};
export type RoomArchive={id:string,title:string,groups:any[],loading:boolean,error?:string};

export function createViews(drafts:any,icons:Record<'vision'|'shadow'|'split-vision'|'script-sync'|'identity',string>){
 const emblem=(icon:keyof typeof icons)=>`<span class="mm-crest-icon" aria-hidden="true">${icons[icon]}</span>`;
 // The HTML parser consumes one newline directly after the opening textarea tag.
 const input=(name:string,placeholder:string,area=false,preserveLeadingNewline=false,value=drafts[name])=>area?
  `<textarea data-field="${name}" aria-label="${name==='action'?'本轮行动':escape(placeholder)}" placeholder="${escape(placeholder)}">${preserveLeadingNewline?'\n':''}${escape(drafts[name])}</textarea>`:`<input data-field="${name}" aria-label="${placeholder}" value="${escape(value)}" placeholder="${placeholder}" ${['password','resumePassword'].includes(name)?'type="password" autocomplete="off"':''}>`;
 const cancelConnection=(c:any)=>!c.closed&&!c.view&&(c.mode==='host'||c.mode==='guest')?
  button('cancel-connection','取消连接',false,'mm-text-button'):'';
 const syncCenter=createSyncCenter(escape,button);
 function archive({title,groups,loading,error}:RoomArchive){
  return syncCenter.render({title,groups,live:false,status:loading?'正在读取':error?'读取失败':'本机存档',
   tone:error?'error':'idle',busy:loading,error})+
   actionDock(button('library-back','返回我的房间',false,'mm-lobby-dock-back'));
 }
 function library(c:any,busy:boolean,notice:string){
  const rows=c.library.list();
  const pageSize=6, pages=Math.ceil(rows.length/pageSize);
  const page=c.libraryPage=Math.max(0,Math.min(c.libraryPage??0,pages-1));
  return `<header class="mm-library-head"><div><h2 id="mm-room-page-title" tabindex="-1">我的房间</h2><p>保存在这套酒馆的联机记录</p></div>
    <span class="mm-library-count">${rows.length} 个房间</span></header>
   <div class="mm-scroll mm-room-page mm-library-page" data-scroll="room-library">
   ${notice?`<p class="mm-sheet-notice" role="status">${escape(notice)}</p>`:''}
   ${cancelConnection(c)}
   ${rows.length?`<ul class="mm-library-rooms">${rows.slice(page*pageSize,(page+1)*pageSize).map(row=>{
    const host=row.role==='host',status=c.presence.get(row.id);
    const online=status?.state==='online'&&Date.now()-status.at<20000;
    const offline=status?.state==='offline'&&Date.now()-status.at<20000;
    const label=row.ended?'已结束':host?'可主持':online?'主机在线':offline?'主机离线':status?.pending?'检测中':'主机状态未知';
    return `<li class="mm-library-room" data-room-row="${escape(row.id)}">
      <div class="mm-library-identity"><span class="mm-library-emblem" aria-hidden="true">${icons['script-sync']}</span><div>
       <h3>${escape(row.title||'未命名房间')}</h3><div class="mm-library-meta"><span>${host?'主机':'联机者'}</span>
        <span data-available="${!row.ended&&(host||online)}">${label}</span></div></div></div>
      ${!host&&row.needsPassword&&!offline?input('resumePassword','输入原房间密码',false,false,drafts.roomPasswords?.get(row.id)??''):''}
      <div class="mm-library-actions">${button('resume-room:'+row.id,'返回房间',busy||row.ended||!host&&offline,'primary')}${button('browse-room:'+row.id,'查看房间资源',false)}${button('delete-room:'+row.id,'删除本地房间',busy,'mm-text-button')}</div></li>`;
   }).join('')}</ul>`:'<p class="mm-sync-empty">暂无房间记录。</p>'}
   ${pages>1?`<div class="mm-sync-pagination">${button('library-prev','上一页',page===0)}<span>${page+1} / ${pages}</span>${button('library-next','下一页',page+1===pages)}</div>`:''}</div>
   ${actionDock(button('room-page-close','返回大厅',false,'mm-lobby-dock-back'))}`;
 }
 function entryNavigation(current:string){
  return `<nav class="mm-lobby-dock-nav" aria-label="联机方式" data-scroll="lobby-dock">
   <button type="button" data-act="entry:join" aria-pressed="${current==='join'}">加入队伍</button>
   <button type="button" data-act="entry:create" aria-pressed="${current==='create'}">创建房间</button>
  </nav>`;
 }
 function entry(c:any,busy:boolean,entryTab:string,canHost:boolean){
 const guestResume=c.guestResume.get(),hostResume=c.getHostResume();
 const roomCount=c.library.list().length;
 return `
 <div class="mm-entry-hero"><div class="mm-crest" aria-hidden="true"><span>咩</span></div><div class="mm-eyebrow">MIEMIE · MULTIPLAYER ROLEPLAY</div><h1>集结，进入你的故事</h1><p>2—4 位玩家 · 同一个世界 · 各自的命运</p></div>
 ${button('open:library',`${emblem('script-sync')}<span>我的房间</span><small>${roomCount} 个房间</small><i class="mm-sync-chevron" aria-hidden="true"></i>`,false,'mm-library-entry')}
 ${!roomCount&&(guestResume||hostResume)?`<section class="mm-resume" aria-label="继续上次联机">
  ${guestResume?`<div><strong>继续作为来宾</strong>${guestResume.needsPassword?input('resumePassword','输入原房间密码'):''}${button('resume-guest','重新加入原房间',busy)}</div>`:''}
  ${hostResume?`<div><strong>${escape(hostResume.title)} · 第 ${escape(hostResume.round)} 回合</strong>${button('restore','恢复房主存档',busy)}</div>`:''}
 </section>`:''}
 <div class="mm-entry-form"><div class="mm-section-label"><span>01</span> 你的身份 ${button('persona','刷新身份列表',busy,'mm-text-button')}</div><div class="mm-profile-row"><span class="mm-profile-seal">${escape(drafts.name.slice(0,1)||'咩')}</span><details data-detail="persona-picker" class="mm-persona-picker"><summary aria-label="选择酒馆身份">${escape(drafts.personaId?drafts.name:'请选择酒馆笑脸中的身份')}<span>⌄</span></summary><div class="mm-persona-options">${(drafts.personas||[]).map(p=>button('select-persona:'+encodeURIComponent(p.id),escape(p.name),false,p.id===drafts.personaId?'selected':'')).join('')||'<p>暂无身份，请先在酒馆笑脸中创建。</p>'}</div></details></div><details data-detail="persona" class="mm-persona-details"><summary>角色身份描述 <span>队友可见</span></summary><p>${escape(drafts.personaId?drafts.description:'请在酒馆笑脸中维护身份资料，在此选择使用。')}</p></details>
 <div class="mm-section-label"><span>02</span> ${entryTab==='join'?'寻找你的队伍':'房间规则'}</div>
 ${entryTab==='join'?`
  <div class="mm-form-columns mm-join-fields">
   <label>房间号${input('invite','输入房间号或完整邀请')}</label>
   <label>密码 · 选填${input('password','无密码可留空')}</label>
  </div>
  ${button('join',busy?'正在连接…':'加入队伍',busy,'primary mm-wide')}
  ${cancelConnection(c)}
  <p class="mm-fine-print">进房自动入座，同步后直接打开房间对话。重连回到原席位。</p>
  ${takeoverSeats(c,busy)}`:
 `<div class="mm-form-columns mm-create-fields">
   <label>房间名称${input('title','为这次冒险命名')}</label>
   <label>入房密码 · 选填${input('password','无密码可留空')}</label>
  </div><label class="mm-intro-field">房间介绍 · 选填<textarea data-field="intro" aria-label="房间介绍" placeholder="队友入房后可看到">${escape(drafts.intro)}</textarea></label>${button('host',busy?'正在创建…':'创建房间',busy||!canHost,'primary mm-wide')}${cancelConnection(c)}${!canHost?'<p class="mm-fine-print" role="status">请先在酒馆打开单个角色的聊天。</p>':''}<p class="mm-fine-print">席位数量在房间内设置。</p>`}
 <details data-detail="network" class="mm-network"><summary>高级连接设置</summary><div class="mm-network-options" role="group" aria-label="加入方式">${(['short','long'] as const).map(mode=>`<button type="button" data-act="join-mode:${mode}" aria-pressed="${drafts.joinMode===mode}">${mode==='short'?'6 位房间号 + 可选密码':'兼容旧版长邀请码'}</button>`).join('')}</div><p>默认尝试直连。房主和来宾可在这里粘贴 TURN 服务的连线配置，遇到网络限制时会自动尝试中继。</p>${input('network','网络配置 JSON',true)}</details></div>`;}
 function takeoverSeats(c:any,busy:boolean){
  if(c.mode!=='guest'||!c.connection?.open||c.view||['lobby','generating','ended'].includes(c.seatPhase))return '';
  if(!c.seatPhase&&!c.error?.includes('剧情已经开始'))return '';
  const offline=c.seats.filter((seat,index)=>index>0&&seat?.online===false&&!seat.locked);
  if(!offline.length)return '';
  return `<section class="mm-takeover" aria-label="离线角色"><h3>接管离线角色</h3>
   <p>由房主批准后入座。</p>
   ${offline.map(seat=>button('takeover:'+seat.seat,`${escape(seat.name)} · user${seat.seat}`,busy)).join('')}
  </section>`;
 }
 function seats(c:any,busy:boolean){
  const v=c.view,isHost=c.mode==='host',waiting=v.phase==='lobby';
  return v.players.map((p,n)=>{
   const locked=v.lockedSeats?.[n],mine=p?.id===c.myId,ready=Boolean(!locked&&p?.ready&&p.online);
   let control='';
   if(n>0&&isHost&&p&&!locked)control=button('kick:'+n,'移出');
   if(n>0&&isHost&&(!p||!waiting&&!p.online)){
    control+=button('lock:'+n,locked?'解锁':'锁位',waiting&&!locked&&v.capacity<=2,p&&!locked?'':'mm-seat-hit');
   }else if(n>0&&!isHost&&waiting&&!p&&!locked){
    control=button('move:'+n,'换到此位',busy||!c.connected,'mm-seat-hit');
   }
   const name=locked?'席位锁定':p?p.name:'等待队友';
   const identity=`<span class="mm-avatar-stage"><span class="mm-avatar">${locked?'×':p?escape(Array.from(p.name)[0]):'＋'}${ready?'<span class="mm-ready-sparks" aria-hidden="true"><i></i><i></i><i></i></span>':''}</span></span>
    <strong title="${escape(name)}">${escape(name)}</strong>`;
   const key=escape(JSON.stringify([v.id,p?.id,name,locked,ready,p?.online,mine,waiting,control]));
   return `<article data-seat-key="${key}" data-seat="${n}" class="mm-seat ${p?'occupied':''} ${locked?'locked':''} ${mine?'mine':''} ${ready?'mm-seat-ready':''}">
    <div class="mm-banner-top">${n===0?'HOST':'USER '+n}</div>
    <div class="mm-seat-line"></div>
    ${p&&mine&&waiting?button('room-persona',`${identity}<small class="mm-seat-edit-label">更换身份</small>`,busy||!c.connected,'mm-seat-identity mm-seat-persona'):`<div class="mm-seat-identity">${identity}</div>`}
    <small>${p?'user'+n:locked?'暂不开放':'空闲席位'}</small>
    <div class="mm-seat-status mm-seat-normal ${ready?'ready':''}">${locked?(p?'已锁定 · 角色保留':'LOCKED'):p?!p.online?'离线 · 角色保留':p.ready?'◆ 已准备':'◇ 待准备':'OPEN'}</div>
    ${n===0?'<div class="mm-seat-status is-host-tx">◈ 分发资源中</div>':p?'<button type="button" class="mm-seat-status" data-inspect title="查看同步明细"></button>':''}
    ${control?`<div class="mm-seat-tools">${control}</div>`:''}
   </article>`;
  }).join('');
 }

 function roomMap(c:any){
  const sync=c.mapSync;
  if(c.mode==='host')return '';
  if(!c.view.map)return '';
  if(sync?.state==='ready'&&c.mapChat?.isolated)return button('open:scripts','房间资源',false,'mm-text-button');
  if(sync?.state==='ready')return '<p class="mm-fine-print">地图已同步 · 联机对话已打开</p>';
  const action=(copy:string,action:string,title:string)=>
   '<div class="mm-session-pause mm-guest-action-bar" role="status"><div>'+copy+'</div>'+button(action,title)+'</div>';
  if(sync?.state==='enable-assets')return action('联机对话已打开，请在酒馆启用随包脚本与正则。','map-check','检查启用状态');
  if(sync?.state==='asset-error')return action(escape(sync.error),'map-check','重试刷新');
  if(sync?.state==='error')return action(escape(sync.error),'map-retry','重新同步地图');
  if(sync?.state==='confirm'){
   const assets=sync.assets;
   const summary=[
    sync.map.books.length&&sync.map.books.length+' 本世界书',
    assets.globalRegexCount&&assets.globalRegexCount+' 条全局正则',
    assets.regexCount&&assets.regexCount+' 条角色正则',
    assets.preset&&'预设「'+escape(assets.preset)+'」'+(assets.presetRegexes?'（'+assets.presetRegexes+' 条预设正则）':''),
   ].filter(Boolean).join(' · ');
   const scripts=assets.scripts.length?'<div>随包脚本 · '+assets.scripts.map(escape).join('、')+'</div>':'';
   return action('<strong>已收到「'+escape(sync.map.card.data.name)+'」的角色卡</strong>'+
    (summary?'<div>'+summary+'</div>':'')+scripts+
    '<small>此连接未隔离房间资源，随包脚本或正则可能在你的酒馆运行。请先核对来源。</small>','map-confirm','确认启用');
  }
  // Transfers live in the seat. Only actionable states need a separate bar.
  return '';
 }
 function linkedChat(c:any,busy:boolean){

  const chat=c.linkedHostChat();
  const away=chat&&(c.mode==='host'?c.view.hostChatPaused:!c.adapter.matchesChat(c.chatBinding()));
  const shortcut=(page:string,icon:keyof typeof icons,title:string,summary:string)=>button('open:'+page,
   `${emblem(icon)}<span class="mm-room-entry-title">${title}</span><span class="mm-room-entry-summary">${summary}</span>`,false,'mm-room-entry');
  return `<section class="mm-linked-chat${away?' away':''}" aria-label="联机对话">
   <div class="mm-linked-chat-main">
    <div class="mm-linked-chat-icon">${toolIcon('chat')}</div>
    <div class="mm-linked-chat-copy"><span class="mm-eyebrow">联机对话</span>
     ${chat? `<strong title="${escape(chat.character||'')}">${escape(chat.character||'房主绑定的对话')}</strong>
      <small title="${escape(chat.name)}">${escape(chat.name)}</small>
      <div class="mm-linked-chat-state"><span class="mm-linked-chat-status" role="status">${away?'已切离':'当前已打开'}</span>
       ${away&&chat.canReturn?button('return-chat',busy?'正在返回…':'返回联机对话',busy,'mm-text-button mm-linked-chat-return'):away?'<span class="mm-linked-chat-hint">请在酒馆找回原对话</span>':''}
      </div>` : '<strong>等待打开</strong>'}
    </div>
   </div>
   <div class="mm-room-entries" role="group" aria-label="房间设置">
    ${shortcut('visibility','vision','行动可见性',actionModeNames[c.view.actionVisibility]||actionModeNames.public)}
    ${shortcut('scripts','script-sync','同步中心','房间资源与脚本同步')}
   </div>
  </section>`;
 }
 function roomPersonaPicker(c:any,page:Extract<RoomPage,{kind:'persona'}>){
  const self=c.view.players.find(p=>p?.id===c.myId);
  const options=page.personas.map(p=>{
   const active=p.name.trim()===self?.name&&p.description.trim()===self?.description;
   const id=encodeURIComponent(p.id);
   return `<div class="mm-identity-row" data-selected="${page.selected===p.id}">
    <button type="button" data-act="room-persona-select:${id}" aria-pressed="${page.selected===p.id}" class="mm-identity-item">
     <span class="mm-identity-seal" aria-hidden="true">${escape(Array.from(p.name.trim())[0]||'·')}</span>
     <span class="mm-identity-name">${escape(p.name)}</span>${active?'<span class="mm-identity-current">当前身份</span>':''}
    </button>
    <button type="button" data-act="room-persona-detail:${id}" aria-label="查看 ${escape(p.name)} 的身份描述" title="查看身份描述" class="mm-identity-info"><span aria-hidden="true">i</span></button>
   </div>`;
  }).join('');
  return `${self?.ready?'<p class="mm-fine-print mm-room-choice-note">确认不同身份后会取消本次准备。</p>':''}
   <div class="mm-room-persona-options" role="group" aria-label="酒馆身份">${options||'<p class="mm-fine-print">请先在酒馆创建身份。</p>'}</div>`;
 }
 function actionModeSettings(c:any,busy:boolean,selection:string){
  const view=c.view, editable=c.mode==='host'&&view.phase==='lobby';
  const options=[['public','vision','共享所有行动'],['hidden','shadow','队友只看到已提交'],['mixed','split-vision','逐段选择可见性']] as const;
  return `<div class="mm-action-mode-settings" role="group" aria-label="选择行动可见性">${options.map(([mode,icon,hint])=>{
    const selected=(editable?selection:view.actionVisibility)===mode;
    return `<button type="button" data-act="mode:${mode}" aria-pressed="${selected}" class="${selected?'selected':''}" ${busy||!editable?'disabled':''}>
     ${emblem(icon)}<strong>${actionModeNames[mode]}</strong><small>${hint}</small></button>`;
   }).join('')}</div>
   ${!editable?`<p class="mm-fine-print mm-room-choice-note">${view.phase==='lobby'?'由房主选择行动模式。':'本局行动模式已锁定。'}</p>`:''}`;
 }
 function roomIntro(scene:any){
  return sceneFields.flatMap(([key,label])=>scene?.[key]?[key==='intro'?scene[key]:label+'\n'+scene[key]]:[]).join('\n\n');
 }
 function introPreview(intro:string){
  return `<aside class="mm-room-intro">
   <span class="mm-eyebrow">房间介绍</span><p>${escape(intro)}</p>
   ${button('open:intro','查看详情',false,'mm-text-button')}
  </aside>`;
 }
 function lobby(c:any,busy:boolean){const v=c.view,isHost=c.mode==='host',me=v.players.find(p=>p?.id===c.myId),players=v.players.filter(Boolean),ready=players.filter(p=>p.ready&&p.online).length;
  const intro=roomIntro(v.scene);
  const progress=!isHost&&!c.connected&&retryLabels[c.retryStage];
  return `
 <div class="mm-roomhead">
  <div><span class="mm-eyebrow">${actionModeNames[v.actionVisibility]||'公开行动'} · ${actionModeDetails[v.actionVisibility]||'协同冒险'}</span><h1>${escape(v.title)}</h1></div>
  <span class="mm-live ${c.connected?'':'offline'}">${c.connected?'● 已连接':'○ '+(progress||'重连中')}</span>
 </div>
 ${linkedChat(c,busy)}
 ${manualWrites(c)}
 ${!isHost&&v.hostChatPaused?'<p class="mm-session-pause" role="status">房主暂时切换了聊天，房间和已提交的行动保留。</p>':''}
 ${roomMap(c)}
 ${c.transcriptError?'<p class="mm-session-pause" role="status">联机对话写入失败。'+button('transcript-retry','重试写入',false,'mm-text-button')+'</p>':''}
 <div class="mm-room-meta"><span>${phaseName[v.phase]} · 第 ${v.round} 回合</span><span>${players.length} / ${v.capacity||4} 席</span></div>
 <div class="mm-seats">${seats(c,busy)}</div>
 <div data-inspector-slot></div>
 ${intro?introPreview(intro):''}
 ${isHost?`<div class="mm-invitation">
  <div><span class="mm-eyebrow">${c.roomCode?'房间邀请码':'完整邀请'}${c.key?.password?' · 需密码':''}</span>
   <div class="mm-invite-code"><input class="mm-invite${c.roomCode?'':' mm-invite-long'}" type="text" readonly aria-label="${c.roomCode?'房间邀请码':'完整邀请'}" value="${escape(c.roomCode||c.invite)}">
    ${button('copy','<svg viewBox="0 0 18 18" fill="none" aria-hidden="true"><rect x="6" y="6" width="9" height="9" rx="1.5"/><path d="M4 12H3V3h9v1"/></svg><span>复制</span>',false,'mm-invite-copy')}
   </div></div>
  ${c.roomCode?button('copy-full','完整邀请',false,'mm-text-button mm-invite-full'):''}
 </div>`:''}
 ${v.phase==='lobby'?`<div class="mm-launch-match"><p><span class="mm-ready-count">${ready} / ${players.length}</span> 已准备 · 至少 2 人开始</p>${v.startAt&&c.connected?`<div class="mm-start-countdown" role="timer" aria-label="开局倒计时"><span>自动开始</span><strong data-start-countdown>${startSeconds(v.startAt)}</strong><span>秒</span></div>`:''}<div class="mm-row">${button('ready',me?.ready?'取消准备':'准备就绪',(!c.connected||(!isHost&&!!v.map&&c.mapSync?.state!=='ready')),'mm-ready-button')}${isHost?button('start',v.startAt?'立即开始':'开始故事',busy||v.hostChatPaused||v.mapsReady===false||players.length<2||ready!==players.length,'primary'):''}</div></div>`:`<div class="mm-in-session"><span class="mm-eyebrow">SESSION IN PROGRESS</span><h3>故事已经开始</h3><p>打开联机对话后，可在酒馆输入区提交行动。</p></div>`}
 ${isHost?c.pending.map((p,i)=>`<div class="mm-message">有人申请接管 user${p.seat}${button('approve:'+i,'批准接管')}</div>`).join(''):''}
 <div class="mm-room-exit">
  <span>${v.phase==='lobby'?(isHost?'点击空位锁定或解锁':'点击空位可换位，换位后请重新准备'):'角色与剧情由房主同步'}</span>
  <div class="mm-room-exit-actions">
   ${progress?`<span class="mm-reconnect-progress" role="status">${progress}…</span>`:!isHost&&!c.connected?button('reconnect','立即重连'):''}
   ${button(isHost?'suspend-host':'leave','离开房间',busy)}
  </div>
 </div>`;}
 function scriptSync(c:any,full=false){
  const {scripts=[],processors=[]}=c.view;
  if(!scripts.length&&!processors.length)return full?'<p class="mm-fine-print">当前房间没有启用的脚本。</p>':'';
  const states={idle:'本回合未开始',waiting:'等待前序脚本',running:'进行中',done:'本回合结束',failed:'处理失败'};
  const scopes={character:'角色卡',preset:'预设',global:'全局'};
  const rows=`
   ${(full?[]:scripts).map(s=>`<p><strong>${escape(s.name)}</strong><small>${scopes[s.scope]} · ${s.scope==='global'?'各端本地运行':c.mode==='host'?(c.view.mapsReady?'已同步':'等待同步'):(c.mapSync?.state==='ready'?'已同步':'同步中')}</small></p>`).join('')}
   ${processors.length?'<h3>同步前需等待</h3>':''}${processors.map(p=>`<p><strong>${escape(p.name)}</strong><small>${!p.enabled?'本房间已停用':!p.available?'脚本自动处理未启用':states[p.state]}</small>${c.mode==='host'?button('processor:'+p.id,p.enabled?'停用':'启用',c.view.phase==='generating','mm-text-button'):''}</p>`).join('')}`;
  return full?`<div class="mm-script-sync mm-script-list">${rows}</div>`:
   `<details class="mm-history mm-script-sync" data-detail="scripts"><summary>脚本同步 <small>${scripts.length} 个已启用</small></summary>${rows}</details>`;
 }
 function roomSettings(c:any,page:RoomPage,busy:boolean,notice:string){
  if(page.kind==='library')return library(c,busy,notice);
  if(page.kind==='scripts'){
   const waiting=c.mode!=='host'&&['waiting','downloading','checking','verifying','installing','refreshing-assets'].includes(c.mapSync?.state);
   const mapError=c.mapSync?.state?.endsWith('error');
   const status=!c.connected?'房间未连接':waiting?'正在同步资源':mapError?'资源同步失败':
    c.mode==='host'?'房主资源':c.mapSync?.state==='ready'?'资源已同步':'等待房间资源';
   const directory=c.scriptSync.status().directory;
   const body=syncCenter.render({title:c.view.title,groups:c.inventory??[],live:true,status,
    tone:mapError?'error':c.connected&&!waiting?'live':'idle',busy:waiting,
    scriptCount:directory.length+(c.view.processors?.length??0)+(c.view.extensions?.length??0),
    scriptMarkup:()=>`<div class="mm-sync-script-deck">${scriptChannels(c,directory)}${scriptSync(c,true)}${extensionSync(c)}</div>`});
   return `${body}
    ${notice?'<p class="mm-sheet-notice" role="status">'+escape(notice)+'</p>':''}
    ${actionDock(button('room-page-close','返回房间',false,'mm-lobby-dock-back'))}`;
  }
  const detail=page.kind==='persona'?page.personas.find(persona=>persona.id===page.detail):null;
  const title=page.kind==='visibility'?'行动可见性':page.kind==='intro'?'房间介绍':detail?'身份描述':'更换身份';
  const icon=page.kind==='visibility'?'vision':'identity';
  const editable=page.kind==='persona'?!detail&&page.personas.length>0:page.kind==='visibility'&&c.mode==='host'&&c.view.phase==='lobby';
  const body=page.kind==='persona'?detail
   ? `<div class="mm-room-description"><h3>${escape(detail.name)}</h3><p>${escape(detail.description||'此身份暂无描述。')}</p></div>`
   : roomPersonaPicker(c,page): page.kind==='visibility'?actionModeSettings(c,busy,page.selected)
   :`<div class="mm-room-description"><p>${escape(roomIntro(c.view.scene))}</p></div>`;
  return `<div class="mm-room-sheet-head${page.kind==='visibility'?'':' mm-room-compact-head'}">
    ${emblem(icon)}<h2 id="mm-room-page-title" tabindex="-1">${title}</h2>
   </div>
   <div class="mm-scroll mm-room-page" data-scroll="room-settings">${body}</div>
   ${notice?`<p class="mm-sheet-notice" role="status">${escape(notice)}</p>`:''}
   ${actionDock(
    (page.kind==='persona'&&!detail&&page.canManage?button('room-persona-manage','管理酒馆身份'):'')+
    button(editable?'room-page-confirm':'room-page-close',editable?'确认':detail?'返回身份列表':'返回房间',editable&&(busy||page.kind==='persona'&&!page.selected),editable?'primary':'mm-lobby-dock-back')
   )}`;
 }
 function scriptChannels(c:any,directory:any[]){
  const {local}=c.scriptSync.status();
  return `<section class="mm-script-sync mm-history mm-sync-module">
   <div class="mm-sync-caption"><h3>脚本同步 V2</h3><span>${directory.length} 个通道</span></div>
   ${directory.length?directory.map(channel=>{
    const label=escape(channel.name)+(channel.version?' · '+escape(channel.version):'');
    if(c.mode==='host')return `<p><strong>${label}</strong><small>${channel.receipt?'最近送达 '+channel.receipt.sent+'/'+channel.receipt.total:'已登记'}</small></p>`;
    const paired=local.find(source=>source.channel===channel.id);
    return `<p><strong>${label}</strong><small>${paired?'已配对':'待配对'}</small>
     ${local.length?`<select aria-label="配对 ${escape(channel.name)}" data-script-sync-channel="${escape(channel.id)}">
      <option value="">自动配对</option>${local.map(source=>`<option value="${escape(source.id)}"${paired?.id===source.id?' selected':''}>${escape(source.name)}${source.version?' · '+escape(source.version):''}</option>`).join('')}
     </select>`:''}</p>`;
   }).join(''):'<p>房主还没有登记 V2 脚本。</p>'}
   <p>${button('script-sync-refresh','刷新',!c.connected,'mm-text-button')}</p>
  </section>`;
 }
 function extensionSync(c:any){
  const extensions=c.view.extensions??[];
  if(!extensions.length)return '';
  const capabilities={status:'状态',image:'图片共享',audio:'音频共享'};
  const states={working:'处理中',complete:'已完成',failed:'处理失败'};
  return `<details class="mm-history mm-script-sync" data-detail="collaboration" open>
   <summary>已支持的扩展 <small>${extensions.length}</small></summary>
   ${extensions.map(extension=>{
    const status=extension.status;
    const result=status&&c.view.results.find(row=>row.id===status.resultId);
    const textOnly=!extension.capabilities.some(name=>name==='image'||name==='audio');
    const receipt=textOnly&&status?.state==='complete'?result?.displayReceipts:null;
    const note=status?(status.label||states[status.state]):'已连接';
    return `<p class="mm-extension-row"><strong>${escape(extension.name)}</strong>
     <small>${extension.capabilities.map(name=>capabilities[name]).filter(Boolean).join(' · ')}</small>
     <span>${result?'第 '+result.round+' 回合 · ':''}${escape(note)}${textOnly&&status?.state==='working'?' · 当前为初稿':''}
      ${receipt?' · 已送达 '+receipt.sent+'/'+receipt.total:''}</span></p>`;
   }).join('')}
  </details>`;
 }
 function attachments(c:any,r:any){
  return (r.attachments??[]).map((entry,index)=>{
   const status=c.mode==='host'?'ready':c.attachments.status(entry.hash);
   const name=entry.path.split('/').at(-1);
   const label=status==='failed'?'重试 '+name:name;
   const state=status==='failed'?'同步失败':status==='pending'?'同步中':'已送达 '+entry.receipts.sent+'/'+entry.receipts.total;
   return `<div class="mm-attachment-row">${button('attachment:'+r.id+':'+index,escape(label),status==='pending','mm-text-button')}
    <small>${state}</small></div>`;
  }).join('');
 }
 function canProposeBranch(c:any){
  const v=c.view;
  return c.connected&&v.phase==='host-action'&&!v.vote&&!v.operation&&!v.branchPending&&!v.hostChatPaused
   &&v.mapsReady!==false&&v.players.filter(p=>p?.online).length>=2;
 }
 // Only older rooms without a map need a manual write. Keep this recovery
 // control with the room, never rebuild story text inside the turn panel.
 function manualWrites(c:any){
  const v=c.view;
  if(v.map||!v.results?.length)return '';
  const floors=new Set(v.branchFloors?.map(target=>target.id));
  return v.results.map((r,index)=>floors.has(r.id)?'':`<div class="mm-attachment-row">
   ${button('append:'+index,'第 '+escape(r.round)+' 回合 · 写入当前聊天',c.mode==='host'&&v.hostChatPaused,'mm-text-button')}
   ${attachments(c,r)}
  </div>`).join('');
 }
 function composer(c:any,busy:boolean,turn:any){
  const v=c.view,host=c.mode==='host';
  if(v.phase==='host-action'||v.phase==='actions'){
   const submit=v.actionVisibility==='hidden'?'锁定并秘密提交':'锁定并提交行动';
   const available=turn.canAct&&!busy&&!c.actionPending;
   const draft=actionDraftState(drafts.action??'',v.actionVisibility==='mixed');
   const label=!turn.canAct?turn.label:c.actionPending?'提交中':submit;
   const hint=turn.canAct&&!c.actionPending?'你准备采取什么行动？':label;
   return `<div class="mm-action-entry">
     ${input('action',hint,true,(v.actionVisibility??'public')==='public')}
     <button type="button" class="mm-action-send" data-act="action" aria-label="${escape(label)}" title="${escape(label)}" ${available?'data-can-submit':''} ${available&&draft.ready?'':'disabled'}>${sendIcon}</button>
    </div>${v.actionVisibility==='mixed'?`<div class="mm-mixed-composer">${button('hide-action-text','遮住选中文字',!turn.canAct,'mm-text-button')}<small>也可输入 ~~隐藏文字~~</small><div class="mm-action-preview" data-action-preview aria-label="队友视角预览">${draft.preview}</div></div>`:''}`;
  }
  if(v.phase==='ready')return `<div class="mm-generating" role="status"><i></i> ${v.hostChatPaused?'等待房主返回联机对话':v.mapsReady===false?'等待玩家同步房间资源':'行动已锁定，即将自动生成'}</div>`;
  if(host&&v.phase==='error')return button('generate','重试这一轮',busy||!c.connected||v.hostChatPaused||v.mapsReady===false,'primary mm-wide');
  if(v.phase==='generating')return `<div class="mm-generating"><i></i> ${v.processors?.some(p=>p.state==='running')?'等待脚本处理后同步':v.operation==='reroll'?'正在重 Roll 上轮剧情':'房主正在生成共同剧情'}</div>${host?button('cancel','取消生成',false,'mm-wide'):''}`;
  return '';
 }
 function action(c:any,busy:boolean,turn:any,storyUnread:boolean,feedback:string,diagnosticButton:string){
  const v=c.view,isHost=c.mode==='host',players=v.players.filter(Boolean);
  const actions=new Map<string,any>(v.actions.map(a=>[a.playerId,a]));
  const latest=v.results.at(-1),vote=v.vote;
  const canVote=!!vote&&vote.voters.includes(c.myId)&&!vote.yes.includes(c.myId);
  return `${feedback}
 <details class="mm-inline-round" data-detail="inline-round" ${vote?'open':''}>
 <summary>
  <span class="mm-inline-mark">${toolIcon('action')}</span>
  <span class="mm-inline-round-name">第 ${v.round} 回合</span>
  <span class="mm-turn-phase" role="status" title="${escape(turn.label)}">${turn.label}</span>
  <span class="mm-turn-mode">${actionModeNames[v.actionVisibility]||'公开行动'}</span>
  <span class="mm-inline-details">${storyUnread?'<span class="mm-story-unread">新剧情</span> ':''}<span class="mm-expand-label">展开面板</span><span class="mm-collapse-label">收起面板</span></span>
 </summary>
 <div class="mm-scroll mm-action-feed" data-scroll="action">
 ${diagnosticButton}
 ${v.hostChatPaused?`<p class="mm-session-pause" role="status">${isHost?'请返回联机房间绑定的酒馆聊天。':'等待房主返回联机聊天。'}</p>`:''}
 ${vote?`<section class="mm-vote" aria-label="队伍投票">
  <h3>${vote.kind==='reroll'?'重 Roll 上轮剧情':'创建剧情分支'}</h3>
  <p>第 ${vote.round} 回合 · ${vote.yes.length} / ${vote.voters.length} 赞成 · 在线玩家一致通过</p>
  ${canVote?'<div class="mm-row">'+button('vote:yes','赞成',false,'primary')+button('vote:no','反对')+'</div>':''}
 </section>`:''}
 <section class="mm-current-actions" aria-label="本轮行动">
  <div class="mm-action-section-title">
   <h3>本轮行动</h3>
   ${latest&&v.branchFloors?.some(target=>target.id===latest.id)?button('reroll:'+latest.id,'发起重 Roll',!canProposeBranch(c),'mm-text-button mm-reroll'):''}
   <span>${actions.size} / ${players.length} 已提交</span>
  </div>
  <div class="mm-round-progress" aria-hidden="true" style="--mm-round-progress:${100 * actions.size / Math.max(players.length,1)}%"></div>
  <div class="mm-action-roster">
  ${players.map(p=>{
   const entry=actions.get(p.id);
   const acting=p.online&&!entry&&!v.vote&&!v.operation&&!v.branchPending&&v.mapsReady!==false
    &&(v.phase==='host-action'&&p.seat===0||v.phase==='actions'&&p.seat>0);
   const status=entry?(entry.skip?'已跳过':'已提交'):!p.online?'离线':acting?'可行动':v.phase==='lobby'?'待开局':'等待中';
   const skip=isHost&&v.phase==='actions'&&p.seat>0&&!p.online&&!entry;
   return `<article class="mm-player-action ${entry?'submitted':''}" data-action-seat="${p.seat}" ${acting?'data-acting':''}>
    <span class="mm-action-seal" aria-hidden="true"><span>${escape(p.name.slice(0,1))}</span></span>
    <div class="mm-player-action-body">
     <div class="mm-player-action-heading"><strong>${escape(p.name)}</strong><small>${p.seat===0?'房主':'席位 '+p.seat}${p.id===c.myId?' · 你':''}</small><span class="mm-action-state">${status}</span></div>
     ${entry?`<p class="mm-player-action-text ${entry.submitted?'secret':''}">${actionText(entry)}</p>`:''}
     ${skip?button('skip:'+p.seat,'跳过本轮',false,'mm-text-button'):''}
    </div>
   </article>`;
  }).join('')}
  </div>
 </section>
 ${(v.processors??[]).some(p=>['waiting','running','done'].includes(p.state))?scriptSync(c):''}
 ${extensionSync(c)}
 ${!v.results.length&&v.scene?.opening?`<details data-detail="turn-opening" class="mm-history"><summary>公开开场</summary><p>${escape(v.scene.opening)}</p></details>`:''}
 </div>
 <div class="mm-composer">${composer(c,busy,turn)}</div>
 </details>
 ${v.gameProtocol?gameRoomButton():''}`;
 }
 return {entry,entryNavigation,lobby,roomSettings,archive,action,canProposeBranch,syncCenter};
}

const roundMarkup = new WeakMap<HTMLElement,string>();
export function paintRound(container:HTMLElement,html:string,retain?:string){
 if(roundMarkup.get(container)===html&&container.hasChildNodes())return false;
 paint(container,html,retain);
 roundMarkup.set(container,html);
 return true;
}

// Patch the neighbors of a retained subtree without detaching it.
function paintAround(container:HTMLElement,content:DocumentFragment,selector:string){
 let previous=container.querySelector(selector),next=content.querySelector(selector);
 if(!previous?.hasChildNodes())return false;
 const anchors:Array<[Element,Element]>=[];
 while(previous&&next&&previous!==container){
  if(previous.tagName!==next.tagName||previous.className!==next.className)return false;
  anchors.push([previous,next]);
  if(next.parentNode===content)break;
  previous=previous.parentElement;
  next=next.parentElement;
 }
 if(!previous||!next||previous.parentNode!==container||next.parentNode!==content)return false;
 // Retain connected SVG animation timelines when another seat changes, a
 // confirmation appears, or an unrelated room event refreshes the controls.
 if(selector==='.mm-seats'){
  const [live,fresh]=anchors[0];
  if(live.children.length!==fresh.children.length)return false;
  for(const [i,slot] of Array.from(fresh.children).entries()){
   const old=live.children[i];
   if(old.getAttribute('data-seat-key')!==slot.getAttribute('data-seat-key'))old.replaceWith(slot);
   else{
    const persona=old.querySelector<HTMLButtonElement>('.mm-seat-persona');
    if(persona)persona.disabled=!!slot.querySelector<HTMLButtonElement>('.mm-seat-persona')?.disabled;
   }
  }
 }
 for(const [old,replacement] of anchors){
  const siblings=Array.from(replacement.parentNode!.childNodes),index=siblings.indexOf(replacement);
  updateNeighbors(old,siblings.slice(0,index).reverse(),'previousSibling');
  updateNeighbors(old,siblings.slice(index+1),'nextSibling');
 }
 return true;
}

function updateNeighbors(anchor:ChildNode,incoming:ChildNode[],side:'previousSibling'|'nextSibling'){
 let existing=anchor[side];
 for(const node of incoming){
  if(!existing){
   if(side==='previousSibling')anchor.before(node);
   else anchor.after(node);
   anchor=node;
   continue;
  }
  const following=existing[side];
  if(existing.isEqualNode(node)||existing.nodeType===1&&node.nodeType===1&&
    (existing as Element).matches('[data-inspector-slot]')&&(node as Element).matches('[data-inspector-slot]'))anchor=existing;
  else {existing.replaceWith(node);anchor=node;}
  existing=following;
 }
 while(existing){
  const following=existing[side];
  existing.remove();
  existing=following;
 }
}

// Reuse input nodes across room updates so typing, selection, IME and undo survive.
export function paint(container:HTMLElement,html:string,retain?:string){
 const doc=container.ownerDocument,active=doc.activeElement as HTMLInputElement;const focused=container.contains(active);
 const fields=new Map(Array.from(container.querySelectorAll<HTMLElement>('[data-field]')).map(n=>[n.dataset.field,n]));
 const details=new Map(Array.from(container.querySelectorAll<HTMLDetailsElement>('[data-detail]')).map(n=>[n.dataset.detail,n.open]));
 const scrolls=new Map(Array.from(container.querySelectorAll<HTMLElement>('[data-scroll]')).map(n=>[n.dataset.scroll,{top:n.scrollTop,left:n.scrollLeft,bottom:n.dataset.scroll==='chat'&&n.scrollHeight-n.scrollTop-n.clientHeight<40}]));
 const template=doc.createElement('template');template.innerHTML=html;
 for(const next of template.content.querySelectorAll<HTMLElement>('[data-field]')){
  const old=fields.get(next.dataset.field);
  if(!old||old.tagName!==next.tagName)continue;
  const value=(next as HTMLInputElement).value;
  if(old.tagName==='SELECT')old.innerHTML=next.innerHTML;
  // The same draft field survives turn changes, including while folded.
  if(next.dataset.field==='action'&&old.getAttribute('placeholder')!==next.getAttribute('placeholder')){
   old.setAttribute('placeholder',next.getAttribute('placeholder')??'');
  }
  if((old as HTMLInputElement).value!==value)(old as HTMLInputElement).value=value;
  next.replaceWith(old);
 }
 if(!retain||!paintAround(container,template.content,retain))container.replaceChildren(template.content);
 for(const node of container.querySelectorAll<HTMLDetailsElement>('[data-detail]'))if(details.has(node.dataset.detail))node.open=details.get(node.dataset.detail)!;
 if(focused&&active.isConnected)active.focus({preventScroll:true});
 for(const node of container.querySelectorAll<HTMLElement>('[data-scroll]')){
  const old=scrolls.get(node.dataset.scroll);
  if(node.dataset.scroll==='chat'&&(!old||old.bottom))node.scrollTop=node.scrollHeight;
  else if(old){node.scrollTop=old.top;if(old.left)node.scrollLeft=old.left;}
 }
}
