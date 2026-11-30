export const easeOut = 'cubic-bezier(.17,.82,.28,1)';
export const easeIn = 'cubic-bezier(.42,0,1,1)';

export function createDialogMotion(element: HTMLElement, fadeOnly = false, tuckedFrame?: () => Keyframe) {
  const host = element.ownerDocument.defaultView!;
  const still = { opacity: 1, transform: 'none' };
  const tucked = { opacity: 0, transform: fadeOnly ? 'none' : 'translateY(8px) scale(.98)' };
  let animation: Animation | undefined;
  let leaving = false;

  function reset() {
    animation?.cancel();
    animation = undefined;
    leaving = false;
  }

  function play(frames: Keyframe[], duration: number, easing: string) {
    if (host.matchMedia('(prefers-reduced-motion: reduce)').matches || typeof element.animate !== 'function') return;
    return element.animate(frames, { duration, easing, fill: 'both' });
  }

  return {
    reset,
    enter() {
      reset();
      const current = animation = play([tuckedFrame?.()??tucked, still], 240, easeOut);
      if (current) void current.finished.then(() => {
        if (animation === current) reset();
      }, () => {});
    },
    exit(done: () => void) {
      if (leaving) return;
      const { opacity, transform } = host.getComputedStyle(element);
      reset();
      leaving = true;
      const current = animation = play([{ opacity, transform }, tuckedFrame?.()??tucked], 160, easeIn);
      if (!current) {
        reset();
        done();
        return;
      }
      void current.finished.then(() => {
        if (animation !== current) return;
        done();
        if (animation === current) reset();
      }, () => {});
    },
  };
}
