// PAGE-CHECK — what a person would see at once is wrong with a page, found without an AI: words under or over something else, words that
// can hardly be read, a page wider than the phone, a picture that is not there, a Korean word cut in the middle of a line.
// `checkPage` runs INSIDE the page (a headless browser's evaluate, or a script put into the closed frame), so it uses nothing from here.
// The idea of checking the drawn page by fixed rules is from pbakaus/impeccable (Apache-2.0); no code of it is used.

export type PageFaultKind = 'covered' | 'on-picture' | 'words-overlap' | 'contrast' | 'too-wide' | 'no-picture' | 'word-cut';
export interface PageFault { readonly kind: PageFaultKind; readonly where: string; readonly detail: string }

export function checkPage(): PageFault[] {
  const faults: PageFault[] = [];
  const seen = new Set<string>();
  const say = (kind: PageFaultKind, where: string, detail: string): void => {
    if (seen.has(kind + where) || faults.length >= 40) return;
    seen.add(kind + where);
    faults.push({ kind, where, detail });
  };
  const short = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 40);
  const brush = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  type Paint = [number, number, number, number];
  const known = new Map<string, Paint>();
  const paint = (value: string): Paint => {
    const had = known.get(value);
    if (had) return had;
    let out: Paint = [0, 0, 0, 0];
    if (brush) {
      brush.clearRect(0, 0, 1, 1); brush.fillStyle = 'rgba(0,0,0,0)'; brush.fillStyle = value; brush.fillRect(0, 0, 1, 1);
      const p = brush.getImageData(0, 0, 1, 1).data;
      out = [p[0]!, p[1]!, p[2]!, p[3]! / 255];
    }
    known.set(value, out);
    return out;
  };
  const over = (top: Paint, ground: Paint): Paint => [0, 1, 2].map((i) => top[i]! * top[3] + ground[i]! * (1 - top[3])).concat(1) as Paint;
  const light = (p: Paint): number => {
    const [r, g, b] = [0, 1, 2].map((i) => { const c = p[i]! / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const isPicture = (el: Element): boolean => /^(img|canvas|video|svg|picture)$/i.test(el.tagName) || !!el.closest('svg') || /url\(/.test(getComputedStyle(el).backgroundImage);

  // Everything can be hit, also what the page made untouchable.
  const all = document.createElement('style');
  all.textContent = '*{pointer-events:auto!important;scroll-behavior:auto!important}';
  document.head.append(all);
  const back = [scrollX, scrollY] as const;
  const texts: { node: Text; el: HTMLElement; rects: { x: number; y: number; w: number; h: number }[] }[] = [];
  try {
  const wide = document.documentElement.scrollWidth - innerWidth;
  if (wide > 1) {
    const who = [...document.body.querySelectorAll<HTMLElement>('*')].filter((el) => el.getBoundingClientRect().right + scrollX > innerWidth + 1 && !el.closest('svg')).at(-1);
    say('too-wide', who ? short(who.textContent || who.className || who.tagName) : 'page', `${wide}px wider than the ${innerWidth}px screen`);
  }
  for (const img of document.querySelectorAll('img')) if (img.complete && img.naturalWidth === 0) say('no-picture', short(img.alt || img.getAttribute('src') || 'img'), 'the picture did not load');
  for (const el of document.body.querySelectorAll<HTMLElement>('figure,div,span,a,li')) {
    const box = el.getBoundingClientRect();
    if (box.width < 120 || box.height < 120 || el.children.length || el.textContent!.trim()) continue;
    const css = getComputedStyle(el);
    if (css.backgroundImage === 'none' && getComputedStyle(el, '::before').content === 'none' && getComputedStyle(el, '::after').content === 'none' && css.visibility === 'visible' && css.position !== 'absolute' && css.position !== 'fixed') say('no-picture', short(el.className || el.tagName), `an empty box of ${Math.round(box.width)}×${Math.round(box.height)}`);
  }

  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
    const el = node.parentElement;
    if (!el || !node.data.trim() || el.closest('script,style,noscript,svg,select,template')) continue;
    const css = getComputedStyle(el);
    if (css.visibility !== 'visible' || !el.checkVisibility?.({ opacityProperty: true })) continue;
    range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 2 && r.height > 2).map((r) => ({ x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }));
    if (!rects.length || rects[0]!.x + rects[0]!.w < 0) continue;
    texts.push({ node, el, rects });
    // A word that sits on two lines, though it would fit on one.
    if (/[가-힣]{2}/.test(node.data)) for (const word of node.data.matchAll(/[^\s·/,.()\-–—~]+/g)) {
      if (!/[가-힣]{2}/.test(word[0])) continue;
      range.setStart(node, word.index); range.setEnd(node, word.index + word[0].length);
      const lines = [...range.getClientRects()].filter((r) => r.width > 1);
      if (lines.length > 1 && Math.abs(lines[0]!.top - lines.at(-1)!.top) > lines[0]!.height * 0.5) say('word-cut', word[0].slice(0, 20), `in «${short(node.data)}»`);
    }
  }

  for (const { node, el, rects } of texts) {
    const css = getComputedStyle(el);
    const size = parseFloat(css.fontSize);
    const need = size >= 24 || (size >= 18.6 && Number(css.fontWeight) >= 700) ? 3 : 4.5;
    for (const r of rects.slice(0, 6)) {
      scrollTo(0, Math.max(0, r.y - innerHeight / 2));
      let hidden = 0, pictured = 0, points = 0;
      let by = '';
      let ground: Paint | null = null;
      for (const fx of [0.04, 0.27, 0.5, 0.73, 0.96]) for (const fy of [0.3, 0.7]) {
        const x = r.x + r.w * fx - scrollX, y = r.y + r.h * fy - scrollY;
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        const stack = document.elementsFromPoint(x, y);
        // The word's own element, or where it is not hit (a line box taller than its element), its nearest parent.
        let at = stack.indexOf(el);
        for (let up = el.parentElement; at < 0 && up; up = up.parentElement) at = stack.indexOf(up);
        if (at < 0) continue;
        points += 1;
        const above = stack.slice(0, at).find((one) => !el.contains(one) && !one.contains(el) && (isPicture(one) || paint(getComputedStyle(one).backgroundColor)[3] > 0.5));
        if (above) { hidden += 1; by = above.tagName.toLowerCase(); continue; }
        const layers: Paint[] = [];
        let solid = false;
        for (const one of stack.slice(at)) {
          if (one !== el && isPicture(one) && !one.contains(el)) { pictured += 1; by = one.tagName.toLowerCase(); break; }
          const own = getComputedStyle(one);
          if (own.backgroundImage !== 'none') { solid = true; layers.length = 0; break; } // a gradient: not measured
          const p = paint(own.backgroundColor);
          if (p[3] > 0) layers.push(p);
          if (p[3] > 0.98) { solid = true; break; }
        }
        if (solid && !layers.length) continue;
        ground = layers.reduceRight<Paint>((under, p) => over(p, under), [255, 255, 255, 1]);
      }
      if (!points) continue;
      if (hidden / points > 0.1) say('covered', short(node.data), `${by} lies on the words`);
      else if (pictured / points > 0.1) say('on-picture', short(node.data), `the words lie on a ${by}`);
      else if (ground) {
        const ink = over(paint(css.color), ground), [a, b] = [light(ink), light(ground)];
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (ratio < need) say('contrast', short(node.data), `${ratio.toFixed(1)} : 1, ${need} is needed`);
      }
    }
  }
  } finally {
    try { scrollTo(back[0], back[1]); } finally { all.remove(); }
  }

  // Two pieces of text on the same spot.
  const flat = texts.flatMap((t) => t.rects.map((r) => ({ ...r, y: r.y + r.h * 0.2, h: r.h * 0.6, el: t.el, text: t.node.data })));
  for (let i = 0; i < flat.length && i < 1500; i += 1) for (let k = i + 1; k < flat.length && k < 1500; k += 1) {
    const [a, b] = [flat[i]!, flat[k]!];
    if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (w > 4 && h > 3 && w * h > 0.15 * Math.min(a.w * a.h, b.w * b.h)) say('words-overlap', short(a.text), `with «${short(b.text)}»`);
  }
  return faults;
}
