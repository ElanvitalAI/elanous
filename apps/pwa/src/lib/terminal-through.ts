// TERMINAL-LOOK — a see-through terminal (`background-opacity`) in the Mac app. The window turns to frosted glass, and the page's own paper gets a
// hole exactly where the terminals stand, so everything around them stays as it is. A terminal that lies on something else than the page's paper
// (a card, the full-screen terminal over the page) keeps its solid colour: only the glass may be behind it.
interface Glass { readonly showThrough?: boolean; through?(on: boolean): Promise<unknown> }
const glass = (): Glass | undefined => (typeof window === 'undefined' ? undefined : (window as { elanousGhostty?: Glass }).elanousGhostty);

const hosts = new Set<HTMLElement>();
let wanted = false, on = false, sheet: HTMLElement | null = null, frame = 0, heard: () => void = () => {};
let cleared: Array<{ element: HTMLElement; before: string }> = [];
let watch: ResizeObserver | null = null;

/** Is the glass behind the terminals now? */
export const isThrough = (): boolean => on;
/** The hole in the page's paper: the whole page, and in it (even-odd) one box per terminal. */
export function paperPath(width: number, height: number, boxes: ReadonlyArray<Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>>): string {
  return `M0 0H${width}V${height}H0Z${boxes.map((box) => `M${box.left} ${box.top}h${box.width}v${box.height}h${-box.width}Z`).join('')}`;
}

const isPaper = (element: Element): boolean => element === document.body || (element.parentElement === document.body && element.classList.contains('bg-background'));
const isTermBox = (element: Element): boolean => element.className.toString().includes('var(--term-bg');
/** Only the page's paper between this terminal and the glass. */
function onPaper(host: HTMLElement): boolean {
  for (let one: Element | null = host; one && one !== document.documentElement; one = one.parentElement) {
    const style = getComputedStyle(one);
    if (style.position === 'fixed') return false;
    if (one !== host && !isPaper(one) && !isTermBox(one) && !/^(?:transparent|rgba\(.*, 0\))$/.test(style.backgroundColor)) return false;
  }
  return true;
}

function look(): void {
  frame = 0;
  const shown = [...hosts].map((host) => ({ host, box: (host.closest('[class*="--term-bg"]') ?? host).getBoundingClientRect() })).filter(({ box }) => box.width > 0 && box.height > 0);
  const next = wanted && glass()?.showThrough === true && shown.length > 0 && shown.every(({ host }) => onPaper(host));
  if (next) {
    if (!sheet) {
      sheet = document.createElement('div');
      sheet.setAttribute('aria-hidden', 'true');
      sheet.dataset.el = 'terminal.paper';
      sheet.style.cssText = 'position:fixed;inset:0;z-index:-1;pointer-events:none;background:var(--background)';
      document.body.append(sheet);
    }
    for (const element of [document.body, ...document.body.children]) {
      if (!(element instanceof HTMLElement) || !isPaper(element) || cleared.some((one) => one.element === element)) continue;
      cleared.push({ element, before: element.style.background });
      element.style.background = 'transparent';
    }
    sheet.style.clipPath = `path(evenodd, "${paperPath(window.innerWidth, window.innerHeight, shown.map(({ box }) => box))}")`;
  } else {
    for (const { element, before } of cleared) element.style.background = before;
    cleared = [];
    sheet?.remove();
    sheet = null;
  }
  if (next === on) return;
  on = next;
  void glass()?.through?.(on);
  heard();
}
const soon = (): void => { if (!frame && typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(look); };

/** The look asks for a see-through background (or not any more). `changed` is told when the glass comes or goes. */
export function wantThrough(share: number, changed: () => void): void { heard = changed; if (wanted !== share < 1) { wanted = share < 1; soon(); } }

/** A terminal on the page; the answer takes it away again. */
export function standOnGlass(host: HTMLElement): () => void {
  if (glass()?.showThrough !== true || typeof ResizeObserver === 'undefined') return () => {};
  if (!watch) {
    watch = new ResizeObserver(soon);
    window.addEventListener('resize', soon);
    document.addEventListener('transitionend', soon, true); // a panel slid in: the terminals moved without a new size
  }
  hosts.add(host); watch.observe(host); soon();
  return () => { hosts.delete(host); watch?.unobserve(host); soon(); };
}
