'use client';

import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useLeftMenu } from '@/lib/left-menu';
import { useRouter } from 'next/navigation';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { DESKTOP_MENU_TREE, useDesktopShell } from '@/lib/desktop-menu-tree';
import { useFocusTrap } from '@/lib/use-focus-trap';
import { oneBox, browserSources, paletteSource, calcSource, localEntrySource, nextAttentionRow, paletteKeyLabel, composingEnter, type OneBoxRow } from '../../../../../src/one-box';
import { browserWidgetLine } from '@/lib/browser-activity';
import { loadOneBoxSources, runNativeOneBox, EMPTY_BROWSER_SOURCES, ONE_BOX_POLICY } from '@/lib/one-box-native';
import { findQuickLocal, openQuickLocal, type QuickLocalItem } from '@/lib/quick-client';
import { useWords } from '@/lib/screen-words';
import { useDesktopView } from '@/lib/use-desktop-view';
import type { HomeBody, RouteProject } from '@/lib/desktop-home';
import { desktopEntryShown } from '../../../../../src/maturity/desktop-menu-tree';
import { DESKTOP_UTILITIES } from '@/lib/desktop-utilities';
import { utilityCommandItems } from '../../../../../src/maturity/desktop-utilities';

const COMMAND_K_IN_MENU_CLASS = 'mb-1 h-6 w-[31px] truncate rounded border border-border bg-background text-center text-[11px] text-muted-foreground hover:text-foreground';
/** Where there is no left menu to hold it: inside the 56 px icon rail (left-1 · w-12), above the rail's bottom row (bottom-14). */
export const COMMAND_K_CHIP_CLASS = 'fixed bottom-14 left-1 z-20 w-12 truncate rounded border border-border bg-background px-1 py-1 text-center text-[11px]';

/** `compact` — the narrow shell (bottom tab bar · composer at the bottom) has no free corner for the chip: it would sit on
 *  the first tab or the composer. There the chip is not drawn; ⌘K still opens the palette. */
