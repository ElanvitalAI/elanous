'use client';

// DOCS-MERMAID-FILE — a drawn picture to look at: a finger or the mouse moves it, two fingers or Ctrl and the wheel zoom it. It is drawn anew at each size,
// so that letters stay sharp.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Maximize, Minus, Plus } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import { beyond, firstView, quietPicture, whole, zoomed, type Size, type View } from '@/lib/design/mermaid-file';

const TOOL = 'flex size-8 items-center justify-center rounded-md hover:bg-muted max-sm:size-11';

export function PictureStage({ svg, name, faded }: { readonly svg: string; readonly name: string; readonly faded: boolean }) {
  const t = useWords();
  const surface = useRef<HTMLDivElement>(null), holder = useRef<HTMLDivElement>(null);
  const size = useRef<Size>({ width: 1, height: 1 }), view = useRef<View | null>(null), fingers = useRef(new Map<number, { x: number; y: number }>());
  const edges = useRef<HTMLDivElement>(null);
  const [percent, setPercent] = useState(100);
  const screen = (): Size => { const at = surface.current?.getBoundingClientRect(); return { width: at?.width || 1, height: at?.height || 1 }; };

  const show = useCallback((next: View): void => {
    view.current = next;
    const box = holder.current, picture = box?.querySelector('svg');
    if (!box || !picture) return;
    box.style.transform = `translate(${next.x}px, ${next.y}px)`;
    picture.style.width = `${size.current.width * next.k}px`; picture.style.height = `${size.current.height * next.k}px`;
    setPercent(Math.round(next.k * 100));
    const more = beyond(next, size.current, screen());
    for (const edge of edges.current?.children ?? []) (edge as HTMLElement).style.opacity = more[(edge as HTMLElement).dataset.side as keyof typeof more] ? '1' : '0';
  }, []);

  // A new picture stands where the last one stood; only the first one is fitted.
  useLayoutEffect(() => {
    const box = holder.current;
    if (!box) return;
    const made = document.createElement('template');
    made.innerHTML = svg;
    quietPicture(made.content);
    box.replaceChildren(made.content);
    const picture = box.querySelector('svg');
    if (!picture) return;
    const [, , width, height] = (picture.getAttribute('viewBox') ?? '').split(/[\s,]+/u).map(Number);
    size.current = { width: width || 800, height: height || 600 };
    picture.style.maxWidth = 'none'; picture.style.display = 'block';
    picture.setAttribute('role', 'img'); picture.setAttribute('aria-label', name);
    if (view.current) show(view.current); else if (screen().width > 1) show(firstView(size.current, screen()));
  }, [svg, name, show]);
  // Behind the text on a phone there is no room to fit into: it is fitted when it is first seen.
  useEffect(() => {
    const on = surface.current;
    if (!on || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => { if (!view.current && screen().width > 1) show(firstView(size.current, screen())); });
    watch.observe(on);
    return () => watch.disconnect();
  }, [show]);

  const at = (event: { clientX: number; clientY: number }): { x: number; y: number } => { const box = surface.current!.getBoundingClientRect(); return { x: event.clientX - box.left, y: event.clientY - box.top }; };
  useEffect(() => {
    const on = surface.current;
    if (!on) return;
    const wheel = (event: WheelEvent): void => {
      event.preventDefault();
      const now = view.current;
      if (now) show(event.ctrlKey || event.metaKey ? zoomed(now, Math.exp(-event.deltaY / 200), at(event)) : { ...now, x: now.x - event.deltaX, y: now.y - event.deltaY });
    };
    on.addEventListener('wheel', wheel, { passive: false });
    return () => on.removeEventListener('wheel', wheel);
  }, [show]);

  const move = (event: PointerEvent): void => {
    const before = fingers.current.get(event.pointerId), now = view.current;
    if (!before || !now) return;
    const here = at(event), other = [...fingers.current].find(([id]) => id !== event.pointerId)?.[1];
    fingers.current.set(event.pointerId, here);
    if (!other) { show({ ...now, x: now.x + here.x - before.x, y: now.y + here.y - before.y }); return; }
    const apart = (p: { x: number; y: number }): number => Math.hypot(p.x - other.x, p.y - other.y) || 1;
    const bigger = zoomed(now, apart(here) / apart(before), { x: (here.x + other.x) / 2, y: (here.y + other.y) / 2 });
    show({ ...bigger, x: bigger.x + (here.x - before.x) / 2, y: bigger.y + (here.y - before.y) / 2 });
  };
  const up = (event: PointerEvent): void => { fingers.current.delete(event.pointerId); };
  const step = (factor: number): void => { const { width, height } = screen(); if (view.current) show(zoomed(view.current, factor, { x: width / 2, y: height / 2 })); };

  return (
    <div className="relative h-full min-h-0 overflow-hidden">
      <div ref={surface} data-el="design.docs.picture" tabIndex={0} aria-label={name} className={`absolute inset-0 cursor-grab touch-none select-none overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing ${faded ? 'opacity-40' : ''}`}
        onPointerDown={(event) => { if (event.pointerType === 'mouse' && event.button !== 0) return; event.currentTarget.setPointerCapture?.(event.pointerId); fingers.current.set(event.pointerId, at(event)); }}
        onPointerMove={move} onPointerUp={up} onPointerCancel={up}
        onKeyDown={(event) => { if (event.key === '+' || event.key === '=') step(1.25); else if (event.key === '-') step(0.8); else if (event.key === '0') show(whole(size.current, screen())); }}>
        <div ref={holder} className="absolute left-0 top-0 origin-top-left" />
      </div>
      {/* A soft edge where more of the picture lies. */}
      <div ref={edges} aria-hidden className="pointer-events-none">
        {([['left', 'inset-y-0 left-0 w-10 bg-gradient-to-r'], ['right', 'inset-y-0 right-0 w-10 bg-gradient-to-l'], ['top', 'inset-x-0 top-0 h-8 bg-gradient-to-b'], ['bottom', 'inset-x-0 bottom-0 h-8 bg-gradient-to-t']] as const)
          .map(([side, where]) => <div key={side} data-side={side} className={`absolute from-muted-foreground/25 to-transparent opacity-0 transition-opacity ${where}`} />)}
      </div>
      <div className="absolute bottom-3 right-3 flex items-center rounded-lg border border-border bg-card text-xs shadow-sm">
        <button type="button" className={TOOL} aria-label={t('Zoom out')} onClick={() => step(0.8)}><Minus aria-hidden className="size-4" /></button>
        <span data-el="design.docs.picture.percent" className="w-10 text-center tabular-nums text-muted-foreground">{percent}%</span>
        <button type="button" className={TOOL} aria-label={t('Zoom in')} onClick={() => step(1.25)}><Plus aria-hidden className="size-4" /></button>
        <button type="button" data-el="design.docs.picture.whole" className={TOOL} aria-label={t('See the whole picture')} title={t('See the whole picture')} onClick={() => show(whole(size.current, screen()))}><Maximize aria-hidden className="size-4" /></button>
      </div>
    </div>
  );
}
