import {easeIn,easeOut} from './presentation/dialog-motion';

export function createRoomOverlay(host: Window, panel: HTMLElement, frame: HTMLElement) {
  const doc = panel.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'mm-room-overlay';
  root.hidden = true;
  root.innerHTML = '<div class="mm-room-scrim" aria-hidden="true"></div><section class="mm-room-sheet" role="dialog" aria-modal="true" aria-labelledby="mm-room-page-title"></section>';
  panel.append(root);
  const scrim = root.firstElementChild as HTMLElement;
  const sheet = root.lastElementChild as HTMLElement;
  let origin: DOMRect | null = null;
  let trigger = '';
  let animations: Animation[] = [];
  let closing = false;
  root.addEventListener('keydown',event=>{
    if(event.key!=='Tab')return;
    const controls=[...sheet.querySelectorAll<HTMLElement>('button:not([disabled]), summary, a[href]')]
      .filter(element=>element.getClientRects().length>0);
    if(!controls.length)return;
    const index=controls.indexOf(doc.activeElement as HTMLElement);
    const boundary=event.shiftKey?index<=0:index<0||index===controls.length-1;
    if(boundary){event.preventDefault();controls[event.shiftKey?controls.length-1:0].focus();}
  });

  function stop() {
    for (const animation of animations) animation.cancel();
    animations = [];
  }

  function play(opening: boolean, anchor: DOMRect) {
    const current = animations.length ? host.getComputedStyle(sheet) : null;
    const start = current ? {transform:current.transform,opacity:current.opacity} : null;
    const scrimOpacity = current ? host.getComputedStyle(scrim).opacity : 1;
    stop();
    if (host.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof sheet.animate !== 'function') return;
    const rect = sheet.getBoundingClientRect();
    if (!rect.width || !rect.height || !anchor.width || !anchor.height) return;
    const x = anchor.left + anchor.width / 2 - rect.left - rect.width / 2;
    const y = anchor.top + anchor.height / 2 - rect.top - rect.height / 2;
    const scale = Math.max(.12, Math.min(.65, anchor.width / rect.width, anchor.height / rect.height));
    const near = { transform: `translate(${x}px, ${y}px) scale(${scale})`, opacity: .15 };
    const far = { transform: 'none', opacity: 1 };
    const timing = {duration:opening?300:210,easing:opening?easeOut:easeIn,fill:'both' as const};
    animations = [
      sheet.animate(opening?[near,far]:[start??far,near],timing),
      scrim.animate(opening?[{opacity:0},{opacity:1}]:[{opacity:scrimOpacity},{opacity:0}],timing),
    ];
    return Promise.allSettled(animations.map(animation=>animation.finished));
  }

  function reset() {
    stop();
    root.hidden = true;
    sheet.replaceChildren();
    frame.inert = false;
    closing = false;
    origin = null;
    trigger = '';
  }

  return {
    sheet,scrim,
    isClosing:()=>closing,
    open(anchor: DOMRect, action: string) {
      origin = anchor;
      trigger = action;
      root.hidden = false;
      frame.inert = true;
      const motion=play(true,anchor);
      const running=animations;
      if(motion)void motion.then(()=>{if(animations===running)stop();});
      sheet.querySelector<HTMLElement>('#mm-room-page-title')?.focus({preventScroll:true});
    },
    async close() {
      if (root.hidden || closing || !origin) return false;
      closing = true;
      const action = trigger;
      const target=Array.from(frame.querySelectorAll<HTMLElement>('[data-act]')).find(node=>node.dataset.act===action);
      const motion=play(false,target?.getBoundingClientRect() ?? origin);
      const running=animations;
      if(motion)await motion;
      if(animations!==running||!closing)return false;
      reset();
      (target?.isConnected?target: panel).focus({preventScroll:true});
      return true;
    },
    reset,
  };
}
