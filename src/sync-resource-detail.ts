import {createActionReceipt} from './action-receipt';
import {createRoomOverlay} from './room-overlay';
import {readResource,type ResourceItem} from './sync-resource-reader';
import {actionDock} from './action-dock';
import {createIcon} from './presentation/icons';

type Bundle={root:ResourceItem,items:ResourceItem[],bound:boolean,selected?:ResourceItem};
type Page=ReturnType<typeof createRoomOverlay>;

export function createSyncResourceDetail(escape:(value:unknown)=>string){
 let page:Page | undefined;
 let importing:AbortController | undefined;
 const importReceipt=createActionReceipt();
 let readers:AbortController|undefined;
 function stopFeedback(){
  importReceipt.clear();
  readers?.abort();
  readers=undefined;
 }

 async function close(){
  if(!page)return;
  const current=page;
  stopFeedback();importing?.abort();
  if(await current.close()&&page===current)reset();
 }
 function reset(){
  stopFeedback();importing?.abort();
  importing=undefined;
  page?.dispose();
  page=undefined;
 }
 function show(bundle:Bundle,trigger:HTMLElement,parent:Page,importBundle:(signal:AbortSignal)=>Promise<void>){
  if(page)return;
  const active=page=createRoomOverlay(parent.container,parent.sheet,'mm-sync-resource-detail mm-room-sheet-inset','mm-sync-resource-title');
  const lifetime=readers=new AbortController();
  const rows=[bundle.root,...bundle.items.filter(item=>item!==bundle.root)];
  const showEmbeddedBook=!rows.some(item=>item.kind==='主世界书'&&item.data!=null);
  const historicalParent=!bundle.bound&&bundle.root.kind==='角色卡';
  const canImport=bundle.root.data!=null&&!historicalParent;
  const description=historicalParent?'历史角色卡缺少当时的头像和绑定清单，暂时只能查看。':
    bundle.root.data==null?'尚未收到此项内容，暂时无法导入。':
    !bundle.bound&&bundle.root.kind==='预设'?'导入这份历史预设及其中的正则和脚本。':bundle.bound?'所列资源会一起导入，并保留绑定关系。':
    ['脚本','正则'].includes(bundle.root.kind)?'导入到全局库，默认停用。':'仅导入此项资源。';
  active.sheet.innerHTML=`<header class="mm-sync-detail-head">
   <span class="mm-sync-detail-mark mm-sync-file-mark" aria-hidden="true"></span>
   <div><h2 id="mm-sync-resource-title" tabindex="-1">${escape(bundle.root.name||'未命名资源')}</h2>
    <small>${bundle.bound?'绑定资源':escape(bundle.root.kind)}</small></div>
  </header>
  ${canImport?'<div class="mm-sync-import-bar"><button type="button" class="primary" data-sync-import><span>导入到我的酒馆</span></button></div>':''}
  <div class="mm-scroll mm-room-page mm-sync-detail-body">
   <section class="mm-sync-detail-catalog" aria-labelledby="mm-sync-detail-list-title">
    <div class="mm-sync-caption"><h3 id="mm-sync-detail-list-title">${bundle.bound?'资源组合':'资源内容'}</h3><span>${rows.length} 项</span></div>
    <p class="mm-sync-detail-desc">${description}</p>
    <div class="mm-sync-detail-list">
     ${rows.map((item,index)=>`<details class="mm-sync-detail-file${index?' mm-sync-detail-bound':''}" data-sync-file="${index}" ${item===(bundle.selected??bundle.root)?'open':''}>
      <summary><span class="mm-sync-file-mark" aria-hidden="true"></span>
       <span class="mm-sync-file-text"><small>${escape(item.kind)}</small><strong>${escape(item.name||'未命名资源')}</strong></span>
       <span class="mm-sync-detail-peek"><span>查看内容</span><span>收起内容</span><i class="mm-sync-chevron" aria-hidden="true"></i></span>
      </summary>
      <div class="mm-reader" data-sync-reader></div>
     </details>`).join('')}
    </div>
   </section>
  </div>
  <p class="mm-sync-detail-status" role="status" aria-live="polite"></p>
  ${actionDock('<button type="button" data-sync-return class="mm-lobby-dock-back">返回</button>')}`;
  const view=active.sheet;
  for(const details of view.querySelectorAll<HTMLDetailsElement>('[data-sync-file]')){
   const body=details.querySelector<HTMLElement>('[data-sync-reader]')!;
   const read=()=>{
    if(details.open&&!body.firstChild)readResource(body,rows[Number(details.dataset.syncFile)],escape,showEmbeddedBook,lifetime.signal);
   };
   details.addEventListener('toggle',read);
   read();
  }
  const submit=view.querySelector<HTMLButtonElement>('[data-sync-import]');
  submit?.prepend(createIcon(view.ownerDocument,'import'));
  const back=view.querySelector<HTMLButtonElement>('[data-sync-return]')!;
  const status=view.querySelector<HTMLElement>('.mm-sync-detail-status')!;
  back.onclick=()=>void close();
  active.scrim.onclick=back.onclick;
  if(submit)submit.onclick=async()=>{
   if(importing||active.isClosing())return;
   const task=importing=new AbortController(),{signal}=task;
   const receipt=importReceipt.begin(()=>submit);
   const label=submit.querySelector('span')!;
   submit.disabled=true;
   submit.setAttribute('aria-busy','true');
   status.textContent='';
   label.textContent='正在导入…';
   try{
    await importBundle(signal);
    if(!signal.aborted)receipt.show('已导入','已导入个人酒馆 · '+bundle.root.name);
   }catch(error){
    if(!signal.aborted)status.textContent=error instanceof Error?error.message:'导入失败，请重试';
   }finally{
    if(importing===task&&!signal.aborted){
     importing=undefined;
     label.textContent='导入到我的酒馆';
     submit.removeAttribute('aria-busy');
     submit.disabled=false;
     back.focus({preventScroll:true});
    }
   }
  };
  active.open(trigger);
 }

 return {show,close,isOpen:()=>!!page,reset};
}
