import {createRoomInserts,mountRoomInserts,sameInlays,changedSlots,type Inlays} from './room-inserts';
import {readRoomLayouts} from './room-cards/layouts';
import {affinity} from './room-cards/affinity.mjs';
import {choices} from './room-cards/choices.mjs';
import {combat} from './room-cards/combat.mjs';
import {locator} from './room-cards/locator.mjs';
import {lore} from './room-cards/lore.mjs';
import {profiles} from './room-cards/profiles.mjs';
import {reading} from './room-cards/reading.mjs';
import {report} from './room-cards/report.mjs';
import {status} from './room-cards/status.mjs';

const presenters={affinity,choices,combat,locator,lore,profiles,reading,report,status};
type Layout=ReturnType<typeof readRoomLayouts>['layouts'][number];
type Card={markup:string,layouts:Record<number,Layout>};

// Room code runs without access to the host. Only its sanitized output is
// applied to SillyTavern's existing message bodies.
export function createRoomFloorDisplay(doc:Document,context:()=>any){
 const lib=doc.defaultView as any;
 const markdown=lib.showdown&&new lib.showdown.Converter({simpleLineBreaks:true,tables:true,literalMidWordUnderscores:true});
 function format(html:string){
  if(!markdown||!lib.DOMPurify)return html;
  return lib.DOMPurify.sanitize(markdown.makeHtml(html),{ALLOWED_TAGS:['div','span','p','b','i','em','strong','u','br','details','summary','ul','ol','li','table','thead','tbody','tr','td','th','h1','h2','h3','hr','pre','code','blockquote','del'],ALLOWED_ATTR:['style']});
 }
 const renderer = function(handshake:string,readLayouts:typeof readRoomLayouts){
   let port:MessagePort;
   addEventListener('message',function boot(event){
    if(event.data!==handshake||!event.ports[0])return;
    removeEventListener('message',boot);port=event.ports[0];
    const permitted=new Set('DIV SPAN P B STRONG I EM U BR DETAILS SUMMARY UL OL LI TABLE THEAD TBODY TR TD TH H1 H2 H3 HR PRE CODE SECTION ARTICLE'.split(' '));
    const layout=new Set('STYLE IMG DL DT DD FIGURE FIGCAPTION HEADER FOOTER MAIN ASIDE SMALL MARK SUP SUB H4 H5 H6 S DEL CAPTION TFOOT'.split(' '));
    const inert=document.createElement('template').content.ownerDocument;
    const controlsAllowed=new Set('BUTTON NAV LABEL OUTPUT INPUT TIME'.split(' '));
    const vectors=new Set('svg defs linearGradient stop g'.split(' '));
    function clean(node:Node,card:boolean,controls=false):Node{
     if(node.nodeType===3){
      const raw=node.textContent||'';
      // Template indentation around fenced documents is not a paragraph.
      // Keep actual prose line breaks and literal whitespace inside code.
      const spacer=card&&raw.includes('\n')&&!raw.trim()&&!node.parentElement?.closest('pre,code,style');
      return document.createTextNode(spacer?' ':raw);
     }
     const el=node as Element;
     if(!el.tagName||['SCRIPT','IFRAME','OBJECT','TEMPLATE','NOSCRIPT','TITLE'].includes(el.tagName.toUpperCase())||!card&&el.tagName==='STYLE')return document.createTextNode('');
     const vector=controls&&el.namespaceURI==='http://www.w3.org/2000/svg'&&vectors.has(el.localName);
     const out=vector?inert.createElementNS(el.namespaceURI,el.localName):
      permitted.has(el.tagName)||card&&layout.has(el.tagName)||controls&&controlsAllowed.has(el.tagName)?inert.createElement(el.tagName):inert.createDocumentFragment();
     if(vector)for(const name of ['class','id','offset','stop-opacity','stop-color','aria-hidden']){
      if(el.hasAttribute(name))(out as Element).setAttribute(name,el.getAttribute(name)!);
     }
     if(out instanceof HTMLElement && el instanceof HTMLElement){
      if(card){
       // These attributes are exclusively for the isolated document below.
       // Never transfer handlers, navigation targets or external media.
       for(const name of ['class','id','style','title','alt','width','height','dir','lang','open','hidden','colspan','rowspan','aria-label','data-mm-slot','data-mm-html']){
        if(el.hasAttribute(name))out.setAttribute(name,el.getAttribute(name)!);
       }
       if(controls){
        if(el.tagName==='BUTTON')out.setAttribute('type','button');
        if(el.tagName==='INPUT'){
         out.setAttribute('type',el.getAttribute('type')==='range'?'range':'search');
         out.setAttribute('autocomplete','off');
        }
        for(const attr of el.attributes)if(/^(?:data-(?:tag|layout|action|reader)|aria-[\w-]+|min|max|step|value|placeholder|orient|role|tabindex)$/.test(attr.name)){
         out.setAttribute(attr.name,attr.value);
        }
       }
       const src=el.getAttribute('src');
       if(el.tagName==='IMG'&&src&&/^data:image\/(?:png|jpeg|gif|webp|avif);base64,/i.test(src))out.setAttribute('src',src);
      }else for(const prop of ['color','background-color','font-weight','font-style','text-align','text-decoration-line','border-color','border-style']){
       const value=el.style.getPropertyValue(prop);
       if(value && !/url\(|var\(/i.test(value))out.style.setProperty(prop,value);
      }
     }
     for(const child of el.childNodes)out.appendChild(clean(child,card,controls));
     return out;
    }
    let rules:any[]=[],scripts:any[]=[],layouts:Layout[]=[],sequence=0,previous:(()=>void)|undefined;
    port.onmessage=({data})=>{
     if(data.rules)({rules,layouts}=readLayouts(data.rules,clean));
     if(data.scripts)scripts=data.scripts;
     previous?.(); const version=++sequence;
     function transform(rows:any[],rules:any[],apply:any[],names:{user:string,char:string}){
      // Use only room-visible names. Never evaluate a remote command or a
      // macro against the member's settings, variables, or other chats.
      const substitute=(text:string,escape=false)=>text.replace(/\{\{(user|char)\}\}/gi,(source,key)=>{
       const name=key.toLowerCase()==='user'?names.user:names.char;
       if(!name)return source;
       return escape?name.replace(/[.*+?^$(){}[\]\\|/]/g,'\\$&'):name;
      });
      return rows.map((row,index)=>{
       let value=row.text;
       const slots:{layout:number,full:string}[]=[];
      for(const r of rules){
       if(r.disabled||r.enabled===false||r.promptOnly&&!r.markdownOnly||r.destination?.display===false||r.source&&!r.source[row.user?'user_input':'ai_output']||Array.isArray(r.placement)&&!r.placement.includes(row.user?1:2))continue;
       const depth=rows.length-1-index;
       if((r.min_depth??r.minDepth??-1)>depth||((r.max_depth??r.maxDepth??-1)>=0&&(r.max_depth??r.maxDepth)<depth))continue;
       const pattern=r.find_regex??r.findRegex, replacement=r.replace_string??r.replaceString;
       if(typeof pattern!=='string'||!pattern||typeof replacement!=='string')continue;
       try{
        const mode=Number(r.substituteRegex??r.substitute_regex);
        const source=mode===1||mode===2?substitute(pattern,mode===2):pattern;
        const parts=source.match(/^\/([\s\S]*)\/([dgimsuy]*)$/);
        const regex=parts?new RegExp(parts[1],parts[2]):new RegExp(source,'g');
        const trim=r.trim_strings??r.trimStrings??[];
        value=value.replace(regex,(...args:any[])=>{
         const named=typeof args[args.length-1]==='object'?args[args.length-1]:null;
         const result=replacement.replace(/<div data-mm-layout="(\d+)"><\/div>|\{\{match\}\}|\$(\d+)|\$<([^>]+)>/gi,(_,layout,n,key)=>{
          if(layout!==undefined){
           const id=slots.push({layout:Number(layout),full:args[0]})-1;
           return '<div data-mm-slot="'+id+'"></div>';
          }
          const i=Number(n??0);
          let match=key?named?.[key]:i<args.length-(named?3:2)?args[i]:'';
          if(typeof match!=='string')return '';
          if(Array.isArray(trim))for(const part of trim)if(typeof part==='string'&&part)match=match.replaceAll(substitute(part),'');
          return match;
         });
         return substitute(result);
        });
       }catch{/* An invalid expression does not suppress the original floor. */}
      }
       for(const fn of apply){const next=fn(value,{title:row.title,index});if(typeof next==='string')value=next;}
       return {...row,text:value,slots};
      });
     }
     function paint(rows:any[],warning=''){
      if(version!==sequence)return;
      const html=rows.map((row,i)=>{
       const template=document.createElement('template');template.innerHTML=row.text;
       const used:Record<number,Layout>={};
       for(const place of template.content.querySelectorAll<HTMLElement>('[data-mm-slot]')){
        const slot=row.slots?.[Number(place.dataset.mmSlot)];
        const view=layouts[slot?.layout];
        if(!view||typeof slot.full!=='string'){place.removeAttribute('data-mm-slot');continue;}
        place.textContent=slot.full;
        place.dataset.mmSlot=String(slot.layout);
        used[slot.layout]=view;
       }
       const card=row.text!==data.rows[i].text&&!!template.content.querySelector('style,[class],[style],[id],[data-mm-slot],[data-mm-html],img[src^="data:image/" i]');
       const div=inert.createElement('div');
       for(const node of template.content.childNodes)div.append(clean(node,card));
       return card?{markup:div.innerHTML,layouts:used}:div.innerHTML;
      });
      port.postMessage({seq:data.seq,html});
     }
     if(!rules.length&&!scripts.length){paint(data.rows);return;}
     const program='const apply=[];const registerRoomDisplay=fn=>{if(typeof fn==="function")apply.push(fn)};'+scripts.map(s=>'(()=>{'+s.content+'\n})();').join('\n')+';onmessage=({data})=>postMessage(('+transform.toString()+')(data.rows,data.rules,apply,data.names));';
     let worker:Worker|undefined;
     const stop=()=>{clearTimeout(timer);worker?.terminate();};
     const fallback=()=>{stop();paint(data.rows,'房间显示规则未能完成，已显示原文。');};
     const timer=setTimeout(fallback,1200);
     previous=stop;
     try{
      // In a sandbox with an opaque origin WebKit rejects a blob worker.
      // Keep the worker inside this sandbox. No room code runs in the host.
      worker=new Worker('data:text/javascript;charset=utf-8,'+encodeURIComponent(program));
      worker.onerror=fallback;
      worker.onmessage=event=>{const rows=event.data;stop();if(Array.isArray(rows)&&rows.length===data.rows.length&&rows.every(r=>typeof r?.text==='string'))paint(rows);else fallback();};
      worker.postMessage({rows:data.rows,rules,names:data.names});
     }catch{fallback();}

    };
   });
 };

 // A styled display rule needs its stylesheet, classes and embedded art. Never
 // insert those into Tavern. Only this helper and the local presenters run in the opaque
 // document. Markup arrives as data after the CSP and bootstrap are in place.
 function cardPage(nonce:string,draw:Record<string,(root:ShadowRoot,block:any)=>void>,mountInserts:typeof mountRoomInserts){
  addEventListener('message',function mount(event){
   // A standalone installation sends from the parent. Tavern Helper sends
   // from its own sibling frame in the same chat. Require the fresh nonce
   // and the private port in both cases, and ignore unrelated windows.
   const sender=event.source as Window|null;
   if(event.data!==nonce||!event.ports[0]||!sender||sender!==parent&&sender.parent!==parent)return;
   removeEventListener('message',mount);
   const port=event.ports[0],root=document.querySelector('main')!;
   port.onmessage=({data})=>{
    port.onmessage=null;
    document.body.style.color=data.color;
    document.body.style.font=data.font;
    document.body.dir=data.dir;
    const sheet=document.createElement('template');
    sheet.innerHTML=data.markup;
    // Do not let one fenced HTML card's body or button selectors reach the
    // other cards, even briefly while mounting the message.
    for(const node of sheet.content.querySelectorAll<HTMLElement>('div[data-mm-html]')){
     const shadow=node.attachShadow({mode:'open'});
     const frameBody=document.createElement('body');
     frameBody.style.cssText='display:flow-root;margin:0;white-space:normal';
     while(node.firstChild)frameBody.append(node.firstChild);
     shadow.append(frameBody);
    }
    root.replaceChildren(sheet.content);
    for(const slot of root.querySelectorAll<HTMLElement>('div[data-mm-slot]')){
     const view=data.layouts[Number(slot.dataset.mmSlot)];
     if(!view)continue;
     const full=slot.textContent??'';
     const pair=full.trim().match(/^<([^\s>]+)(?:\s[^>]*)?>([\s\S]*)<\/\1\s*>$/iu);
     const block={full,body:pair?.[2].trim()??full,tag:view.tag,player:data.player};
     slot.replaceChildren();
     const scope=slot.attachShadow({mode:'open'});
     try{
      if(!Object.hasOwn(draw,view.kind))throw Error();
      const style=document.createElement('style');
      style.textContent=':host{display:flow-root;white-space:normal}body{margin:0;display:flow-root}'+view.css.replace(/:root\b/g,':host');
      const surface=document.createElement('body');
      surface.innerHTML=view.markup;
      scope.append(style,surface);
      draw[view.kind](scope,block);
     }catch{
      // A different template must not erase this section or its neighbours.
      const text=document.createElement('div');
      text.style.whiteSpace='pre-wrap';text.textContent=block.body;
      scope.replaceChildren(text);
     }
    }
    // The native editor can replace the entire message node when a tag is
    // saved. Restore a reader's disclosure state only for this same take.
    if(data.folds){
     const roots=[root,...Array.from(root.querySelectorAll('[data-mm-slot],[data-mm-html]'),n=>n.shadowRoot)];
     let index=0;
     for(const part of roots)if(part)for(const fold of part.querySelectorAll('details')){
      const key=(index++)+'|'+(fold.querySelector('summary')?.textContent??'');
      if(data.folds.has(key))fold.open=data.folds.get(key);
      fold.addEventListener('toggle',()=>port.postMessage({fold:key,open:fold.open}));
     }
    }
    if(data.inlays){
     const live=mountInserts(root,data.inlays);
     port.onmessage=event=>live.update(event.data);
     addEventListener('pagehide',()=>live.dispose(),{once:true});
    }
    let height=-1;
    const observer=new ResizeObserver(()=>{
     const h=Math.ceil(root.getBoundingClientRect().height);
     if(height!==h){height=h;port.postMessage(h);}
    });
    observer.observe(root,{box:'border-box'});
   };
  });
 }
 function randomNonce(){
  const bytes=new Uint8Array(16);
  lib.crypto.getRandomValues(bytes);
  return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
 }
 type Folds=Map<string,boolean>;
 type CardHandle={folds?:Folds,markup:string,revision?:string,port?:MessagePort,inlays?:Inlays};
 const cards=new Map<HTMLIFrameElement,CardHandle>();
 const inline=new Map<HTMLElement,{value:string,inlays:Inlays,live:ReturnType<typeof mountRoomInserts>}>();
 function dropInline(body:HTMLElement){
  inline.get(body)?.live.dispose();
  inline.delete(body);
 }
 function paintPlain(body:HTMLElement,value:string,inlays?:Inlays){
  const old=inline.get(body);
  if(inlays&&old&&old.value===value&&old.live.intact()){
   if(!sameInlays(old.inlays,inlays)){old.live.update(inlays);old.inlays=inlays;}
   return;
  }
  if(old)dropInline(body);
  if(old||body.innerHTML!==value)body.innerHTML=value;
  if(inlays)inline.set(body,{value,inlays,live:mountRoomInserts(body,inlays)});
 }
 function releaseCards(all=false){
  for(const body of inline.keys())if(all||!body.isConnected)dropInline(body);
  for(const [el,handle] of cards){
   if(!all&&el.isConnected)continue;
   handle.port?.close();el.onload=null;cards.delete(el);
   if(all)el.remove();
  }
 }
 function paintCard(body:HTMLElement,{markup,layouts}:Card,inlays?:Inlays,folds?:Folds){
  if(inline.has(body))dropInline(body);
  const prior=body.firstElementChild as HTMLIFrameElement;
  const priorCard=cards.get(prior);
  if(priorCard&&priorCard.folds===folds&&priorCard.revision===revision&&priorCard.markup===markup&&priorCard.inlays?.prefix===inlays?.prefix){
   if(inlays&&!sameInlays(priorCard.inlays,inlays)){
    if(priorCard.inlays)priorCard.port?.postMessage(changedSlots(priorCard.inlays,inlays));
    priorCard.inlays=inlays;
   }
   return;
  }
  const nonce=randomNonce(),el=doc.createElement('iframe');
  const handle:CardHandle={markup,revision,inlays,folds};
  cards.set(el,handle);
  el.setAttribute('sandbox','allow-scripts');
  el.title='房间正则排版';
  el.referrerPolicy='no-referrer';
  el.style.cssText='display:block;border:0;width:100%;min-width:0;max-width:none;max-height:none;height:1px;background:transparent;';
  el.onload=()=>{
   if(!cards.has(el)||!active()||!el.isConnected)return;
   const channel=new MessageChannel(),style=lib.getComputedStyle(body);
   handle.port?.close();handle.port=channel.port1;
   handle.port.onmessage=({data})=>{
    if(!cards.has(el))return;
    if(Number.isFinite(data)&&data>=0)el.style.height=data+'px';
    else if(typeof data?.fold==='string'&&typeof data.open==='boolean')folds?.set(data.fold,data.open);
   };
   el.contentWindow?.postMessage(nonce,'*',[channel.port2]);
   handle.port.postMessage({markup,layouts,folds,inlays:handle.inlays,player:context().name1,font:style.font,color:style.color,dir:style.direction});
  };
  const policy="default-src 'none'; style-src 'unsafe-inline'; img-src data:"+(inlays?" blob:; media-src blob:":"")+"; script-src 'nonce-"+nonce+"'; base-uri 'none'; form-action 'none'";
  // Only locally bundled code is eligible for the nonce. No room value
  // (including component name, CSS, markup or floor text) enters srcdoc.
  const kinds=new Set(Object.values(layouts).map(x=>x.kind));
  const local=Object.entries(presenters).filter(([key])=>kinds.has(key)).map(([key,fn])=>key+':'+fn.toString()).join(',');
  // The chat owns vertical scrolling. A temporary scrollbar inside the
  // auto-sized frame changes its width and makes wrapped lines oscillate.
  // Keep wide content scrollable within the measured box, including its bar.
  const frameCss='html,body{margin:0;padding:0;background:transparent}html{overflow-y:hidden}body>main{display:flow-root;overflow-x:auto;overflow-wrap:anywhere;white-space:pre-line}img{max-width:100%}';
  el.srcdoc='<meta http-equiv="Content-Security-Policy" content="'+policy+'"><style>'+frameCss+'</style><main></main><script nonce="'+nonce+'">('+cardPage.toString()+')('+JSON.stringify(nonce)+',{'+local+'},'+(inlays?mountRoomInserts.toString():'null')+')</script>';
  body.replaceChildren(el);
 }
 let frame:HTMLIFrameElement|null=null,port:MessagePort|null=null,binding:any=null;
 let sequence=0,revision:string|undefined,rows:any[]=[],html:(string|Card)[]=[];
 let observer:MutationObserver|null=null;
 function active(){
  const c=context();
  return binding && c?.characters[c.characterId]?.avatar===binding.chatRef.avatar &&
    c.getCurrentChatId()===binding.chatRef.chatId && c.chatMetadata?.miemie_room_id===binding.roomId;
 }
 let queued=false;
 const inserts=createRoomInserts(()=>{
  if(!binding||queued)return;
  queued=true;queueMicrotask(()=>{queued=false;collect();});
 },randomNonce);
 function collect(){
  releaseCards();
  if(!active())return;
  const c=context();
  const text=(m:any)=>m.extra?.miemie_room_opening?binding.opening:m.mes;
  const key=binding.hash??binding.roomId;
  const rulesChanged=revision!==key;
  const branch=c.chatMetadata?.miemie_lobby_branch??null;
  const differs=(r:any,m:any)=>!r||r.raw!==text(m)||r.user!==!!m.is_user||r.title!==m.name||
   r.room!==binding.roomId||r.branch!==branch||r.revision!==(m.extra?.miemie_lobby_display_revision??0)||r.resultId!==m.extra?.miemie_lobby_result||r.variant!==(m.extra?.miemie_lobby_variant??0);
  if(port&&(rulesChanged||inserts.changed||rows.length!==c.chat.length||rows.some((r,i)=>differs(r,c.chat[i])))){
   let reflow=rulesChanged||rows.length!==c.chat.length;
   rows=c.chat.map((m:any,index:number)=>{
    const last=rows[index],raw=text(m),resultId=m.extra?.miemie_lobby_result,variant=m.extra?.miemie_lobby_variant??0;
    const changed=differs(last,m),floorRevision=m.extra?.miemie_lobby_display_revision??0;
    if(!rulesChanged&&!changed&&!inserts.pending(resultId))return last;
    const sameTake=!rulesChanged&&resultId&&last?.resultId===resultId&&last.room===binding.roomId&&last.branch===branch&&last.variant===variant;
    const folds=resultId?(sameTake?last.folds:new Map()):undefined;
    const {value,inlays}=inserts.resolve(binding.roomId,raw,{resultId,variant,branch,revision:floorRevision},sameTake?last.inlays:undefined);
    if(changed||last.text!==value)reflow=true;
    return {index,user:!!m.is_user,text:value,title:m.name,raw,resultId,variant,room:binding.roomId,branch,revision:floorRevision,inlays,folds};
   });
   inserts.consumed();
   revision=key;
   if(reflow){
    html=[];++sequence;
    // The regex worker sees only ordinary display text and opaque positions.
    // Keep packet contents, destinations and attachment bytes on this side.
    if(rows.length||rulesChanged)port.postMessage({seq:sequence,...(rulesChanged?{rules:binding.rules??[],scripts:binding.displayScripts??[]}:{}),
     names:{user:c.name1??'',char:binding.character??''},rows:rows.map(({index,user,text,title})=>({index,user,text,title}))});
   }
  }
  if(!html.length)return;
  for(const el of doc.querySelectorAll<HTMLElement>('#chat > .mes[mesid]')){
   const index=Number(el.getAttribute('mesid')),body=el.querySelector<HTMLElement>('.mes_text');
   const value=html[index];
   if(!body||value===undefined||el.querySelector('textarea'))continue;
   if(typeof value!=='string')paintCard(body,value,rows[index].inlays,rows[index].folds);
   else paintPlain(body,value,rows[index].inlays);
  }
 }
 function close(){
  observer?.disconnect();observer=null;port?.close();port=null;frame?.remove();frame=null;
  const restore=active();binding=null;html=[];rows=[];revision=undefined;++sequence;
  releaseCards(true);
  if(restore){const c=context();for(const el of doc.querySelectorAll('#chat > .mes[mesid]')){
    const i=Number(el.getAttribute('mesid'));if(c.chat[i])c.updateMessageBlock?.(i,c.chat[i]);
  }}
 }
 function sync(next:any){
  if(!next){if(binding)close();return;}
  binding=next;
  if(!frame){
   // Allocate the sandbox's CSP and message nonce only when the frame is needed.
   const nonce=randomNonce();
   const f=frame=doc.createElement('iframe');f.hidden=true;f.setAttribute('aria-hidden','true');
   f.style.display='none';f.setAttribute('sandbox','allow-scripts');
   f.onload=()=>{
    if(frame!==f)return;
    port?.close();
    const channel=new MessageChannel();port=channel.port1;
    port.onmessage=({data})=>{if(frame!==f||!active()||data.seq!==sequence||!Array.isArray(data.html)||data.html.length!==rows.length)return;
     html=data.html.map((value:any)=>typeof value==='string'?format(value):value);collect();};
    f.contentWindow?.postMessage(nonce,'*',[channel.port2]);revision=undefined;collect();
   };
   f.srcdoc='<meta http-equiv="Content-Security-Policy" content="default-src '+ "'none'; script-src 'nonce-"+nonce+"'; worker-src data:; base-uri 'none'"+'"><script nonce="'+nonce+'">('+renderer.toString()+')('+JSON.stringify(nonce)+','+readRoomLayouts.toString()+')</script>';
   doc.body.append(f);
   const chat=doc.querySelector('#chat');
   if(chat){observer=new MutationObserver(collect);observer.observe(chat,{childList:true,subtree:true,characterData:true});}
  }
  collect();
 }
 return {sync,close,presentFloor:inserts.presentFloor};
}
