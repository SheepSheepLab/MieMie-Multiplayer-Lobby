// Runs inside the opaque rendering frame, never in the player's document.
// Packaged templates are data. Discard all supplied programs before sending
// rules to the regex worker. Only built-in presenters may add interaction.
export function readRoomLayouts(input:any[],clean:(node:Node,card:boolean,controls?:boolean)=>Node){
 const layouts:{kind:string,tag:string,markup:string,css:string}[]=[];
 const rules=input.map((r:any)=>{
  const replacement=r.replace_string??r.replaceString;
  if(typeof replacement!=='string')return r;
  // Keep outer wrappers (for example a combat report's summary) in place.
  // The enclosed document gets its own CSS scope and its own occurrence.
  const rendered=replacement.replace(/\x60{3}html[ \t]*\r?\n([\s\S]*?)\x60{3}/gi,(original,fragment:string)=>{
   if(!/<[a-z][^>]*>/i.test(fragment))return original;
   const tpl=document.createElement('template');
   tpl.innerHTML=fragment;
   const payload=tpl.content.querySelector('script[id="mafxPayload"]');
   const locator=tpl.content.querySelector('.locator-capsules .locator-source');
   if(!payload&&!locator){
    // Static HTML from any preset follows the same sanitizer. Script-only
    // fragments retain their matched text instead of becoming blank.
    const copy=tpl.content.cloneNode(true) as DocumentFragment;
    copy.querySelectorAll('title,script,style,template,noscript').forEach(x=>x.remove());
    if(!copy.textContent?.trim()&&!copy.querySelector('img,hr,br')&&tpl.content.querySelector('script'))return '$0';
    return '<div data-mm-html="">'+fragment+'</div>';
   }
   const tag=replacement.match(/data-(?:mafx-tag|miemie-reading)=["']([^"']+)["']/i)?.[1]??'';
   let kind='',markup='',css='';
   if(locator)kind='locator';
   else try{
    const bytes=Uint8Array.from(atob(payload?.textContent??''),letter=>letter.charCodeAt(0));
    const spec=JSON.parse(new TextDecoder().decode(bytes));
    if(typeof spec.markup!=='string'||typeof spec.css!=='string')throw Error();
    tpl.innerHTML=spec.markup;
    const out=document.createElement('template');
    for(const node of tpl.content.childNodes)out.content.append(clean(node,true,true));
    const view=out.content;
    if(view.querySelector('#miemie-output-preview'))kind='reading';
    else if(view.querySelector('#miemie-affinity-final'))kind='affinity';
    else if(view.querySelector('#miemie-wlog-dossier'))kind='report';
    else if(view.querySelector('#miemie-status-adaptive'))kind='status';
    else if(view.querySelector('.ss-fold'))kind='profiles';
    else if(view.querySelector('main[data-reader="combat_driver"]'))kind='combat';
    else if(view.querySelector('#mafx-choice-stage'))kind='choices';
    else if(view.querySelector('main')&&tag==='lore_search')kind='lore';
    if(kind){markup=out.innerHTML;css=spec.css;}
   }catch{/* Unknown or malformed interactive layout: preserve the matched text. */}
   const index=layouts.push({kind,tag,markup,css})-1;
   return '<div data-mm-layout="'+index+'"></div>';
  });
  if(rendered===replacement)return r;
  return {...r,replaceString:rendered,replace_string:rendered};
 });
 return {layouts,rules};
}
