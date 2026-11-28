import {closeLobbyModal,showLobbyModal} from './presentation/lobby-modal';
type OpeningOptions = {
  focus: () => HTMLElement | null;
  target: () => HTMLElement | null;
  settled: (light?: HTMLElement) => void;
};

export function createOpeningCeremony(host: Window, icon: string) {
  const doc = host.document;
  let dialog: HTMLDialogElement | null = null;
  let previousFocus: HTMLElement | null = null;
  let options: OpeningOptions | undefined;
  const animations = new Set<Animation>();
  let flightFrame = 0;

  const syncVisibility = () => dialog?.toggleAttribute('data-paused', doc.hidden);

  function close(restoreFocus = true, light?: HTMLElement) {
    if (!dialog) return;
    const current = dialog;
    const previous = previousFocus;
    const opening = options;
    for (const animation of animations) animation.cancel();
    animations.clear();
    host.cancelAnimationFrame(flightFrame);
    flightFrame = 0;
    dialog = previousFocus = null;
    options = undefined;
    doc.removeEventListener('visibilitychange', syncVisibility);
    closeLobbyModal(current);
    current.remove();
    opening?.settled(light);
    if (!restoreFocus) return;
    if (previous?.isConnected && !previous.closest('[hidden], [inert]')) {
      previous.focus({ preventScroll: true });
      if (doc.activeElement === previous) return;
    }
    opening?.focus()?.focus({ preventScroll: true });
  }

  async function converge(current: HTMLDialogElement, card: HTMLElement, confirm: HTMLButtonElement) {
    if (current.hasAttribute('data-converging')) return;
    if (doc.hidden || host.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof card.animate !== 'function') {
      close();
      return;
    }
    current.setAttribute('data-converging', '');
    confirm.setAttribute('aria-disabled', 'true');
    const { x, y, width, height } = card.getBoundingClientRect();
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    const backdrop = current.getBoundingClientRect();
    const effect = doc.createElement('div');
    effect.className = 'mm-opening-flight';
    effect.setAttribute('aria-hidden', 'true');
    effect.style.left = (centerX - backdrop.left) + 'px';
    effect.style.top = (centerY - backdrop.top) + 'px';
    const strokes = [doc.createElement('i'), doc.createElement('i')];
    const light = doc.createElement('b');
    light.className = 'mm-opening-orb';
    for (const stroke of strokes) stroke.style.width = width + 'px';
    effect.append(...strokes, light);
    current.append(effect);

    function animate(node: HTMLElement, frames: Keyframe[], duration: number, easing: string) {
      const motion = node.animate(frames, { duration, easing, fill: 'both' });
      animations.add(motion);
      return motion.finished;
    }
    try {
      await Promise.all([
        animate(card, [{ opacity: 1 }, { opacity: 0 }], 200, 'ease-out'),
        animate(strokes[0], [
          { transform: 'translateY(' + (-height / 2) + 'px) scaleX(1)', opacity: .4 },
          { transform: 'translateY(0px) scaleX(.03)', opacity: 1 },
        ], 340, 'cubic-bezier(.45,0,.58,1)'),
        animate(strokes[1], [
          { transform: 'translateY(' + (height / 2) + 'px) scaleX(1)', opacity: .4 },
          { transform: 'translateY(0px) scaleX(.03)', opacity: 1 },
        ], 340, 'cubic-bezier(.45,0,.58,1)'),
      ]);
      if (dialog !== current) return;
      const target = options?.target();
      const rect = target?.getBoundingClientRect();
      if (!rect?.width || !rect.height) { close(); return; }
      for (const stroke of strokes) stroke.hidden = true;
      current.setAttribute('data-in-flight', '');
      const origin = light.getBoundingClientRect();
      const dx = rect.left + rect.width / 2 - origin.left - origin.width / 2;
      const dy = rect.top + rect.height / 2 - origin.top - origin.height / 2;
      const flightDuration = 570;
      let previous = host.performance.now();
      let flightTime = 0;
      light.style.opacity = '1';
      const fly = (now: number) => {
        // Advance by a limited step so a delayed frame cannot skip the approach.
        flightTime += Math.min(25, Math.max(0, now - previous));
        previous = now;
        const phase = Math.min(1, flightTime / flightDuration);
        const travel = .14 * phase + .86 * phase ** 2 * (3 - 2 * phase);
        const scale = .55 + .1 * phase + .27 * Math.sin(phase * Math.PI);
        light.style.transform = 'translate3d(' + dx * travel + 'px,' + dy * travel + 'px,0) scale(' + scale + ')';
        if (phase < 1) {
          flightFrame = host.requestAnimationFrame(fly);
        } else {
          light.style.transform = 'scale(.65)';
          close(true, options?.target() === target ? light : undefined);
        }
      };
      fly(previous);
    } catch {
      if (dialog === current) close();
    }
  }

  function show(opening: OpeningOptions) {
    if (dialog) return;
    previousFocus = doc.activeElement?.nodeType === 1 ? doc.activeElement as HTMLElement : null;
    options = opening;
    const current = doc.createElement('dialog');
    current.className = 'mm-opening';
    current.setAttribute('aria-label', '故事正式开始');
    current.innerHTML = `<div class="mm-opening-card"><div class="mm-opening-ring"><img src="${icon}" alt=""><i></i><i></i></div>${Array.from({ length: 16 }, (_, i) => `<span class="mm-opening-spark" style="--i:${i};--x:${(i * 37) % 100}%"></span>`).join('')}<small>YOUR PARTY IS READY</small><h1>故事，正式开始</h1><p>同一个世界，各自的命运。</p><div class="mm-opening-line"></div><button type="button" autofocus>踏入故事</button></div>`;
    current.addEventListener('cancel', event => event.preventDefault());
    current.addEventListener('keydown', event => {
      if (event.key === 'Tab' && card.contains(event.target as Node) && !current.querySelector('.mm-chat-window:not([hidden])')) event.preventDefault();
      if (event.key === 'Escape') event.stopPropagation();
    });
    const card = current.querySelector<HTMLElement>('.mm-opening-card')!;
    const confirm = card.querySelector('button')!;
    confirm.addEventListener('click', () => void converge(current, card, confirm));
    doc.body.append(current);
    dialog = current;
    showLobbyModal(current);
    doc.addEventListener('visibilitychange', syncVisibility);
    syncVisibility();
  }

  return { show, close, isOpen: () => dialog !== null, dispose: () => close(false) };
}
