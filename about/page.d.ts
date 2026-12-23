export function mountMieMieAbout(options: {
  panel: HTMLElement;
  heading: HTMLElement;
  image: HTMLImageElement;
  beforeOpen?: () => void;
}): { isOpen(): boolean; back(): boolean; reset(): void; dispose(): void };
