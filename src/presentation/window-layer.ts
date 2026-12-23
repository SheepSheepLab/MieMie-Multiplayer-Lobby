// Adapted for Multiplayer Lobby from Preset Manager 1.0.0; attribution retained below.
// Copyright (C) 2026 SheepSheepLab
// SPDX-License-Identifier: GPL-3.0-or-later
const layers = new WeakMap<HTMLElement, {show(orb?: HTMLButtonElement, force?: boolean): void; release(orb: HTMLButtonElement): void}>();

export function supportsWindowLayer(node: HTMLElement) {
  return typeof node.showPopover === 'function'
    && typeof node.hidePopover === 'function'
    && !!node.ownerDocument.defaultView?.CSS?.supports('selector(:popover-open)');
}

export function raiseNativeWindow(panel: HTMLElement, orb: HTMLButtonElement, force = false) {
  layers.get(panel)?.show(orb,force);
}

export function releaseNativeWindow(panel: HTMLElement, orb: HTMLButtonElement) {
  layers.get(panel)?.release(orb);
}

// Manual popovers preserve the panel's original ancestry and scoped styles.
// The room covers its own launcher wherever they overlap. Floating tools
// (notably team chat) have no shield and keep their independent top layer.
export function observeWindowLayer(host: Window, panel: HTMLElement, useShield = true): () => void {
  if (!supportsWindowLayer(panel) || panel.hasAttribute('popover')) return () => {};
  const doc = panel.ownerDocument;
  const style = doc.createElement('style');
  style.textContent = `
    :where([data-miemie-window-layer][popover]){margin:0;padding:0;inset:auto;position:fixed;color:inherit}
    :where([data-miemie-window-layer][popover])::backdrop,[data-miemie-window-shield]::backdrop{display:none}
    [data-miemie-window-shield][popover]{position:fixed;inset:0;margin:0;padding:0;width:auto;height:auto;max-width:none;max-height:none;border:0;background:transparent;pointer-events:none}
    @media(pointer:coarse),(max-width:600px){
      [data-miemie-window-shield][popover]{pointer-events:auto;touch-action:none;overscroll-behavior:none;background:#09061191;backdrop-filter:blur(5px);-webkit-backdrop-filter:blur(5px)}
    }
  `;
  doc.head.append(style);
  const shield = doc.createElement('div');
  shield.setAttribute('aria-hidden','true');
  shield.setAttribute('data-miemie-window-shield','');
  shield.setAttribute('popover','manual');
  const block = (event: Event) => event.preventDefault();
  for (const name of ['pointerdown','wheel','touchmove']) shield.addEventListener(name,block,{passive:false});
  let shown = false, orb: HTMLButtonElement | undefined;
  function lift(node: HTMLElement) {
    node.setAttribute('data-miemie-window-layer','');
    node.setAttribute('popover','manual');
    node.showPopover();
  }
  function lower(node: HTMLElement) {
    if (node.matches(':popover-open')) node.hidePopover();
    node.removeAttribute('popover');
    node.removeAttribute('data-miemie-window-layer');
  }
  function close() {
    if (orb) lower(orb);
    orb = undefined;
    if (shown) lower(panel);
    shown = false;
    shield.remove();
  }
  function show(nextOrb?: HTMLButtonElement, force = false) {
    if (panel.dataset.presentation !== 'native' || !panel.isConnected || panel.hidden) return;
    try {
      if (shown && !force && panel.matches(':popover-open') && (!nextOrb || nextOrb === orb)) return;
      if (!shown) {
        if(useShield){
          doc.documentElement.append(shield);
          shield.showPopover();
        }
        shown = true;
      }
      if (nextOrb && (force || nextOrb !== orb || !nextOrb.matches(':popover-open'))) {
        if (panel.matches(':popover-open')) panel.hidePopover();
        if (orb) lower(orb);
        orb = nextOrb;
        if (useShield) lift(orb);
        lift(panel);
        if (!useShield) lift(orb);
      } else lift(panel);
    } catch { close(); }
  }
  const Observer = (host as Window & {MutationObserver: typeof MutationObserver}).MutationObserver;
  const observer = new Observer(() => {
    if (panel.dataset.presentation !== 'native') { if (shown) close(); return; }
    if (panel.hidden || !panel.isConnected || !['opening','open','closing'].includes(panel.dataset.surfaceState ?? '')) close();
    else show();
  });
  observer.observe(panel,{attributes:true,attributeFilter:['hidden','data-surface-state','data-presentation']});
  layers.set(panel,{show,release(entry) { if (entry === orb) close(); }});
  return () => { observer.disconnect(); layers.delete(panel); close(); style.remove(); };
}
