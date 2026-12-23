// Feedback belongs to the command, never to the room or round error channel.
// Each group owns one receipt. A late clipboard promise cannot supersede a newer click.
export function createActionReceipt(){
 let revision=0;
 let active:{anchor:()=>HTMLElement|null,button:HTMLElement,badge:HTMLElement,status:HTMLElement,timer:number}|undefined;
 function clear(){
  ++revision;
  if(!active)return;
  active.button.ownerDocument.defaultView?.clearTimeout(active.timer);
  active.button.removeAttribute('data-mm-receipt');
  active.badge.remove();
  active.status.remove();
  active=undefined;
 }
 function attach(button:HTMLElement,badge:HTMLElement,status:HTMLElement){
  // Keep the live region outside the button so its accessible name stays stable.
  button.before(status);
  button.setAttribute('data-mm-receipt','');
  button.prepend(badge);
 }
 function begin(anchor:()=>HTMLElement|null){
  clear();
  const request=revision;
  const target=()=>request===revision?anchor():null;
  function show(label:string,description=label,failed=false){
   const button=target();
   if(!button?.isConnected||active)return;
   const doc=button.ownerDocument;
   const badge=doc.createElement('span');
   badge.className='mm-command-badge';
   badge.setAttribute('aria-hidden','true');
   badge.toggleAttribute('data-failed',failed);
   badge.textContent=label;
   const status=doc.createElement('span');
   status.className='mm-command-status';
   status.setAttribute('role','status');
   status.setAttribute('aria-atomic','true');
   attach(button,badge,status);
   status.textContent=description;
   const timer=doc.defaultView!.setTimeout(()=>{if(request===revision)clear();},1800);
   active={anchor,button,badge,status,timer};
  }
  return {target,show};
 }
 // A roster or round update can replace a button without changing its meaning.
 // Move the existing badge to its replacement without extending its lifetime.
 function reconcile(){
  if(!active)return;
  const button=active.anchor();
  if(!button?.isConnected){clear();return;}
  if(button===active.button&&active.badge.parentNode===button)return;
  active.button.removeAttribute('data-mm-receipt');
  attach(button,active.badge,active.status);
  active.button=button;
 }
 return {begin,clear,reconcile};
}
