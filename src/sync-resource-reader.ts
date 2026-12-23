import {createActionReceipt} from './action-receipt';
type Escape = (value:unknown)=>string;
type RecordData = Record<string,unknown>;
export type ResourceItem = {name:string,kind:string,data:unknown};

const bookKinds=['主世界书','附加世界书','聊天世界书','全局世界书'];
const pageSize=40;
const record=(value:unknown):RecordData|null=>value&&typeof value==='object'&&!Array.isArray(value)?value as RecordData:null;
const text=(value:unknown)=>typeof value==='string'?value:'';
const strings=(value:unknown)=>Array.isArray(value)?value.filter((part):part is string=>typeof part==='string'&&!!part.trim()):[];
const finite=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:undefined;

function worldEntries(book:RecordData){
 const rows=Array.isArray(book.entries)?book.entries:Object.values(record(book.entries)??{});
 return rows.flatMap((value,index)=>{
  const entry=record(value);
  if(!entry)return [];
  const extensions=record(entry.extensions);
  const keys=strings(entry.key??entry.keys), secondary=strings(entry.keysecondary??entry.secondary_keys);
  const content=text(entry.content);
  const title=text(entry.comment??entry.name).trim()||keys[0]||`条目 ${finite(entry.uid??entry.id)??index+1}`;
  const strategy=entry.constant===true?'常驻':(entry.vectorized??extensions?.vectorized)===true?'向量匹配':'关键词触发';
  return [{entry,extensions,keys,secondary,content,title,strategy,active:entry.disable!==true&&entry.enabled!==false,
   order:finite(entry.order??entry.insertion_order)??100,
   index:finite(entry.displayIndex??extensions?.display_index)??index,
   search:[title,...keys,...secondary].join('\n').toLocaleLowerCase()}];
 }).sort((a,b)=>b.order-a.order||a.index-b.index);
}

const secondaryLogic=['命中任一副关键词','至少一个副关键词未命中','未命中任何副关键词','命中全部副关键词'];
const positions=['角色定义前','角色定义后','作者注释前','作者注释后','聊天深度','示例对话前','示例对话后','插槽'];
const roles=['系统','用户','助手'];

