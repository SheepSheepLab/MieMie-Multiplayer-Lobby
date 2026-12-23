import {createDialogMotion} from './presentation/dialog-motion';

export function createRoomOverlay(parent: HTMLElement, previousPage: HTMLElement, className = '', titleId = 'mm-room-page-title') {
  const doc = parent.ownerDocument;
  const root = doc.createElement('div');
  root.className = 'mm-room-overlay';
  root.hidden = true;
  root.innerHTML = `<div class="mm-room-scrim" aria-hidden="true"></div>
    <section class="mm-room-sheet ${className}" role="dialog" aria-modal="true" aria-labelledby="${titleId}" tabindex="-1">
      <div class="mm-room-page-view mm-lobby-dock-surface"></div>
    </section>`;
  parent.append(root);
  const scrim = root.firstElementChild as HTMLElement;
  const container = root.lastElementChild as HTMLElement;
  const sheet = container.firstElementChild as HTMLElement;
  let trigger: HTMLElement | undefined;
  let action: string | undefined;
  let origin: DOMRect | undefined;
  let closing = false;
  let resolveClose: ((closed: boolean) => void) | undefined;
  const backdropMotion = createDialogMotion(scrim,true);
  const pageMotion = createDialogMotion(container,true,()=>{
    if (!origin?.width || !origin.height) return {opacity:0,transform:'none'};
    const box = container.getBoundingClientRect();
    if(!box.width||!box.height)return {opacity:0,transform:'none'};
    const x = origin.left + (origin.width-box.width)/2-box.left;
    const y = origin.top + (origin.height-box.height)/2-box.top;
    const scale = Math.max(.12,Math.min(.65,origin.width/box.width,origin.height/box.height));
    return {opacity:.15,transform:`translate(${x}px,${y}px) scale(${scale})`};
  });

  root.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || !sheet.contains(event.target as Node) || sheet.inert) return;
    const controls = [...sheet.querySelectorAll<HTMLElement>('button, input, textarea, select, summary, a[href], [tabindex="0"]')]
      .filter(element => element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length > 0);
    const index = controls.indexOf(doc.activeElement as HTMLElement);
    const boundary = event.shiftKey ? index <= 0 : index < 0 || index === controls.length - 1;
    if (boundary) {
      event.preventDefault();
      (controls[event.shiftKey ? controls.length - 1 : 0] ?? container).focus();
    }
  });
  function focusTitle() {
    (sheet.querySelector<HTMLElement>('#'+titleId) ?? container).focus({preventScroll:true});
  }
  function reset() {
    backdropMotion.reset();
    pageMotion.reset();
    if (!root.hidden) previousPage.inert = false;
    root.hidden = true;
    sheet.replaceChildren();
    trigger = undefined;
    action = undefined;
    origin = undefined;
    closing = false;
    const resolve = resolveClose;
    resolveClose = undefined;
    resolve?.(false);
  }

  return {
    sheet,container,scrim,focusTitle,
    isOpen:()=>!root.hidden,
    isClosing:()=>closing,
    open(source: HTMLElement, anchor = source.getBoundingClientRect()) {
      trigger = source;
      action = source.dataset.act;
      origin = anchor;
      root.hidden = false;
      previousPage.inert = true;
      backdropMotion.enter();
      pageMotion.enter();
      focusTitle();
    },
    close() {
      if (root.hidden || closing) return Promise.resolve(false);
      closing = true;
      return new Promise<boolean>(resolve => {
        resolveClose = resolve;
        const target = trigger?.isConnected ? trigger : action
          ? [...previousPage.querySelectorAll<HTMLElement>('[data-act]')].find(node=>node.dataset.act===action)
          : null;
        if(target)origin=target.getBoundingClientRect();
        backdropMotion.exit(()=>{});
        pageMotion.exit(() => {
          resolveClose = undefined;
          reset();
          (target?.isConnected ? target : parent).focus({preventScroll:true});
          resolve(true);
        });
      });
    },
    reset,
    dispose() {reset();root.remove();},
  };
}
