import {bundleForResource} from './sync-resources.mjs';
import archiveArt from '../assets/sync-center-astrolabe.jpg';

export const syncCenterArtworkStyle=`.mm-lobby .mm-sync-hero::before{background-image:url("${archiveArt}")}`;

type Resource = {kind:string, name:string, active?:boolean, retained?:boolean, data:unknown};
type Group = {title:string, items:Resource[]};
type Button = (action:string,label:string,disabled?:boolean,kind?:string)=>string;
const perPage=12;
const number=new Intl.NumberFormat('zh-CN');

function resourceKey(item:Resource){
 const data=item.data as {id?:unknown}|null;
 return JSON.stringify([item.kind,data?.id??item.name]);
}

export function createSyncCenter(escape:(value:unknown)=>string,button:Button){
 let section='files', groupTitle='', page=0;
 function reset(){
  section='files';
  groupTitle='';
  page=0;
 }
 function navigate(action:string){
  const [kind,value]=action.split(':');
  if(kind==='sync-section')section=value==='scripts'?'scripts':'files';
  if(kind==='sync-group'){
   groupTitle=decodeURIComponent(value);
   page=0;
  }
  if(kind==='sync-page')page+=Number(value);
 }
 function rowKey(group:Group,item:Resource,index:number){
  return encodeURIComponent(JSON.stringify([group.title,resourceKey(item),index]));
 }
 function groupAt(groups:Group[]){
  return groups.find(row=>row.title===groupTitle)??groups.find(row=>row.items.length)??groups[0];
 }
 function resource(key:string,groups:Group[]){
  const group=groupAt(groups);
  const item=group?.items.find((entry,index)=>rowKey(group,entry,index)===key);
  const bundle=item?bundleForResource(group,item):null;
  return bundle?{...bundle,selected:item}:null;
 }
 function toggle(action:string,label:string,current:boolean,classes:string,controls:string){
  return `<button type="button" class="${classes}" data-act="${escape(action)}" aria-pressed="${current}" aria-controls="${controls}">${label}</button>`;
 }
 function hero(title:string,live:boolean,status:string,tone:string){
  return `<div class="mm-sync-hero">
   <div class="mm-sync-hero-copy">
    <h2 id="${live?'mm-room-page-title':'mm-sync-library-title'}" tabindex="-1">${live?'同步中心':'房间资源'}</h2>
    <p>${escape(title)}</p>
    <span class="mm-sync-state" data-tone="${tone}">${status}</span>
   </div>
  </div>`;
 }
 function overview(groups:Group[]){
  const rows=groups.map(group=>({title:group.title,total:group.items.length,active:group.items.filter(item=>item.active!==false).length}));
  const total=rows.reduce((sum,row)=>sum+row.total,0);
  const active=rows.reduce((sum,row)=>sum+row.active,0);
  const max=Math.max(1,...rows.map(row=>row.total));
  const pct=(num:number,den:number)=>den?num/den*100:0;
  return {rows,total,html:`<section class="mm-sync-overview" aria-labelledby="mm-sync-overview-title">
   <h3 id="mm-sync-overview-title">资源总览</h3>
   <div class="mm-sync-charts">
    <div class="mm-sync-totals">
     <div class="mm-sync-ring" style="--mm-sync-angle:${pct(active,total)}%" aria-hidden="true">
      <span><strong>${number.format(total)}</strong><small>资源总数</small></span>
     </div>
     <dl><div><dt>生效</dt><dd>${number.format(active)}</dd></div><div><dt>停用</dt><dd>${number.format(total-active)}</dd></div></dl>
     <span class="mm-sync-sr">资源总数 ${number.format(total)}</span>
    </div>
    <div class="mm-sync-bars">
     <h4>资源分布</h4>
     ${rows.map(row=>`<div class="mm-sync-bar-row"><span>${escape(row.title)}</span>
      <span class="mm-sync-bar" aria-hidden="true"><i style="width:${pct(row.total,max)}%"><b style="width:${pct(row.active,row.total)}%"></b></i></span>
      <strong>${number.format(row.total)}</strong></div>`).join('')}
    </div>
   </div>
  </section>`};
 }
 function atlas(groups:Group[],counts:ReturnType<typeof overview>){
  if(!groups.length)return '<p class="mm-sync-empty" role="status">暂无房间资源。</p>';
  const group=groupAt(groups);
  const pages=Math.max(1,Math.ceil(group.items.length/perPage));
  page=Math.max(0,Math.min(page,pages-1));
  return `${counts.html}
   <div class="mm-sync-browser">
    <nav class="mm-sync-nav" aria-label="资源分类">
     ${counts.rows.map(row=>toggle('sync-group:'+encodeURIComponent(row.title),`<span>${escape(row.title)}</span><small>${number.format(row.total)}</small>`,row.title===group.title,'mm-sync-group','mm-sync-inventory')).join('')}
    </nav>
    <section class="mm-sync-inventory" id="mm-sync-inventory" aria-labelledby="mm-sync-group-title">
     <div class="mm-sync-caption"><h3 id="mm-sync-group-title">${escape(group.title)}</h3><span>${number.format(group.items.length)} 项</span></div>
     ${group.items.length?`<ul class="mm-sync-items">${group.items.slice(page*perPage,(page+1)*perPage).map((item,index)=>{
      const key=rowKey(group,item,page*perPage+index);
      const bundle=bundleForResource(group,item);
      const bound=bundle?.bound&&bundle.root!==item;
      return `<li class="${bound?'mm-sync-bound':''}">
       <button type="button" class="mm-sync-item" data-act="sync-resource:${escape(key)}" aria-haspopup="dialog">
        <span class="mm-sync-file-mark" aria-hidden="true"></span>
        <span class="mm-sync-file-text"><small>${bound?'随'+escape(group.title)+'绑定 · ':''}${escape(item.kind)}</small><strong>${escape(item.name||'未命名')}</strong></span>
        <span class="mm-sync-badge${item.active===false?' is-off':''}">${item.active===false?'已停用':'生效'}</span>
        <span class="mm-sync-chevron" aria-hidden="true"></span>
       </button>
      </li>`;
     }).join('')}</ul>`:'<p class="mm-sync-empty">此分类没有资源。</p>'}
     ${pages>1?`<div class="mm-sync-pagination">${button('sync-page:-1','上一页',page===0)}<span>${page+1} / ${pages}</span>${button('sync-page:1','下一页',page===pages-1)}</div>`:''}
    </section>
   </div>`;
 }
 function render({title,groups=[],live,status,tone,scriptCount=0,scriptMarkup,busy=false,error=''}:{
  title:string,groups?:Group[],live:boolean,status:string,tone:string,scriptCount?:number,scriptMarkup?:()=>string,busy?:boolean,error?:string
 }){
  const counts=overview(groups);
  const files=!live||section==='files';
  return `<div class="mm-sync-center">
   ${hero(title,live,status,tone)}
   ${live?`<nav class="mm-sync-sections" aria-label="同步中心视图">
     ${toggle('sync-section:files','资源目录 <small>'+number.format(counts.total)+'</small>',files,'mm-sync-tab','mm-sync-section')}
     ${toggle('sync-section:scripts','脚本与扩展 <small>'+number.format(scriptCount)+'</small>',!files,'mm-sync-tab','mm-sync-section')}
    </nav>`:''}
   <div class="mm-scroll mm-sync-content" id="mm-sync-section" data-scroll="sync-center" aria-busy="${busy}">
    ${error||busy&&!groups.length?`<p class="mm-sync-empty" role="status">${escape(error||'正在读取房间资源…')}</p>`:files?atlas(groups,counts):scriptMarkup?.()??''}
   </div>
  </div>`;
 }
 return {render,reset,navigate,resource};
}
