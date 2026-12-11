'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { DESKTOP_MENU_TREE, useDesktopShell } from '@/lib/desktop-menu-tree';
import { useFocusTrap } from '@/lib/use-focus-trap';
import { commandItems, filterCommands, nextAttention, paletteKeyLabel, type CommandItem } from '@/lib/desktop-command-k';
import type { HomeBody, RouteProject } from '@/lib/desktop-home';
import { desktopEntryShown } from '../../../../../src/maturity/desktop-menu-tree';
import { DESKTOP_UTILITIES } from '@/lib/desktop-utilities';
import { utilityCommandItems } from '../../../../../src/maturity/desktop-utilities';

/** `compact` — the narrow shell (bottom tab bar · composer at the bottom) has no free corner for the chip: it would sit on
 *  the first tab or the composer. There the chip is not drawn; ⌘K still opens the palette. */
export function DesktopCommandPalette({ compact = false }: { compact?: boolean } = {}) {
  const shell = useDesktopShell();
  const { client } = useDaemon();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [projects, setProjects] = useState<RouteProject[]>([]);
  const [cards, setCards] = useState<HomeBody['needsYou']['items']>([]);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(0);
  const trap = useFocusTrap({ active: open });
  const menu = useMemo(() => DESKTOP_MENU_TREE.menu.filter(item => desktopEntryShown(item, shell)), [shell]);
  // DESKTOP-UTILITIES-MENU — every shown utility of the registry is a palette row (kind «utility»).
  const utilities = useMemo(() => utilityCommandItems(DESKTOP_UTILITIES, shell), [shell]);
  const items = useMemo(() => [...commandItems(menu, projects, cards), ...utilities], [menu, projects, cards, utilities]);
  const visible = filterCommands(items, query);

  const load = useCallback(async () => {
    const [p, h] = await Promise.allSettled([
      client.fetchJson<{ projects?: RouteProject[] }>('/v1/projects'),
      client.fetchJson<HomeBody>('/v1/desktop/home'),
    ]);
    const nextProjects = p.status === 'fulfilled' ? p.value.projects ?? [] : [];
    const nextCards = h.status === 'fulfilled' && h.value.needsYou.ok ? h.value.needsYou.items.slice(0, DESKTOP_MENU_TREE.home.needsYouMax) : [];
    setProjects(nextProjects);
    setCards(nextCards);
    setError(p.status === 'rejected' || h.status === 'rejected' || (h.status === 'fulfilled' && !h.value.needsYou.ok) ? 'Some results could not be loaded.' : '');
    return [...commandItems(menu, nextProjects, nextCards), ...utilities];
  }, [client, menu, utilities]);
  useEffect(() => {
    if (!shell.desktop) return;
    const onFocus = () => { void load(); };
    onFocus();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [shell.desktop, load]);

  const go = (item: CommandItem) => {
    setOpen(false); setQuery('');
    // A full arrival binds the project and makes the Home decision focus run after its data loads.
    if (item.kind === 'project' || item.kind === 'decision') window.location.assign(`/app${item.href}`);
    else router.push(item.href as never);
  };
  useEffect(() => {
    if (!shell.desktop) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault(); event.stopPropagation(); setQuery(''); setSelected(0); setOpen(value => !value); void load();
      } else if (event.key.toLowerCase() === 'j') {
        event.preventDefault(); event.stopPropagation();
        const current = window.location.pathname.replace(/^\/app/, '') + window.location.hash;
        void load().then(fresh => {
          const next = nextAttention(fresh, current);
          if (next) go(next); else { setQuery('decision'); setOpen(true); }
        });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [shell.desktop, load, router]);
  useEffect(() => { setSelected(0); }, [query]);
  // 12-12 Windows onboarding run: «Search ⌘K» on a Windows PC — the chip names the key this computer has (set after mount: no SSR guess)
  const [paletteKey, setPaletteKey] = useState<string | null>(null); // unknown until mounted — no key shown rather than a wrong one
  useEffect(() => { setPaletteKey(paletteKeyLabel(typeof navigator === 'undefined' ? '' : navigator.platform || navigator.userAgent)); }, []);
  if (!shell.desktop) return null;
  return <>
    {!compact && <button type="button" onClick={() => { setQuery(''); setSelected(0); setOpen(true); void load(); }} className="fixed bottom-4 left-12 z-20 rounded border border-border bg-background px-2 py-1 text-xs" aria-label="Search commands">{paletteKey ? `Search ${paletteKey}` : 'Search'}</button>}
    {open && <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[10vh]" onMouseDown={e => { if (e.target === e.currentTarget) setOpen(false); }}>
      <div ref={trap} role="dialog" aria-modal="true" aria-label="Search commands" className="w-full max-w-xl rounded-lg border border-border bg-background p-3 shadow-xl" onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
        if (e.key === 'ArrowDown') { e.preventDefault(); setSelected(i => Math.min(i + 1, visible.length - 1)); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setSelected(i => Math.max(i - 1, 0)); }
        if (e.key === 'Enter' && visible[selected]) { e.preventDefault(); go(visible[selected]!); }
      }}>
        <input aria-label="Search commands, projects, and decisions" value={query} onChange={e => setQuery(e.target.value)} className="w-full rounded border border-border bg-background p-2" placeholder="Search commands, projects, utilities, and decisions" />
        {error && <p role="status" className="p-2 text-sm text-muted-foreground">{error}</p>}
        <ul className="max-h-[60vh] overflow-y-auto" aria-label="Results">
          {visible.map((item, index) => <li key={`${item.kind}:${item.href}`}><button type="button" onMouseEnter={() => setSelected(index)} onClick={() => go(item)} className={`flex w-full justify-between rounded p-2 text-left ${selected === index ? 'bg-muted' : ''}`}><span>{item.label} <small className="text-muted-foreground">{item.kind}</small></span>{item.shortcut && <kbd>{item.shortcut}</kbd>}</button></li>)}
        </ul>
        {!visible.length && <p className="p-2 text-sm text-muted-foreground">No matching results.</p>}
      </div>
    </div>}
  </>;
}