export function DesktopCommandPalette({ compact = false }: { compact?: boolean } = {}) {
  const leftMenu = useLeftMenu();
  const shell = useDesktopShell();
  const [desktopView] = useDesktopView();
  const words = useWords();
  const [nativeSources, setNativeSources] = useState(EMPTY_BROWSER_SOURCES);
  const { client } = useDaemon();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [projects, setProjects] = useState<RouteProject[]>([]);
  const [cards, setCards] = useState<HomeBody['needsYou']['items']>([]);
  const [daemonMissing, setDaemonMissing] = useState<readonly string[]>([]);
  const [nativeMissing, setNativeMissing] = useState(false);
  const [selected, setSelected] = useState(0);
  const [copyFailed, setCopyFailed] = useState(false);
  const [localEntries, setLocalEntries] = useState<readonly QuickLocalItem[]>([]);
  const trap = useFocusTrap({ active: open });
  const menu = useMemo(() => DESKTOP_MENU_TREE.menu.filter(item => desktopEntryShown(item, shell)), [shell]);
  // DESKTOP-UTILITIES-MENU — every shown utility of the registry is a palette row (kind «utility»).
  const utilities = useMemo(() => utilityCommandItems(DESKTOP_UTILITIES, shell), [shell]);
  const sources = useMemo(() => {
    // The palette's first row is an open tab when one matches. The address bar keeps sites first.
    const [sites, quicklinks, tabs, commands] = browserSources(nativeSources);
    const primary = { handlesCalculations: true, rows: (query: string, max: number) => [...calcSource.rows(query, max), ...tabs!.rows(query, max)] };
    return [primary, paletteSource(menu, projects, cards, utilities), localEntrySource(localEntries), sites!, quicklinks!, commands!];
  }, [menu, projects, cards, utilities, nativeSources, localEntries]);
  const visible = oneBox(query, sources, ONE_BOX_POLICY.palette_max, words('Ask AI'));
  const missingSources = [...daemonMissing, ...(nativeMissing ? ['browser'] : [])];
  const error = missingSources.length ? words('Could not load {sources}.', { sources: missingSources.map(name => words(name)).join(', ') }) : '';

  const load = useCallback(async (refreshNative = true) => {
    // Local browser rows do not wait for the daemon's project/decision replies.
    if (refreshNative) {
      setNativeMissing(false);
      void loadOneBoxSources().then(snapshot => { setNativeSources(snapshot); setNativeMissing(snapshot.missing === true); }).catch(() => { setNativeSources(EMPTY_BROWSER_SOURCES); setNativeMissing(true); });
    }
    const [p, h] = await Promise.allSettled([
      client.fetchJson<{ projects?: RouteProject[] }>('/v1/projects'),
      client.fetchJson<HomeBody>('/v1/desktop/home'),
    ]);
    const nextProjects = p.status === 'fulfilled' ? p.value.projects ?? [] : [];
    const nextCards = h.status === 'fulfilled' && h.value.needsYou.ok ? h.value.needsYou.items.slice(0, DESKTOP_MENU_TREE.home.needsYouMax) : [];
    setProjects(nextProjects);
    setCards(nextCards);
    const missing: string[] = [];
    if (p.status === 'rejected') missing.push('projects');
    if (h.status === 'rejected' || (h.status === 'fulfilled' && !h.value.needsYou.ok)) missing.push('decisions');
    setDaemonMissing(missing);
    return oneBox('', [paletteSource(menu, nextProjects, nextCards, utilities)], ONE_BOX_POLICY.palette_max);
  }, [client, menu, utilities]);
  const go = (item: OneBoxRow) => {
    if (item.action.type === 'calculation') return;
    const action = item.action;
    if (action.type === 'copy') {
      setCopyFailed(false);
      void Promise.resolve().then(() => navigator.clipboard.writeText(action.text)).then(() => { setOpen(false); setQuery(''); }, () => setCopyFailed(true));
      return;
    }
    setOpen(false); setQuery('');
    if (action.type === 'open-local') { void openQuickLocal(client, action.path, action.itemKind, false).catch(() => undefined); return; }
    if (action.type !== 'route') { runNativeOneBox(action); return; }
    if (action.arrival) window.location.assign(`/app${action.href}`);
    else router.push(action.href as never);
  };
  useEffect(() => {
    if (!shell.desktop) return;
    const isPasswordField = (node: unknown): boolean => {
      const el = node as Partial<HTMLInputElement> | null;
      if (!el || (el.nodeName !== 'INPUT' && el.nodeName !== 'TEXTAREA')) return false;
      if ((el.type ?? el.getAttribute?.('type') ?? '').toLowerCase() === 'password') return true;
      const ac = (el.autocomplete ?? el.getAttribute?.('autocomplete') ?? '').toLowerCase().trim().split(/\s+/);
      return ac.includes('current-password') || ac.includes('new-password') || ac.includes('one-time-code');
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.composedPath().some(isPasswordField)) return;
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault(); event.stopPropagation(); setQuery(''); setSelected(0); setOpen(!open); if (!open) void load();
      } else if (event.key.toLowerCase() === 'j') {
        event.preventDefault(); event.stopPropagation();
        const current = window.location.pathname.replace(/^\/app/, '') + window.location.hash;
        void load(false).then(fresh => {
          const next = nextAttentionRow(fresh, current);
          if (next) go(next); else { setQuery('decision'); setOpen(true); }
        });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [shell.desktop, load, router, open]);
  useEffect(() => { setSelected(0); }, [query]);
  useEffect(() => {
    const trimmed = query.trim();
    if (!open || !trimmed || calcSource.rows(trimmed, 1).length > 0) {
      setLocalEntries([]);
      return;
    }
    let active = true;
    void findQuickLocal(client, trimmed).then(result => {
      if (active) setLocalEntries(result.items);
    });
    return () => { active = false; };
  }, [open, query, client]);
  // The browser's page is a native view above this page: it steps aside while the list is open, or it hides the results.
  useEffect(() => {
    if (!open || !shell.desktop) return;
    console.log(browserWidgetLine('cover'));
    return () => { console.log(browserWidgetLine('uncover')); };
  }, [open, shell.desktop]);
  // 12-12 Windows onboarding run: «Search ⌘K» on a Windows PC — the chip names the key this computer has (set after mount: no SSR guess)
  const [paletteKey, setPaletteKey] = useState<string | null>(null); // unknown until mounted — no key shown rather than a wrong one
  useEffect(() => { setPaletteKey(paletteKeyLabel(typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent)); }, []);
  if (!shell.desktop) return null;
  // It stands in the foot of the left menu, not over the list that is shown there.
  const inMenu = (chip: ReactElement) => (leftMenu?.footPlace ? createPortal(chip, leftMenu.footPlace) : chip);
  return <>
    {/* BROWSER-PICK-MULTI-UX-1213 — the chip lives in the rail column (above its bottom row), never over the page: at
        left-12 it covered the usage bar, the palette's last row and the canvas's left edge. The key alone fits the icon rail. */}
    {!compact && desktopView === 'full' && inMenu(<button type="button" data-el="desktop.command-k.chip" onClick={() => { setQuery(''); setSelected(0); setOpen(true); void load(); }} className={leftMenu?.footPlace ? COMMAND_K_IN_MENU_CLASS : COMMAND_K_CHIP_CLASS} aria-label={words('Search commands')} title={paletteKey ? `Search ${paletteKey}` : 'Search'}>{paletteKey ?? 'Search'}</button>)}
    {open && <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[10vh]" onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div ref={trap} role="dialog" aria-modal="true" aria-label={words('Search commands')} className="w-full max-w-xl rounded-lg border border-border bg-background p-3 shadow-xl" onKeyDown={e => {
        if (composingEnter({ key: e.key, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) { e.preventDefault(); return; }
        if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
        if (e.key === 'ArrowDown') { e.preventDefault(); setSelected(i => Math.min(i + 1, visible.length - 1)); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setSelected(i => Math.max(i - 1, 0)); }
        if (e.key === 'Enter' && visible[selected]) { e.preventDefault(); go(visible[selected]!); }
      }}>
        <input aria-label={words('Search commands, projects, and decisions')} value={query} onChange={e => setQuery(e.target.value)} className="w-full rounded border border-border bg-background p-2" placeholder={words('Search commands, projects, utilities, and decisions')} />
        {error && <p role="status" className="p-2 text-sm text-muted-foreground">{error}</p>}
        {copyFailed && <p role="status" className="p-2 text-sm text-muted-foreground">{words('It could not be copied.')}</p>}
        <ul className="max-h-[60vh] overflow-y-auto" aria-label={words('Results')}>
          {visible.map((item, index) => <li key={item.id}><button type="button" onMouseEnter={() => setSelected(index)} onClick={() => go(item)} className={`flex w-full justify-between rounded p-2 text-left ${selected === index ? 'bg-muted' : ''}`}><span className="flex min-w-0 items-center gap-2"><small className="shrink-0 rounded bg-background px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">{words(item.kind)}</small><span className="truncate">{words(item.title)}</span></span>{item.detail && <small>{words(item.detail)}</small>}</button></li>)}
        </ul>
        {!visible.length && <p className="p-2 text-sm text-muted-foreground">No matching results.</p>}
      </div>
    </div>}
  </>;
}
