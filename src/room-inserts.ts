// A presentation is a local view over the packets the current player has
// already received. The room, worker and transcript never get these nodes.
type Floor = {branch:string|null, resultId:string, variant:number, revision:number};
type Part = string|Blob;
type Insert = {start:number, end:number, parts:Part[], label:string, kind:string};
type Project = (view:{text:string,message:Floor,hostId:string,packets:readonly any[]})=>unknown;
type Scope = {roomId:string, hostId:string}|null;
export type Inlays = {prefix:string, items:Insert[]};

function boundary(text:string,n:number){
 return Number.isSafeInteger(n)&&n>=0&&n<=text.length&&
   !(n>0&&n<text.length&&/[\ud800-\udbff]/.test(text[n-1])&&/[\udc00-\udfff]/.test(text[n]));
}

function normalize(text:string,raw:any):Insert|null{
 if(!raw)return null;
 const {start,end=start,parts,label='',kind='inline'}=raw;
 if(!boundary(text,start)||!boundary(text,end)||end<start||
   !Array.isArray(parts)||typeof label!=='string'||typeof kind!=='string')return null;
 // A File may originate in another Tavern Helper frame. A native getter
 // checks its brand across realms without reading or copying its contents.
 for(const part of parts){
  if(typeof part==='string')continue;
  try{Object.getOwnPropertyDescriptor(Blob.prototype,'size')!.get!.call(part);}
  catch{return null;}
 }
 return {start,end,parts:[...parts],label,kind};
}

function identical(item:Insert,next:Insert){
 return item.kind===next.kind&&item.label===next.label&&item.parts.length===next.parts.length&&
   item.parts.every((part,k)=>part===next.parts[k]);
}

export function sameInlays(a?:Inlays,b?:Inlays){
 return a===b||!!a&&!!b&&a.prefix===b.prefix&&a.items.length===b.items.length&&a.items.every((item,i)=>identical(item,b.items[i]));
}

// Structured cloning a Blob changes object identity. Omit intact slots so
// one new picture cannot restart an existing player or invalidate its URL.
export function changedSlots(before:Inlays,next:Inlays){
 const items:Insert[]=[];
 next.items.forEach((item,i)=>{
  if(!before.items[i]||!identical(item,before.items[i]))items[i]=item;
 });
 return {prefix:next.prefix,items};
}

export function createRoomInserts(schedule:()=>void,random:()=>string){
 const providers=new Set<(text:string,message:Floor,room:string)=>Insert[]>();
 const dirty=new Set<string>();
 let all=false;
 const invalidate=(id?:string)=>{if(id)dirty.add(id);else all=true;schedule();};
 function presentFloor(project:Project,scope:()=>Scope){
  const byFloor=new Map<string,Map<string,any>>(),ids=new Map<string,string>();
  const provider=(text:string,message:Floor,room:string)=>{
   const active=scope();
   if(!active||active.roomId!==room)return [];
   const packets=[];
   for(const p of byFloor.get(message.resultId)?.values()??[]){
    if(p.message.variant===message.variant&&p.message.branch===message.branch)packets.push(p);
   }
   const list=project({text,message:{...message},hostId:active.hostId,packets});
   if(!Array.isArray(list))return [];
   const items:Insert[]=[];
   for(const raw of list){
    const item=normalize(text,raw);
    if(item)items.push(item);
   }
   return items;
  };
  providers.add(provider);
  invalidate();
  return {
   receive(packet:any){
    const id=packet.message?.resultId;
    if(!id||!providers.has(provider))return;
    let entries=byFloor.get(id);
    if(!entries)byFloor.set(id,entries=new Map());
    ids.set(packet.id,id);entries.set(packet.id,packet);
    invalidate(id);
   },
   forget(key:string){
    const id=ids.get(key);
    if(!id)return;
    ids.delete(key);
    const entries=byFloor.get(id)!;
    entries.delete(key);
    if(!entries.size)byFloor.delete(id);
    invalidate(id);
   },
   reset(){ids.clear();byFloor.clear();invalidate();},
   release(){if(providers.delete(provider)){ids.clear();byFloor.clear();invalidate();}},
  };
 }
 function resolve(room:string,text:string,message:Floor,previous?:Inlays){
  const items:Insert[]=[];
  if(message.resultId&&typeof text==='string')for(const provider of providers){
   try{for(const item of provider(text,message,room))items.push(item);}
   catch{console.warn('[咩咩联机大厅] 一项本地楼层排版未完成');}
  }
  if(!items.length)return {value:text,inlays:undefined};
  const prefix=previous?.prefix??'\ue000'+random()+'\ue001';
  const used:Insert[]=[];
  let value='',cursor=0;
  for(const item of items.sort((a,b)=>a.start-b.start||a.end-b.end)){
   if(item.start<cursor)continue;
   value+=text.slice(cursor,item.start)+prefix+used.length+'\ue002';
   cursor=item.end;
   used.push(item);
  }
  return {value:value+text.slice(cursor),inlays:{prefix,items:used}};
 }
 return {presentFloor,resolve,
  get changed(){return all||!!dirty.size;},
  pending:(id:string)=>all||dirty.has(id),
  consumed(){all=false;dirty.clear();},
 };
}

