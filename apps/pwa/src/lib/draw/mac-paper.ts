// MAC-FINGER-DRAWS — on a MacBook with a touch screen macOS turns a finger into scrolling before a page sees it. The Mac app can hand the finger over as
// a finger, and only on the paper of a drawing; so the page tells the app where a paper lies, while one is open (apps/desktop/src/features/mac-touch).
import { isDesktopUserAgent } from '../desktop-menu-tree';

const papers = new Set<HTMLElement>();
let said = '', asked = 0;
const box = (paper: HTMLElement): string => { const r = paper.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((n) => Math.round(n)).join(','); };
function tell(): void {
  asked = 0;
  const now = [...papers].map(box).join(';');
  if (now !== said) { said = now; window.open(`elanous://paper/${now}`, '_blank'); }
}
const soon = (): void => { asked ||= requestAnimationFrame(tell); };

/** This element is a paper until the answer is called. Nothing happens outside the Mac app. */
export function layPaper(paper: HTMLElement): () => void {
  if (!isDesktopUserAgent(navigator.userAgent ?? '') || !/Macintosh/.test(navigator.userAgent) || typeof ResizeObserver !== 'function') return () => undefined;
  papers.add(paper); soon();
  const size = new ResizeObserver(soon);
  size.observe(paper); size.observe(document.documentElement);
  // It can move without changing its size.
  const moved = ['scroll', 'pointerup'];
  for (const name of moved) window.addEventListener(name, soon, { capture: true, passive: true });
  return () => { size.disconnect(); for (const name of moved) window.removeEventListener(name, soon, { capture: true }); papers.delete(paper); tell(); };
}
