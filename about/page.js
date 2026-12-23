// SPDX-License-Identifier: GPL-3.0-or-later
// Compiled into each independently installable script. All text is local;
// only following a visible external link leaves the panel.
export function mountMieMieAbout({panel, heading, image, beforeOpen}) {
  const empty = {isOpen:()=>false, back:()=>false, reset:()=>{}, dispose:()=>{}};
  if (!heading || !image || typeof __MIEMIE_ABOUT__ === 'undefined') return empty;
  const book = __MIEMIE_ABOUT__;
  const doc = panel.ownerDocument, host = doc.defaultView;
  const style = doc.createElement('style');
  style.textContent = [
    '[data-mm-about-avatar]{cursor:pointer;transition:filter .15s ease}',
    '[data-mm-about-avatar]:hover{filter:brightness(1.12)!important}',
    '[data-mm-about-avatar]:active{filter:brightness(.87)!important}',
    '[data-mm-about-trigger]{all:unset!important;display:block!important;position:relative!important;box-sizing:border-box!important;width:max-content!important;max-width:100%!important;padding-right:1.28em!important;white-space:nowrap!important;text-overflow:ellipsis!important;overflow:hidden!important;cursor:pointer!important;-webkit-tap-highlight-color:transparent!important;transition:filter .15s ease,opacity .15s ease!important}',
    '[data-mm-about-trigger]::before,[data-mm-about-trigger]::after{display:none!important}',
    '[data-mm-about-trigger] svg{display:block!important;position:absolute!important;top:50%!important;right:0!important;width:.93em!important;height:.93em!important;transform:translateY(-50%)!important;fill:none!important;stroke:currentColor!important;stroke-width:1.8!important;stroke-linecap:round!important;opacity:.65;pointer-events:none}',
    '@media(max-width:375px){[data-mm-about-trigger=polisher]{font-size:16px!important}}',
    '[data-mm-about-trigger]:hover svg,[data-mm-about-trigger]:focus-visible svg{opacity:1}',
    '[data-mm-about-trigger]:focus-visible{outline:2px solid currentColor!important;outline-offset:-1px!important;border-radius:4px!important}',
    '[data-mm-about-trigger]:hover{filter:brightness(1.16)!important}',
    '[data-mm-about-trigger]:active{opacity:.7!important}',
    '@media(prefers-reduced-motion:reduce){[data-mm-about-trigger],[data-mm-about-avatar]{transition:none!important}}',
  ].join('\n');
  const button = doc.createElement('button');
  button.type='button';
  button.dataset.mmAboutTrigger=book.theme;
  button.title='关于与许可';
  button.setAttribute('aria-label',book.name+' '+book.version+'，关于与许可');
  button.setAttribute('aria-haspopup','dialog');
  button.setAttribute('aria-expanded','false');
  const mark = doc.createElementNS('http://www.w3.org/2000/svg','svg');
  mark.setAttribute('viewBox','0 0 24 24');
  mark.setAttribute('aria-hidden','true');
  mark.innerHTML='<circle cx="12" cy="12" r="9.5"/><path d="M12 7.5h.01M11 11h1v5m-1 0h2"/>';
  button.append(...heading.childNodes,mark);
  heading.append(button);
  const priorTitle = image.getAttribute('title');
  image.title=button.title;
  image.dataset.mmAboutAvatar=book.theme;
  panel.append(style);

  const enterMs=220, exitMs=160;
  let current=null;
  function finish(page, restore) {
    if (current!==page) return;
    current=null;
    page.observer.disconnect();
    page.motion?.cancel();
    page.veil?.cancel();
    page.body?.cancel();
    page.layer.remove();
    for (const child of page.paused) child.inert=false;
    button.setAttribute('aria-expanded','false');
    if (restore && button.isConnected && !button.closest('[inert],[hidden]')) button.focus({preventScroll:true});
  }
  function reset() {
    if (current) finish(current,false);
  }
  function back() {
    const page=current;
    if (!page) return false;
    if (page.closing) return true;
    if (page.view!=='about') {
      page.show('about');
      return true;
    }
    page.closing=true;
    if (!page.motion?.currentTime || host.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish(page,true);
    } else {
      // Back can arrive during entry. Return from the frame already on screen.
      for (const animation of [page.motion,page.veil,page.body]) {
        animation.pause();
        animation.playbackRate=-enterMs/exitMs;
        animation.play();
      }
      page.motion.finished.then(()=>finish(page,true),()=>finish(page,false));
    }
    return true;
  }
  function open() {
    if (current || panel.hidden || panel.inert || button.closest('[hidden],[inert]')) return;
    beforeOpen?.();
    const layer=doc.createElement('div');
    layer.dataset.mmAbout=book.theme;
    layer.style.cssText='position:absolute!important;inset:0!important;z-index:10000!important;display:block!important;width:auto!important;height:auto!important;margin:0!important;padding:0!important;border:0!important;overflow:hidden!important;pointer-events:auto!important';
    // A separate root keeps Tavern themes and other scripts out of legal text.
    const root=layer.attachShadow({mode:'open'});
    const sheet=doc.createElement('style');
    sheet.textContent=book.css;
    const stage=doc.createElement('div');
    stage.className='stage '+book.theme;
    stage.innerHTML=book.shell;
    root.append(sheet,stage);
    const dialog=root.querySelector('.window'), title=root.querySelector('h1');
    const subtitle=root.querySelector('.kicker'), content=root.querySelector('.page');
    const home=doc.createElement('div');
    home.innerHTML=book.views.about[1];
    home.querySelector('img').src=image.src;
    const page={layer, paused:[], closing:false, view:'about', show, observer:new host.MutationObserver(()=>{
      if (panel.hidden || panel.inert) reset();
    })};
    let scroll=0, source;
    function show(view, from) {
      if (page.closing || !Object.hasOwn(book.views,view)) return;
      const [label,html]=book.views[view];
      if (from) {
        scroll=content.scrollTop;
        source=from;
      }
      page.view=dialog.dataset.view=view;
      title.textContent=label;
      subtitle.textContent=view==='about'?'产品信息与使用条款':
        view==='legal'?'GPL-3.0-or-later':book.name+' · '+book.version;
      if (view==='about') content.replaceChildren(home);
      else content.innerHTML=html;
      content.classList.toggle('animate',!!from || !!source);
      content.scrollTop=view==='about'?scroll:0;
      const target=view==='about' && source ? source : title;
      target.focus({preventScroll:true});
    }
    root.querySelector('.cap button').addEventListener('click',back);
    home.addEventListener('click',event=>{
      const from=event.target.closest('button[data-show]');
      if (from) show(from.dataset.show,from);
    });
    root.addEventListener('keydown',event=>{
      if (event.isComposing) return;
      if (event.key==='Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) back();
      } else if (event.key==='Tab') {
        const nodes=[...dialog.querySelectorAll('a[href],button,summary,[tabindex="0"]')].filter(node=>node.getClientRects().length);
        const first=nodes[0], last=nodes[nodes.length-1];
        if (event.shiftKey ? (root.activeElement===first || root.activeElement===title) : root.activeElement===last) {
          event.preventDefault();
          (event.shiftKey?last:first)?.focus({preventScroll:true});
        }
        event.stopPropagation();
      }
    });
    current=page;
    try {
      for (const child of panel.children) {
        if (child.hidden || child.inert || child.tagName==='STYLE') continue;
        child.inert=true;
        page.paused.push(child);
      }
      panel.append(layer);
      page.observer.observe(panel,{attributes:true,attributeFilter:['hidden','inert']});
      button.setAttribute('aria-expanded','true');
      show('about');
      if (dialog.animate && !host.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        // Let the solid panel cover the old text before the new text becomes legible.
        const timing={duration:enterMs,fill:'backwards'};
        page.veil=stage.animate([
          {opacity:0,easing:'cubic-bezier(.33,.22,.32,1)'},{opacity:1,offset:.55},{opacity:1},
        ],timing);
        page.motion=dialog.animate([{transform:'translateY(min(8px, 2%))'},{transform:'none'}],
          {...timing,easing:'cubic-bezier(.22,.72,.28,1)'});
        page.body=content.animate([
          {opacity:0},{opacity:0,offset:.22,easing:'cubic-bezier(.24,.5,.28,1)'},{opacity:1},
        ],timing);
      }
    } catch (error) {
      finish(page,true);
      throw error;
    }
  }
  button.addEventListener('click',open);
  image.addEventListener('click',open);
  return {isOpen:()=>!!current,back,reset,dispose(){
    reset();
    button.removeEventListener('click',open);
    image.removeEventListener('click',open);
    delete image.dataset.mmAboutAvatar;
    if (priorTitle===null) image.removeAttribute('title');
    else image.title=priorTitle;
    mark.remove();
    button.replaceWith(...button.childNodes);
    style.remove();
  }};
}