// Self-contained: the same local function also runs inside an opaque card.
// Only text nodes can claim positions. Never interpret an attachment as HTML,
// a URL, a selector, a script, or a replacement for an attribute.
export function mountRoomInserts(root:HTMLElement,initial:Inlays){
 const doc=root.ownerDocument,urls=doc.defaultView!.URL;
 const slots=new Map<number,{box:HTMLElement,urls:string[],last?:Insert}>();
 const prefix=initial.prefix;
 function mount(parent:Node){
  const walker=doc.createTreeWalker(parent,5);
  const texts:Text[]=[];
  let node:Node|null;
  while((node=walker.nextNode())){
   if(node.nodeType===1){
    const shadow=(node as Element).shadowRoot;
    if(shadow)mount(shadow);
   }else if(node.nodeValue?.includes(prefix))texts.push(node as Text);
  }
  for(const text of texts){
   const bits=text.data.split(prefix),frag=doc.createDocumentFragment();
   frag.append(bits.shift()!);
   for(const bit of bits){
    const ending=bit.indexOf('\ue002'),index=Number(bit.slice(0,ending));
    if(ending<1||!Number.isInteger(index)||!initial.items[index]){frag.append(bit);continue;}
    if(!slots.has(index)&&!text.parentElement?.closest('style,script,textarea,title')){
     const box=doc.createElement('span');
     slots.set(index,{box,urls:[]});frag.append(box);
    }
    frag.append(bit.slice(ending+1));
   }
   text.replaceWith(frag);
  }
 }
 function update(next:Inlays){
  for(const [i,slot] of slots){
   const item=next.items[i],last=slot.last;
   if(!item||last&&last.kind===item.kind&&last.label===item.label&&last.parts.length===item.parts.length&&
       last.parts.every((part,k)=>item.parts[k]===part))continue;
   const box=slot.box;
   box.replaceChildren();
   for(const src of slot.urls)urls.revokeObjectURL(src);
   slot.urls=[];slot.last=item;
   box.dataset.mmRoomMedia=item.kind;
   box.dataset.order=String(i);
   box.hidden=!item.parts.length;
   for(const part of item.parts){
    if(typeof part==='string'){box.append(part);continue;}
    const type=part.type.toLowerCase().split(';')[0];
    const tag=type.startsWith('image/')&&!type.includes('svg')?'img':
      type.startsWith('audio/')?'audio':type.startsWith('video/')?'video':null;
    if(!tag){box.append(item.label||('name' in part?String(part.name):type));continue;}
    const media=doc.createElement(tag);
    if(tag==='img'){
     const img=media as HTMLImageElement;
     img.alt=item.label;img.decoding='async';
    }else{
     const player=media as HTMLMediaElement;
     player.controls=true;player.preload='metadata';
     if(item.label)player.setAttribute('aria-label',item.label);
    }
    media.style.cssText='display:block;width:100%;height:auto;max-width:100%;margin:.6em auto;border-radius:10px';
    if(tag==='audio')media.style.height='';
    const url=urls.createObjectURL(part);
    slot.urls.push(url);media.src=url;box.append(media);
   }
  }
 }
 mount(root);update(initial);
 // A summary rule may consume all markers. In that case there is no box
 // whose removal would tell us the host replaced the formatted message.
 const first=root.firstChild;
 return {update,
  intact:()=>{
   if(!slots.size)return first===root.firstChild;
   for(const slot of slots.values())if(!slot.box.isConnected)return false;
   return true;
  },
  dispose(){for(const slot of slots.values())for(const src of slot.urls)urls.revokeObjectURL(src);slots.clear();},
 };
}