function bookEntryDetails(row:ReturnType<typeof worldEntries>[number], escape:Escape){
 const {entry,extensions,keys,secondary,content,strategy,order}=row;
 const logic=finite(entry.selectiveLogic??extensions?.selectiveLogic)??0;
 const position=finite(entry.position)??finite(extensions?.position)??(entry.position==='before_char'?0:entry.position==='after_char'?1:undefined);
 const depth=finite(entry.depth??extensions?.depth);
 const role=roles[finite(entry.role??extensions?.role)??0];
 const outlet=text(entry.outletName??extensions?.outlet_name);
 const placement=position===undefined?'':positions[position]??'';
 const probability=finite(entry.probability??extensions?.probability);
 const secondaryCondition=strategy==='关键词触发'&&entry.selective!==false?secondaryLogic[logic]:'';
 const facts=[placement&&['插入位置',placement+(position===4&&depth!==undefined?' '+depth+(role?' · '+role:''):'')+(position===7&&outlet?' · '+outlet:'')],
  ['顺序',order],probability!==undefined&&(entry.useProbability??extensions?.useProbability)!==false&&['触发概率',probability+'%']];
 const keywords=(label:string,values:string[],hint='')=>`<div><dt>${label}</dt><dd>${values.length
  ?`<ul>${values.map(value=>`<li>${escape(value)}</li>`).join('')}</ul>`:'<span>无</span>'}${hint?`<small>${hint}</small>`:''}</dd></div>`;
 return `<div class="mm-reader-entry-body">
  <dl class="mm-reader-keywords">${keywords('主关键词',keys)}${secondary.length?keywords('副关键词',secondary,secondaryCondition):''}</dl>
  ${facts.some(Boolean)?`<dl class="mm-reader-facts">${facts.filter((fact):fact is [string,string|number]=>Array.isArray(fact)).map(([label,value])=>`<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>`:''}
  <section class="mm-reader-block"><h4>条目正文</h4>${readable(content,escape)}</section>
 </div>`;
}

function worldbook(container:HTMLElement,book:RecordData,escape:Escape){
 const entries=worldEntries(book);
 if(!entries.length){container.innerHTML='<p class="mm-reader-empty">世界书没有条目。</p>';return;}
 container.innerHTML=`<div class="mm-reader-book-tools">
  <input type="search" aria-label="搜索世界书条目" placeholder="搜索条目名或关键词" autocomplete="off">
  <span role="status" aria-live="polite"></span>
 </div><div class="mm-reader-book-list"></div><button type="button" class="mm-reader-more" hidden>显示更多条目</button>`;
 const search=container.querySelector('input')!;
 const status=container.querySelector('[role=status]')!;
 const list=container.querySelector<HTMLElement>('.mm-reader-book-list')!;
 const more=container.querySelector('button')!;
 let matches=entries,offset=0;
 function append(){
  const end=Math.min(offset+pageSize,matches.length);
  const last=list.lastElementChild;
  list.insertAdjacentHTML('beforeend',matches.slice(offset,end).map((row,index)=>`<details class="mm-reader-entry" data-entry="${offset+index}">
   <summary><span class="mm-reader-entry-name"><strong>${escape(row.title)}</strong><small>${row.strategy}</small></span>
   <span class="mm-sync-badge${row.active?'':' is-off'}">${row.active?'已启用':'已停用'}</span><i class="mm-sync-chevron" aria-hidden="true"></i></summary>
   <div data-entry-body></div></details>`).join(''));
  more.hidden=end===matches.length;
  offset=end;
  return last?.nextElementSibling;
 }
 function filter(){
  const query=search.value.trim().toLocaleLowerCase();
  matches=query?entries.filter(row=>row.search.includes(query)):entries;
  status.textContent=query?`${matches.length} / ${entries.length} 条`:`${entries.length} 条`;
  list.innerHTML=matches.length?'':'<p class="mm-reader-empty">没有匹配的条目。</p>';
  offset=0;
  append();
 }
 list.addEventListener('toggle',event=>{
  const details=event.target as HTMLDetailsElement;
  if(!details.open||!details.matches('.mm-reader-entry'))return;
  const body=details.querySelector<HTMLElement>('[data-entry-body]')!;
  if(!body.firstChild)body.innerHTML=bookEntryDetails(matches[Number(details.dataset.entry)],escape);
 },true);
 search.addEventListener('input',filter);
 more.onclick=()=>append()?.querySelector('summary')?.focus();
 filter();
}

function readable(value:string,escape:Escape){
 if(!value.trim())return '<p class="mm-reader-empty">（空）</p>';
 return `<div class="mm-reader-copy">${escape(value)}</div>`;
}

// WebKit repeatedly scans to the end of an unbroken line when wrapping a
// multi-MiB data URI. Only lay out the selected page. Keep the original string
// for copying and never feed the displayed fragment back to the importer.
function codeReader(pre:HTMLElement,value:string,signal?:AbortSignal){
 const size=8192;
 const pages=Math.ceil(value.length/size);
 if(pages<=1){pre.textContent=value;return;}
 const boundary=(page:number)=>{
  const offset=page*size;
  return /[\uDC00-\uDFFF]/.test(value.charAt(offset))||value.charAt(offset)==='\n'&&value.charAt(offset-1)==='\r'?offset-1:offset;
 };
 const bar=pre.ownerDocument.createElement('div');
 bar.className='mm-code-nav';
 bar.innerHTML=`<button type="button">上一页</button><label><input aria-label="页码" type="text" inputmode="numeric"> / ${pages}</label><button type="button">下一页</button><button type="button">复制全部</button>`;
 pre.before(bar);
 const [prev,next,copy]=bar.querySelectorAll('button'),field=bar.querySelector('input')!;
 const feedback=createActionReceipt();
 signal?.addEventListener('abort',feedback.clear,{once:true});
 let current=-1;
 function show(page:number){
  if(!Number.isSafeInteger(page)||page<0||page>=pages)page=Math.max(0,current);
  field.value=String(page+1);
  if(current===page)return;
  current=page;
  pre.textContent=value.slice(boundary(page),boundary(page+1));
  pre.scrollTop=0;
  prev.disabled=!page;next.disabled=page===pages-1;
  feedback.clear();
 }
 prev.onclick=()=>show(current-1);
 next.onclick=()=>show(current+1);
 field.onchange=()=>show(Number(field.value)-1);
 field.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();field.blur();}};
 copy.onclick=async()=>{
  const receipt=feedback.begin(()=>signal?.aborted?null:copy);
  try{await pre.ownerDocument.defaultView!.navigator.clipboard.writeText(value);}
  catch{receipt.show('复制失败','复制失败',true);return;}
  receipt.show('已复制','全部内容已复制');
 };
 show(0);
}

function block(label:string,content:string){
 return `<section class="mm-reader-block"><h4>${label}</h4>${content}</section>`;
}

function card(data:RecordData,escape:Escape){
 const fields=(pairs:string[][])=>pairs.map(([label,key])=>{
  const value=text(data[key]);
  return value.trim()?block(label,readable(value,escape)):'';
 }).join('');
 return fields([['角色描述','description'],['性格','personality'],['场景','scenario'],['开场白','first_mes']])+
  strings(data.alternate_greetings).map((greeting,index)=>block(`备用开场白 ${index+1}`,readable(greeting,escape))).join('')+
  fields([['对话示例','mes_example'],['作者备注','creator_notes'],['系统提示词','system_prompt'],['历史消息后指令','post_history_instructions']]);
}

function preset(data:RecordData,escape:Escape){
 const render=(value:unknown,unused:boolean)=>Array.isArray(value)?value.flatMap(row=>{
  const prompt=record(row);
  if(!prompt)return [];
  const title=text(prompt.name)||text(prompt.identifier)||'未命名提示词';
  const state=unused?'未使用':typeof prompt.enabled==='boolean'?(prompt.enabled?'已启用':'已停用'):'';
  return [`<details class="mm-reader-prompt"><summary><strong>${escape(title)}</strong>${state?`<span class="mm-sync-badge${prompt.enabled===true&&!unused?'':' is-off'}">${state}</span>`:''}<i class="mm-sync-chevron" aria-hidden="true"></i></summary>
   <div class="mm-reader-entry-body">${prompt.marker===true&&!text(prompt.content).trim()
    ?'<p class="mm-reader-empty">由酒馆在生成时填入。</p>':readable(text(prompt.content),escape)}</div></details>`];
 }).join(''):'';
 const prompts=render(data.prompts,false), unused=render(data.prompts_unused,true);
 return (prompts?block('提示词',prompts):'')+(unused?block('未使用的提示词',unused):'');
}

export function readResource(container:HTMLElement,item:ResourceItem,escape:Escape,showEmbeddedBook:boolean,signal?:AbortSignal){
 const data=record(item.data);
 if(item.data==null){container.innerHTML='<p class="mm-reader-empty">暂无内容。</p>';return;}
 let preview='';
 const code:string[]=[];
 const source=(value:string)=>{
  if(!value)return '<p class="mm-reader-empty">（空）</p>';
  code.push(value);
  return '<pre tabindex="0" data-reader-source></pre>';
 };
 if(data){
  if(bookKinds.includes(item.kind))preview='<div data-reader-book></div>';
  if(item.kind==='角色卡'){
   preview=card(data,escape);
   if(showEmbeddedBook&&record(data.character_book))preview+=block('随卡世界书','<div data-reader-book></div>');
  }
  if(item.kind==='预设')preview=preset(data,escape);
  if(item.kind==='正则')preview=block('匹配表达式',source(text(data.findRegex??data.find_regex)))+
   block('替换内容',source(text(data.replaceString??data.replace_string)));
  if(item.kind==='脚本'&&typeof data.content==='string')preview=block('脚本源码',source(data.content));
 }
 container.innerHTML=preview+`<details class="mm-reader-raw" ${preview?'':'open'}><summary>原始数据<i class="mm-sync-chevron" aria-hidden="true"></i></summary><pre tabindex="0"></pre></details>`;
 const book=container.querySelector<HTMLElement>('[data-reader-book]');
 container.querySelectorAll<HTMLElement>('[data-reader-source]').forEach((pre,i)=>codeReader(pre,code[i],signal));
 if(book&&data)worldbook(book,bookKinds.includes(item.kind)?data:record(data.character_book)!,escape);
 const raw=container.querySelector<HTMLDetailsElement>('.mm-reader-raw')!;
 const fillRaw=()=>{
  const body=raw.querySelector('pre')!;
  if(raw.open&&!body.hasChildNodes())codeReader(body,JSON.stringify(item.data,null,2)??'暂无内容。',signal);
 };
 raw.addEventListener('toggle',fillRaw);
 fillRaw();
}
