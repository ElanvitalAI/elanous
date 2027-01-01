'use client';

import { Fragment, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ChevronDown, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { usePwaRole } from '@/lib/pwa-role';
import { routeMaturity } from '@/lib/route-maturity';
import { useShowBeta } from '@/lib/show-beta';
import { NAV_SHOW_HIDDEN_KEY, NAV_SHOW_LABS_KEY, NAV_GROUPS, SIDEBAR_NAV_ITEMS, navItemActive, sidebarRoutePath, visibleNavGroups, type NavGroupId } from './sidebar-nav-items';
import { NavSearchProbe } from './NavSearchProbe';
import { useHitlDecisions } from '@/components/hitl/hitl-store';
import { HeadquartersEntry } from '@/components/hq/HeadquartersEntry';
import { hitlBadgeCount } from '@/lib/hitl-card';
import { NAV_PREFS_EVENT, readFlag } from './nav-visibility-prefs';
import { DESKTOP_MENU_TREE, useDesktopShell } from '@/lib/desktop-menu-tree';
import type { DesktopRailEntry } from '../../../../../src/maturity/desktop-menu-tree';
import { BROWSER_FULL_REQUEST_EVENT, BROWSER_PAGE_EVENT, BROWSER_RAIL_EVENT, requestRailBrowser } from '../../../../../src/maturity/desktop-browser-rail';
import { desktopModeEntry, desktopModeView, DESKTOP_MODE_EVENT, DESKTOP_MODE_QUERY, SELECT_DESKTOP_MODE_EVENT, type DesktopSpace } from '@/lib/desktop-space';
import { PinnedApps } from '@/components/apps/PinnedApps';
import { useLimitedMode, WslBadge, wslBadgeText } from './LimitedModeBanner';
import { DesktopRail } from './DesktopRail';
import { mayUseFeature } from '../../../../../src/members/feature-access-rules';
import type { FeatureViewer } from '../../../../../src/members/feature-access-rules';
import { useWords } from '@/lib/screen-words';
import { WorkingPlaceMark } from './WorkingPlaceMark';
import { useFeatureViewer } from '@/lib/use-feature-viewer';

const NAV_ITEMS = SIDEBAR_NAV_ITEMS;

// usePathname() with basePath:'/app' + trailingSlash:true returns
// values like '/chat/' (basePath stripped, trailing slash present).
// Normalise so the comparison against NAV_ITEMS.href succeeds.
function normalizePath(p: string): string {
  if (!p) return '/';
  const trimmed = p.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

interface Props {
  /** Facts supplied by the authenticated account service, when available. */
  viewer?: FeatureViewer;
  /** Mobile drawer dismissal — fires after a nav click so the drawer
   *  doesn't stay open over the destination. md+ inline mode also
   *  benefits (auto-collapse on navigate keeps content area maximal). */
  onNavigate?: () => void;
  /** Explicit close — wires the in-sidebar ✕ button so users can
   *  collapse without scanning back up to the TopBar hamburger. */
  onClose?: () => void;
  /** Compact rail mode (U-6b). Hides labels, sticks to a w-10 column
   *  so md+ collapsed users still get one-tap navigation. The TopBar
   *  hamburger handles expand/collapse, so no in-sidebar ✕ here. */
  compact?: boolean;
  /** The app window's menu (LeftMenu): the place for the page's own list, and what stands above Settings. */
  listPlace?: ReactNode;
  foot?: ReactNode;
}

export function SidebarNav({ onNavigate, onClose, compact = false, viewer, listPlace, foot }: Props = {}) {
  const sessionViewer = useFeatureViewer();
  viewer ??= sessionViewer;
  const t = useWords();
  const { mode, locale } = useLimitedMode();
  const pathname = usePathname();
  const current = normalizePath(pathname ?? '/');
  const shell = useDesktopShell();
  const [desktopMode, setDesktopMode] = useState<DesktopSpace>('chat');
  useEffect(() => {
    if (!shell.desktop || current !== '/chat') return;
    const read = (event: Event) => {
      const mode = desktopModeEntry((event as CustomEvent).detail);
      if (mode) setDesktopMode(mode);
    };
    const mounted = desktopModeEntry(document.querySelector?.('[data-desktop-space]')?.getAttribute('data-desktop-space'));
    if (mounted) setDesktopMode(mounted);
    window.addEventListener(DESKTOP_MODE_EVENT, read);
    return () => window.removeEventListener(DESKTOP_MODE_EVENT, read);
  }, [current, shell.desktop]);
  // The browser is a page of its own over the cells page: while it is shown the menu marks Browser, not the mode under it.
  const [browserPage, setBrowserPage] = useState(false);
  useEffect(() => {
    if (!shell.desktop) return;
    setBrowserPage(document.querySelector?.('[data-desktop-full="browser"]') != null);
    const read = (event: Event) => setBrowserPage((event as CustomEvent<unknown>).detail === true);
    window.addEventListener(BROWSER_PAGE_EVENT, read);
    return () => window.removeEventListener(BROWSER_PAGE_EVENT, read);
  }, [shell.desktop]);
  const [search, setSearch] = useState('');
  const role = usePwaRole();
  const { showBeta } = useShowBeta();
  const [collapsed, setCollapsed] = useState<NavGroupId[]>([]);
  useEffect(() => {
    try {
      const saved: unknown = JSON.parse(window.localStorage.getItem('elanous.nav.collapsedGroups') ?? '[]');
      if (Array.isArray(saved)) setCollapsed(NAV_GROUPS.filter((group) => saved.includes(group.id)).map((group) => group.id));
    } catch { /* Storage may be unavailable. */ }
  }, []);
  const toggleGroup = (id: NavGroupId) => {
    const next = collapsed.includes(id) ? collapsed.filter((value) => value !== id) : [...collapsed, id];
    setCollapsed(next);
    try { window.localStorage.setItem('elanous.nav.collapsedGroups', JSON.stringify(next)); } catch { /* Storage may be unavailable. */ }
  };
  // 보는 사람 기기별 설정 — ⛔ 렌더 중에 읽지 않는다(정적 export 하이드레이션 · #418). 첫 렌더는 공개 탭만.
  const [prefs, setPrefs] = useState({ showLabs: false, showHidden: false });
  useEffect(() => {
    const read = () => setPrefs({ showLabs: readFlag(NAV_SHOW_LABS_KEY), showHidden: readFlag(NAV_SHOW_HIDDEN_KEY) });
    read();
    window.addEventListener(NAV_PREFS_EVENT, read);
    window.addEventListener('storage', read);
    return () => { window.removeEventListener(NAV_PREFS_EVENT, read); window.removeEventListener('storage', read); };
  }, []);
  // DESKTOP-MENU-TREE-V1 — inside the desktop window the rail is the policy's (graphs/policies/desktop-menu-tree.yaml):
  // Settings at the bottom, advanced routes under Settings → Advanced.
  // DESKTOP-HITL-CARD — the rail badge on Work: open decisions whose tier earns a badge.
  const needsYou = hitlBadgeCount(useHitlDecisions().decisions);
  const webGroups = visibleNavGroups(NAV_ITEMS, prefs, role, { showBeta, viewer });
  // DESKTOP-BROWSER-RAIL — action items (Browser): not a screen — they act on the cells page (their route).
  const router = useRouter();
  const runRailAction = (entry: DesktopRailEntry): void => {
    onNavigate?.();
    if (entry.action !== 'open-browser') return;
    let session: Storage | null = null;
    try { session = window.sessionStorage; } catch { /* no storage: the event below still reaches a mounted cells page */ }
    requestRailBrowser(session);
    if (current === entry.route) { window.dispatchEvent(new CustomEvent(BROWSER_RAIL_EVENT)); return; }
    // Keep the project the person is in (the cells are per project).
    const project = new URLSearchParams(search).get('project');
    router.push((project ? `${entry.route}?project=${encodeURIComponent(project)}` : entry.route) as never);
  };
  // «전체로 보기» of the side window (the app's own strip): the same step as Browser in this menu, from whatever page is shown.
  const railAction = useRef(runRailAction);
  railAction.current = runRailAction;
  useEffect(() => {
    if (!shell.desktop) return;
    const entry = DESKTOP_MENU_TREE.rail.find((item) => item.action === 'open-browser');
    const full = () => { if (entry) railAction.current(entry); };
    window.addEventListener(BROWSER_FULL_REQUEST_EVENT, full);
    return () => window.removeEventListener(BROWSER_FULL_REQUEST_EVENT, full);
  }, [shell.desktop]);
  // The desktop window draws DesktopRail alone (DESKTOP-RAIL-EMOJI-MENU) — no web groups, no Labs/Hidden under it.
  const groups = shell.desktop ? { main: [], labs: [], hidden: [] } : webGroups;
  const renderItem = (item: typeof NAV_ITEMS[number]) => {
    // Highlight nested routes and the shared Missions/Editor destinations.
    const entry = shell.desktop && (item.href === '/chat' || item.href === '/term');
    const active = entry && current === '/chat' ? item.href === desktopModeView(desktopMode).activeEntry
      : navItemActive(item, current, search, NAV_ITEMS);
    const href = entry && item.href === '/chat' ? `/chat/?${DESKTOP_MODE_QUERY}=chat`
      : item.href === '/apps' ? appsHref(search) : item.href;
    const Icon = item.icon;
    const label = t(item.label), hint = t(item.hint);
    const wslBadge = wslBadgeText(mode, locale, item.href);
    const experimental = role === 'general' && showBeta && item.href !== '/settings' && routeMaturity(item.href) === 'beta';
    const featureState = mayUseFeature(sidebarRoutePath(item.href).slice(1), viewer).state; // 출처: sidebar href is an absolute route.
    return (
      <li key={item.href} className="group/nav relative">
        <Link
          href={href as never}
          aria-current={active ? 'page' : undefined}
          onClick={(event) => {
            if (entry && current === '/chat' && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
              event.preventDefault();
              window.dispatchEvent(new CustomEvent(SELECT_DESKTOP_MODE_EVENT, { detail: item.href === '/term' ? 'terminal' : 'chat' }));
            }
            onNavigate?.();
          }}
          title={compact ? `${label}${experimental ? ` · ${t('Beta')}` : ''} — ${hint}` : hint}
          aria-label={`${label}${experimental ? ` · ${t('Beta')}` : ''} — ${hint}${wslBadge ? ` · ${wslBadge}` : ''}`}
          className={cn(
            'flex items-center rounded-md text-sm transition-colors',
            compact ? 'justify-center px-1.5 py-2' : 'gap-3 px-3 py-2',
            active
              ? 'bg-primary/15 text-foreground font-semibold ring-1 ring-primary/40'
              : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground',
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 shrink-0',
              active ? 'text-primary' : 'text-current',
            )}
          />
          {!compact && label}
          {!compact && featureState === 'preview' && <span>{t('Preview')}</span>}
          {wslBadge && <WslBadge label={wslBadge} compact={compact} />}
          {item.href === '/work' && needsYou > 0 && (
            <span data-elanous-rail-badge="work" aria-label={`${needsYou} need you`} title={`${needsYou} need you`}
              className={cn('rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold leading-4 tabular-nums text-black', compact ? 'absolute right-0.5 top-0.5' : 'ml-auto')}>
              {needsYou}
            </span>
          )}
          {!compact && experimental && <span className="rounded border border-primary/40 px-1 text-[11px] text-primary">{t('Beta')}</span>}
          {!compact && active && (
            <span
              className="ml-auto h-1.5 w-1.5 rounded-full bg-primary"
              aria-hidden
            />
          )}
        </Link>
        {/* DESKTOP-APPS-FIND-RUN — the last apps run, pinned under Apps (one click runs again). */}
        {shell.desktop && !compact && item.href === '/apps' && <PinnedApps onNavigate={onNavigate} />}
        {/* compact rail tooltip — 첫 사용자가 아이콘만 보고
            망설일 때 hover 즉시 label + 한국어 hint 노출.
            native title 도 fallback (key-nav · 모바일 long-press).
            pointer:fine 만 활성 — touch 디바이스 long-press 와
            중복 안 되도록. */}
        {compact && (
          <span
            role="tooltip"
            className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-[11px] text-popover-foreground opacity-0 shadow-md transition-opacity group-hover/nav:opacity-100 [@media(pointer:coarse)]:hidden"
          >
            <span className="font-medium">{label}</span>
            {experimental && <span className="ml-1 text-primary">{t('Beta')}</span>}
            <span className="ml-1 text-muted-foreground">— {hint}</span>
          </span>
        )}
      </li>
    );
  };
  return (
    <nav className="flex h-full flex-col">
      <Suspense fallback={null}><NavSearchProbe onSearch={setSearch} /></Suspense>
      {onClose && !compact && (
        <div className="flex items-center justify-between px-3 pt-3 pb-1">
          <span className="text-[11px] font-medium uppercase tracking-wide text-sidebar-foreground/50">
            {t('Menu')}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('close menu')}
            title={t('close menu')}
            className="rounded-md p-1.5 text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {/* In a low window the list scrolls here and never the page itself. The app window's menu scrolls its names only (DesktopRail):
          Settings and what stands above it stay in sight. */}
      <div className={shell.desktop ? 'flex min-h-0 flex-1 flex-col' : 'calm-scroll flex min-h-0 flex-1 flex-col'}>
      {shell.desktop ? (
        // DESKTOP-RAIL-EMOJI-MENU — the desktop rail is the policy's ten emoji rows, in its order (DesktopRail).
        <DesktopRail current={current} search={search} compact={compact} advanced={shell.advanced} enterprise={shell.enterprise}
          desktopMode={desktopMode} browserPage={browserPage} listPlace={listPlace} foot={foot} needsYou={needsYou} onNavigate={onNavigate} onAction={runRailAction} viewer={viewer} />
      ) : (<>
      <div className={cn('flex-1 space-y-2', compact ? 'px-1 py-2' : 'px-2 py-3')}>
        {NAV_GROUPS.map((group) => {
          const items = groups.main.filter((item) => item.group === group.id);
          // HQ-MENU — «Headquarters» stands right under Chat.
          const headquarters = group.id === 'talk' ? <HeadquartersEntry variant={compact ? 'rail' : 'row'} onNavigate={onNavigate} /> : null;
          if (items.length === 0) return headquarters && <div key={group.id}>{headquarters}</div>;
          const Icon = group.icon;
          const first = items[0]!;
          const wslBadge = wslBadgeText(mode, locale, first.href);
          return (
            <Fragment key={group.id}>
            <section aria-label={t(group.label)}>
              {/* The desktop rail is short (Home · Chats · Settings): every item is its own icon, never a group. */}
              {(!compact && items.length === 1) || shell.desktop ? (
                <ul className="space-y-1">{items.map(renderItem)}</ul>
              ) : compact ? (
                <Link href={first.href as never}
                  title={`${t(shell.desktop ? first.label : group.label)}${role === 'general' && showBeta && first.href !== '/settings' && routeMaturity(first.href) === 'beta' ? ` · ${t('Beta')}` : ''}${wslBadge ? ` · ${wslBadge}` : ''}`}
                  aria-label={`${t(shell.desktop ? first.label : group.label)}${role === 'general' && showBeta && first.href !== '/settings' && routeMaturity(first.href) === 'beta' ? ` · ${t('Beta')}` : ''}${wslBadge ? ` · ${wslBadge}` : ''}`}
                  onClick={() => onNavigate?.()}
                  className="relative flex justify-center rounded-md px-1.5 py-2 text-sidebar-foreground/70 hover:bg-sidebar-accent">
                  <Icon className="h-4 w-4" />
                  {wslBadge && <WslBadge label={wslBadge} compact />}
                  {role === 'general' && showBeta && first.href !== '/settings' && routeMaturity(first.href) === 'beta' && <span aria-hidden className="absolute -right-1 -top-1 rounded bg-primary px-0.5 text-[11px] text-primary-foreground">Beta</span>}
                </Link>
              ) : (
                <>
                  <button type="button" onClick={() => toggleGroup(group.id)} aria-expanded={!collapsed.includes(group.id)}
                    aria-controls={`nav-group-${group.id}`}
                    className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-xs font-semibold text-sidebar-foreground/80 hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <Icon className="h-4 w-4" />{t(group.label)}
                    <ChevronDown aria-hidden className={cn('ml-auto h-3.5 w-3.5 transition-transform', collapsed.includes(group.id) && '-rotate-90')} />
                  </button>
                  {!collapsed.includes(group.id) && <ul id={`nav-group-${group.id}`} className="ml-3 space-y-1 border-l border-sidebar-border pl-2">{items.map(renderItem)}</ul>}
                </>
              )}
            </section>
            {headquarters}
            </Fragment>
          );
        })}
      </div>
      </>)}
      {groups.labs.length > 0 && (
        <NavGroup label="Labs" compact={compact}>{groups.labs.map(renderItem)}</NavGroup>
      )}
      {groups.hidden.length > 0 && (
        <NavGroup label="Hidden" compact={compact}>{groups.hidden.map(renderItem)}</NavGroup>
      )}
      </div>
      {shell.desktop && <WorkingPlaceMark compact={compact} />}
    </nav>
  );
}

function NavGroup({ label, compact, children }: { label: string; compact: boolean; children: ReactNode }) {
  return (
    <div className={cn('border-t border-sidebar-border', compact ? 'px-1 py-2' : 'px-2 py-2')}>
      {!compact && (
        <span className="px-3 text-[11px] font-medium uppercase tracking-wide text-sidebar-foreground/50">{label}</span>
      )}
      <ul className="mt-1 space-y-1">{children}</ul>
    </div>
  );
}

/** DESKTOP-APPS-FIND-RUN — Apps keeps the project you are in, so Run opens the app in that project's cells. */
function appsHref(search: string): string {
  let project: string | null = null;
  try { project = new URLSearchParams(search).get('project'); } catch { project = null; }
  return project ? `/apps?project=${encodeURIComponent(project)}` : '/apps';
}
