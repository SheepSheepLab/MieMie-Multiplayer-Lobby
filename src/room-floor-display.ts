// Room code runs without access to the host. Only its sanitized output is
// applied to SillyTavern's existing message bodies.
export function createRoomFloorDisplay(doc:Document,context:()=>any){
 const lib=doc.defaultView as any;
 const markdown=lib.showdown&&new lib.showdown.Converter({simpleLineBreaks:true,tables:true,literalMidWordUnderscores:true});
 function format(html:string){
  if(!markdown||!lib.DOMPurify)return html;
  return lib.DOMPurify.sanitize(markdown.makeHtml(html),{ALLOWED_TAGS:['div','span','p','b','i','em','strong','u','br','details','summary','ul','ol','li','table','thead','tbody','tr','td','th','h1','h2','h3','hr','pre','code','blockquote','del'],ALLOWED_ATTR:['style']});
 }
 const nonce=crypto.randomUUID().replaceAll('-','');
 const renderer = function(handshake:string){
   let port:MessagePort;
   addEventListener('message',function boot(event){
    if(event.data!==handshake||!event.ports[0])return;
    removeEventListener('message',boot);port=event.ports[0];
    const permitted=new Set('DIV SPAN P B STRONG I EM U BR DETAILS SUMMARY UL OL LI TABLE THEAD TBODY TR TD TH H1 H2 H3 HR PRE CODE SECTION ARTICLE'.split(' '));
    function clean(node:Node):Node{
     if(node.nodeType===3)return document.createTextNode(node.textContent||'');
     const el=node as Element;
     if(!el.tagName||['SCRIPT','STYLE','IFRAME','OBJECT','TEMPLATE'].includes(el.tagName))return document.createTextNode('');
     const out=permitted.has(el.tagName)?document.createElement(el.tagName):document.createDocumentFragment();
     if(out instanceof HTMLElement && el instanceof HTMLElement){
      for(const prop of ['color','background-color','font-weight','font-style','text-align','text-decoration-line','border-color','border-style']){
       const value=el.style.getPropertyValue(prop);
       if(value && !/url\(|var\(/i.test(value))out.style.setProperty(prop,value);
      }
     }
     for(const child of el.childNodes)out.appendChild(clean(child));
     return out;
    }
    let rules:any[]=[],scripts:any[]=[],sequence=0,previous:(()=>void)|undefined;
    port.onmessage=({data})=>{
     if(data.rules)rules=data.rules;
     if(data.scripts)scripts=data.scripts;
     previous?.(); const version=++sequence;
     function transform(rows:any[],rules:any[],apply:any[]){
      return rows.map((row,index)=>{
       let value=row.text;
      for(const r of rules){
       if(r.disabled||r.enabled===false||r.promptOnly||r.destination?.display===false||r.source&&!r.source[row.user?'user_input':'ai_output']||Array.isArray(r.placement)&&!r.placement.includes(row.user?1:2))continue;
       const depth=rows.length-1-index;
       if((r.min_depth??r.minDepth??-1)>depth||((r.max_depth??r.maxDepth??-1)>=0&&(r.max_depth??r.maxDepth)<depth))continue;
       const pattern=r.find_regex??r.findRegex, replacement=r.replace_string??r.replaceString;
       if(typeof pattern!=='string'||!pattern||typeof replacement!=='string')continue;
       try{const parts=pattern.match(/^\/([\s\S]*)\/([dgimsuy]*)$/);
        value=value.replace(parts?new RegExp(parts[1],parts[2]):new RegExp(pattern,'g'),replacement);
       }catch{/* An invalid expression does not suppress the original floor. */}
      }
       for(const fn of apply){const next=fn(value,{title:row.title,index});if(typeof next==='string')value=next;}
       return {...row,text:value};
      });
     }
     function paint(rows:any[],warning=''){
      if(version!==sequence)return;
      const html=rows.map(row=>{
       const template=document.createElement('template');template.innerHTML=row.text;
       const div=document.createElement('div');
       for(const node of template.content.childNodes)div.append(clean(node));
       return div.innerHTML;
      });
      port.postMessage({seq:data.seq,html});
     }
     if(!rules.length&&!scripts.length){paint(data.rows);return;}
     const program='const apply=[];const registerRoomDisplay=fn=>{if(typeof fn==="function")apply.push(fn)};'+scripts.map(s=>'(()=>{'+s.content+'\n})();').join('\n')+';onmessage=({data})=>postMessage(('+transform.toString()+')(data.rows,data.rules,apply));';
     let worker:Worker|undefined,url='';
     const stop=()=>{clearTimeout(timer);worker?.terminate();if(url)URL.revokeObjectURL(url);url='';};
     const fallback=()=>{stop();paint(data.rows,'房间显示规则未能完成，已显示原文。');};
     const timer=setTimeout(fallback,1200);
     previous=stop;
     try{
      url=URL.createObjectURL(new Blob([program],{type:'text/javascript'}));worker=new Worker(url);
      worker.onerror=fallback;
      worker.onmessage=event=>{const rows=event.data;stop();if(Array.isArray(rows)&&rows.length===data.rows.length&&rows.every(r=>typeof r?.text==='string'))paint(rows);else fallback();};
      worker.postMessage({rows:data.rows,rules});
     }catch{fallback();}

    };
   });
 };

 let frame:HTMLIFrameElement|null=null,port:MessagePort|null=null,binding:any=null;
 let sequence=0,signature='',rows:any[]=[],html:string[]=[];
 let observer:MutationObserver|null=null;
 function active(){
  const c=context();
  return binding && c?.characters[c.characterId]?.avatar===binding.chatRef.avatar &&
    c.getCurrentChatId()===binding.chatRef.chatId && c.chatMetadata?.miemie_room_id===binding.roomId;
 }
 function collect(){
  if(!active())return;
  const c=context();
  const next=c.chat.map((m:any,index:number)=>({index,user:!!m.is_user,text:m.extra?.miemie_room_opening?binding.opening:m.mes,title:m.name}));
  const key=JSON.stringify([binding.hash,next]);
  if(signature!==key){
   signature=key;rows=next;html=[];++sequence;
   port?.postMessage({seq:sequence,rules:binding.rules,scripts:binding.displayScripts,rows});
  }
  if(!html.length)return;
  for(const el of doc.querySelectorAll<HTMLElement>('#chat > .mes[mesid]')){
   const index=Number(el.getAttribute('mesid')),body=el.querySelector<HTMLElement>('.mes_text');
   if(body && html[index]!==undefined && !el.querySelector('textarea') && body.innerHTML!==html[index]){
    body.innerHTML=html[index];
   }
  }
 }
 function close(){
  observer?.disconnect();observer=null;port?.close();port=null;frame?.remove();frame=null;
  const restore=active();binding=null;html=[];rows=[];signature='';++sequence;
  if(restore){const c=context();for(const el of doc.querySelectorAll('#chat > .mes[mesid]')){
    const i=Number(el.getAttribute('mesid'));if(c.chat[i])c.updateMessageBlock?.(i,c.chat[i]);
  }}
 }
 function sync(next:any){
  if(!next){if(binding)close();return;}
  binding=next;
  if(!frame){
   const f=frame=doc.createElement('iframe');f.hidden=true;f.setAttribute('aria-hidden','true');
   f.style.display='none';f.setAttribute('sandbox','allow-scripts');
   f.onload=()=>{
    if(frame!==f)return;
    const channel=new MessageChannel();port=channel.port1;
    port.onmessage=({data})=>{if(frame!==f||!active()||data.seq!==sequence||!Array.isArray(data.html)||data.html.length!==rows.length)return;
     html=data.html.map(format);collect();};
    f.contentWindow?.postMessage(nonce,'*',[channel.port2]);signature='';collect();
   };
   f.srcdoc='<meta http-equiv="Content-Security-Policy" content="default-src '+ "'none'; script-src 'nonce-"+nonce+"'; worker-src blob:; base-uri 'none'"+'"><script nonce="'+nonce+'">('+renderer.toString()+')('+JSON.stringify(nonce)+')</script>';
   doc.body.append(f);
   const chat=doc.querySelector('#chat');
   if(chat){observer=new MutationObserver(collect);observer.observe(chat,{childList:true,subtree:true,characterData:true});}
  }
  collect();
 }
 return {sync,close};
}
