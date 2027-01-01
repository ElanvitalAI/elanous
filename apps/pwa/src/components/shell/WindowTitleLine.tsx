'use client';

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { parse } from 'yaml';
import raw from '../../../../../graphs/policies/desktop-main-window.yaml';
import { useWords } from '@/lib/screen-words';

type Bridge = { announce(): false | { fullScreen: boolean }; onFullScreen(callback: (full: boolean) => void): () => void };
declare global { interface Window { elanousTitleBar?: Bridge } }
const policy = (typeof raw === 'string' ? parse(raw) : raw) as { title_bar: { height_px: number; traffic_lights_inset_px: number } };
export const titleLineHeight = policy.title_bar.height_px;
export const titleLineInset = policy.title_bar.traffic_lights_inset_px;
export const dragStyle = { WebkitAppRegion: 'drag' } as CSSProperties;
export const noDragStyle = { WebkitAppRegion: 'no-drag' } as CSSProperties;

type State = { active: boolean; full: boolean; terminal: boolean; left: number; claim: (area: Element | null) => void; name: (title: string | null) => void };
const Context = createContext<State>({ active: false, full: false, terminal: false, left: 0, claim: () => {}, name: () => {} });

export function WindowTitleLineProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(false);
  const [full, setFull] = useState(false);
  const [terminal, setTerminal] = useState(false);
  const [left, setLeft] = useState(0);
  const [title, setTitle] = useState<string | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const t = useWords();
  useEffect(() => {
    const bridge = window.elanousTitleBar;
    if (!bridge) return;
    const unsubscribe = bridge.onFullScreen(setFull);
    const state = bridge.announce();
    if (state) { setFull(state.fullScreen); setActive(true); }
    return unsubscribe;
  }, []);
  // The terminal header is the title line only when nothing else (a studio row, a notice) stands above it: the three window buttons lie on
  // whatever is on top. The strip itself is not counted, it goes away when the header takes over.
  const claim = useCallback((area: Element | null) => {
    if (!area) { setTerminal(false); return; }
    const box = area.getBoundingClientRect();
    setTerminal(box.top - (strip.current?.getBoundingClientRect().height ?? 0) < 2);   // not-policy: a rounding pixel
    setLeft(Math.round(box.left));
  }, []);
  return <Context.Provider value={{ active, full, terminal, left, claim, name: setTitle }}>
    {active && !terminal && <div ref={strip} data-window-title-strip style={{ ...dragStyle, height: titleLineHeight, paddingLeft: full ? 0 : titleLineInset }} className="flex shrink-0 items-center border-b border-border bg-background px-2 text-xs text-muted-foreground">
      <span className="truncate">{title ?? t('Elanous — This computer')}</span>
    </div>}
    {children}
  </Context.Provider>;
}

/** What the top row (terminal header or chat row) needs to be the title line · undefined = it is not. */
export function useTerminalTitleLine(): { readonly full: boolean; readonly inset: number } | undefined {
  const { active, full, terminal, left } = useContext(Context);
  return active && terminal ? { full, inset: Math.max(0, titleLineInset - left) } : undefined;
}

/** Stands in the terminal screen and in the row of the chat page: says that this top row may be the title line, and gives it back when it goes. */
export function ClaimTitleLine({ area }: { readonly area: RefObject<Element | null> }) {
  const { claim } = useContext(Context);
  useLayoutEffect(() => { claim(area.current); });
  // A notice that comes or goes above changes the height of the area without a render here.
  useEffect(() => {
    if (!area.current) return;
    claim(area.current); // on the first draw the row was not there yet when the line above asked
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => claim(area.current));
    watch.observe(area.current);
    return () => watch.disconnect();
  }, [area, claim]);
  useLayoutEffect(() => () => claim(null), [claim]);
  return null;
}

/** A page whose name changes (the browser: the site that is open) says it in the first line of the window. null = the line's own words. */
export function useWindowTitle(title: string | null): void {
  const { name } = useContext(Context);
  useEffect(() => { name(title); return () => name(null); }, [name, title]);
}

/** The left menu goes up to the edge of the window beside the terminal header: the first line goes on over it, for the window buttons. */
export function RailTitleSpace() {
  const { active, terminal } = useContext(Context);
  return active && terminal ? <div data-rail-title-space aria-hidden style={{ ...dragStyle, height: titleLineHeight }} className="shrink-0 border-b border-border bg-background" /> : null;
}
