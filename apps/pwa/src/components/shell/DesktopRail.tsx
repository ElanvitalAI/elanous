'use client';

// DESKTOP-RAIL-EMOJI-MENU (polish goal · Figma xq2JyLt9… Page 1 · 5:55 · 11:75) — the desktop window's left rail, drawn in the
// order graphs/policies/desktop-menu-tree.yaml `rail:` lists it: Home · Chat · Terminal · Browser · Design · Rooms (disabled)
// · Apps · Utilities · Automations · Settings. No code constant decides the order, the glyphs or which item is inert.
// Older destinations (Overview · Work · Copilot · Project · Agents · Space) are kept INSIDE their rail item (`inside:`) and
// are listed under all the names while you are in that item, before the page's own list; the Utilities registry the same way.
// Stable ids: data-el="desktop.rail.<id>" on every row · data-el="desktop.rail.<id>.inside.<child id>" on what is inside.
import { useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import { Blocks, Bot, CalendarClock, FolderOpen, Globe, House, LayoutGrid, MessageSquare, Palette, Settings, SquareTerminal, UsersRound, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useKeysHere, useWords } from '@/lib/screen-words';
import { DESKTOP_MENU_TREE } from '@/lib/desktop-menu-tree';
import { DESKTOP_UTILITIES } from '@/lib/desktop-utilities';
import { desktopModeView, DESKTOP_MODE_QUERY, SELECT_DESKTOP_MODE_EVENT, type DesktopSpace } from '@/lib/desktop-space';
import { PinnedApps } from '@/components/apps/PinnedApps';
import { HeadquartersEntry } from '@/components/hq/HeadquartersEntry';
import { desktopRailOwner, desktopRailRows, desktopRailTarget, type DesktopRailEntry, type DesktopRailRow } from '../../../../../src/maturity/desktop-menu-tree';
import { shownUtilities, utilityHref } from '../../../../../src/maturity/desktop-utilities';
import { WSL_SETUP_URL } from '../../../../../src/ui/windows-limited-mode';
import { useLimitedMode, WslBadge, wslBadgeText } from './LimitedModeBanner';
import { DESKTOP_RAIL_EXTRA_ITEMS, SIDEBAR_NAV_ITEMS } from './sidebar-nav-items';
import { mayUseFeature } from '../../../../../src/members/feature-access-rules';
import type { FeatureViewer } from '../../../../../src/members/feature-access-rules';
import { memberFunctionShown } from '../../../../../src/members/closed-member-functions';

/** One set of line icons (DESIGN.md «Icons»). The policy's emoji stays for surfaces that have only text. */
const RAIL_ICON: ReadonlyMap<string, LucideIcon> = new Map<string, LucideIcon>([['home', House], ['chats', MessageSquare], ['bots', Bot], ['terminal', SquareTerminal], ['browser', Globe],
  ['design', Palette], ['rooms', UsersRound], ['apps', Blocks], ['utilities', FolderOpen], ['automations', CalendarClock], ['settings', Settings]]);
const SCREEN_ICON: ReadonlyMap<string, LucideIcon> = new Map([...DESKTOP_RAIL_EXTRA_ITEMS, ...SIDEBAR_NAV_ITEMS].map((item) => [item.href, item.icon]));

interface Props {
  viewer?: FeatureViewer;
  current: string;
  search: string;
  compact: boolean;
  advanced: boolean;
  enterprise: boolean;
  desktopMode: DesktopSpace;
  /** The browser is the page that is shown (over the cells page). */
  browserPage?: boolean;
  /** Where the page's own list stands (LeftMenu), under the names. */
  listPlace?: ReactNode;
  /** Small things of the window above Settings. */
  foot?: ReactNode;
  needsYou: number;
  onNavigate?: () => void;
  onAction: (entry: DesktopRailEntry) => void;
}

const plainClick = (event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): boolean =>
  event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

function subscribeBrowserTurn(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const on = (e: Event) => {
    const turn = (e as CustomEvent<{ turn?: unknown }>).detail?.turn;
    (window as unknown as Record<string, unknown>).__elanousBrowserTurn = typeof turn === 'string' ? turn : null;
    onChange();
  };
  window.addEventListener('elanous:browser-turn', on);
  return () => window.removeEventListener('elanous:browser-turn', on);
}

function readBrowserTurn(): string | null {
  if (typeof window === 'undefined') return null;
  const v = (window as unknown as Record<string, unknown>).__elanousBrowserTurn;
  return typeof v === 'string' && v ? v : null;
}

export function DesktopRail({ current, search, compact, advanced, enterprise, desktopMode, browserPage = false, listPlace, foot, needsYou, onNavigate, onAction, viewer }: Props) {
  const t = useWords(), keys = useKeysHere();
  const limited = useLimitedMode();
  const browserTurn = useSyncExternalStore(subscribeBrowserTurn, readBrowserTurn, () => null);
  const badgeFor = (route: string, capability?: string) => wslBadgeText(limited.mode, limited.locale, route, capability);
  const context = { advanced, enterprise };
  const baseRows = desktopRailRows(DESKTOP_MENU_TREE, context);
  const featureId = (entry: DesktopRailEntry) => entry.action ? entry.id : entry.route.slice(1); // 출처: desktop routes start with '/'.
  const filterRows = (rows: readonly DesktopRailRow[]) => rows.filter(({ entry }) => mayUseFeature(featureId(entry), viewer).allowed && memberFunctionShown(featureId(entry), viewer?.functions))
    .map(({ entry, inside }) => ({ entry, inside: inside.filter(child => mayUseFeature(child.route.slice(1), viewer).allowed && memberFunctionShown(child.route.slice(1), viewer?.functions)) })); // 출처: desktop routes start with '/'.
  const rows = { top: filterRows(baseRows.top), bottom: filterRows(baseRows.bottom) };
  const utilities = shownUtilities(DESKTOP_UTILITIES, context).filter(u => mayUseFeature(u.id, viewer).allowed);
  const project = new URLSearchParams(search).get('project');
  // «You are here»: the cells page (/chat) answers by its mode (Chat or Terminal); /utility by Utilities; else the owner.
  const here = current === '/chat' ? (browserPage ? 'browser' : desktopModeView(desktopMode).activeEntry === '/term' ? 'terminal' : 'chats')
    : current === '/utility' || utilities.some((u) => !utilityHref(u).startsWith('/utility') && current === utilityHref(u).replace(/\/+$/, '')) ? 'utilities'
      : desktopRailOwner(DESKTOP_MENU_TREE, current === '/bots/detail' ? '/bots' : current)?.id;

  const glyph = (entry: DesktopRailEntry, active: boolean) => {
    const Icon = RAIL_ICON.get(entry.id) ?? SCREEN_ICON.get(entry.route) ?? LayoutGrid;
    return <Icon aria-hidden strokeWidth={1.75} data-rail-icon className={cn('h-[18px] w-[18px] shrink-0', active ? 'text-primary' : 'text-current')} />;
  };
  // One height and one left edge, folded and open: an icon stands at the same place in both. 14.5px is the middle of the folded column
  // (47 px less the icon's 18, halved), whatever letter size makes of the column's own px-2; the bell, the toggle and HQ do the same.
  const rowClass = (active: boolean, disabled = false) => cn('flex h-7 w-full items-center gap-3 rounded-md pl-[calc(14.5px-0.5rem)] text-[13px] transition-colors', !compact && 'pr-2',
    disabled ? 'cursor-not-allowed text-sidebar-foreground/35'
      : active ? 'bg-sidebar-accent text-sidebar-accent-foreground font-semibold'
        : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground');

  const hrefOf = (entry: DesktopRailEntry): string => {
    const target = desktopRailTarget(entry, { project, firstUtilityHref: utilities[0] ? utilityHref(utilities[0]) : null, modeQuery: DESKTOP_MODE_QUERY });
    return target.kind === 'link' ? target.href : entry.route;
  };

  const renderRow = ({ entry }: DesktopRailRow) => {
    const active = here === entry.id;
    const badge = (entry.id === 'home' || entry.route === '/work') && needsYou > 0;
    // Action rows use their policy ID as the capability ID (Browser shares the Chat route).
    const wslBadge = badgeFor(entry.route, entry.action ? entry.id : undefined);
    const state = mayUseFeature(featureId(entry), viewer).state;
    const name = `${t(entry.label)}${state === 'preview' ? ` · ${t('Preview')}` : ''}`;
    const title = entry.disabled ? name : entry.shortcut ? `${name} (${keys(entry.shortcut)})` : name;
    let control;
    if (entry.disabled) {
      control = (
        <button type="button" data-el={`desktop.rail.${entry.id}`} aria-disabled="true" title={title} aria-label={title}
          onClick={(event) => event.preventDefault()} className={rowClass(false, true)}>
          {glyph(entry, false)}
          {!compact && name}
        </button>
      );
    } else if (wslBadge) {
      control = (
        <a href={WSL_SETUP_URL} target="_blank" rel="noreferrer" data-el={`desktop.rail.${entry.id}`} title={`${title} · ${wslBadge}`}
          aria-label={`${name} · ${wslBadge}`} onClick={onNavigate} className={rowClass(active)}>
          {glyph(entry, active)}
          {!compact && name}
          <WslBadge label={wslBadge} compact={compact} />
        </a>
      );
    } else if (entry.action) {
      const turn = entry.id === 'browser' ? browserTurn : null;
      const actionTitle = turn ? `${title} · ${t(turn)}` : title;
      control = (
        <button type="button" data-el={`desktop.rail.${entry.id}`} data-elanous-rail-action={entry.id} data-browser-turn={turn ? '1' : undefined} onClick={() => onAction(entry)} title={actionTitle} aria-label={turn ? `${name}, ${t('My turn')}` : title}
          aria-keyshortcuts={entry.shortcut === '⌘⇧B' ? (keys('⌘⇧B') === '⌘⇧B' ? 'Meta+Shift+B' : 'Control+Shift+B') : undefined} className={rowClass(active)} aria-current={active ? 'page' : undefined}>
          {glyph(entry, active)}
          {!compact && name}
          {turn && (
            <span data-browser-turn-badge className={cn('rounded-full bg-primary px-1.5 py-0.5 text-[11px] font-semibold leading-none text-primary-foreground', compact ? 'absolute right-0 top-0 px-1' : 'ml-auto')}>
              {compact ? '!' : t('My turn')}
            </span>
          )}
          {!compact && !turn && entry.shortcut && <kbd className="ml-auto text-[11px] text-sidebar-foreground/50">{keys(entry.shortcut)}</kbd>}
        </button>
      );
    } else {
      const mode = entry.id === 'chats' ? 'chat' : entry.id === 'terminal' ? 'terminal' : null;
      control = (
        <Link href={hrefOf(entry) as never} data-el={`desktop.rail.${entry.id}`} aria-current={active ? 'page' : undefined} title={title} aria-label={title}
          onClick={(event) => {
            // On the cells page Chat and Terminal are modes of one page: switch in place.
            if (mode && current === '/chat' && plainClick(event)) {
              event.preventDefault();
              window.dispatchEvent(new CustomEvent(SELECT_DESKTOP_MODE_EVENT, { detail: mode }));
            }
            onNavigate?.();
          }}
          className={rowClass(active)}>
          {glyph(entry, active)}
          {!compact && name}
          {badge && (
            <span data-elanous-rail-badge="work" aria-label={t('{count} need you', { count: needsYou })} title={t('{count} need you', { count: needsYou })}
              className={cn('rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold leading-4 tabular-nums text-black', compact ? 'absolute right-0.5 top-0.5' : 'ml-auto')}>
              {needsYou}
            </span>
          )}
        </Link>
      );
    }

    return (
      <li key={entry.id} className="group/nav relative" data-rail-row={entry.id}>
        {control}
        {/* HQ-MENU — under Chat, only on the headquarters owner's screen. */}
        {entry.id === 'chats' && <HeadquartersEntry variant={compact ? 'menu-folded' : 'menu'} onNavigate={onNavigate} />}
      </li>
    );
  };

  // What belongs to the page that is shown stands under all the names, never between the icons: they keep their places.
  const shown = [...rows.top, ...rows.bottom].find(({ entry }) => entry.id === here);
  const insideLinks = !shown ? [] : shown.entry.id === 'utilities'
    ? utilities.map((u) => {
      const state = mayUseFeature(u.id, viewer).state;
      return { id: u.id, label: `${t(u.title)}${state === 'preview' ? ` · ${t('Preview')}` : state === 'hidden' ? ` · ${t('Not yet public')}` : ''}`, href: utilityHref(u), on: current === '/utility' ? new URLSearchParams(search).get('id') === u.id : current === utilityHref(u).replace(/\/+$/, '') };
    })
    : shown.inside.map((child) => ({ id: child.id, label: t(child.label), href: child.route, on: current === child.route || current.startsWith(`${child.route}/`) }));

  return (
    <>
      {/* LEFT-MENU-CALM-SCROLL — a system scroll bar (15 to 17 px on Windows) would cover the icons of a 47 px column. */}
      <div data-el="desktop.rail.scroll" className="calm-scroll flex min-h-0 flex-1 flex-col">
      <ul data-el="desktop.rail" data-elanous-rail-top className="shrink-0 space-y-0.5 px-2 pt-1">{rows.top.map(renderRow)}</ul>
      <div data-el="desktop.rail.page" hidden={compact} className={cn('mt-2 min-h-32 flex-1 flex-col border-t border-sidebar-border', !compact && 'flex')}>
        {!compact && shown && insideLinks.length > 0 && (
          <ul data-el={`desktop.rail.${shown.entry.id}.inside`} className="calm-scroll max-h-[50%] shrink-0 space-y-0.5 px-2 py-1">
            {insideLinks.map((link) => {
              const label = badgeFor(link.href);
              const Control = label ? 'a' : Link;
              return (
                <li key={link.id}>
                  <Control href={(label ? WSL_SETUP_URL : link.href) as never} data-el={`desktop.rail.${shown.entry.id}.inside.${link.id}`}
                    aria-current={link.on ? 'page' : undefined} onClick={onNavigate}
                    target={label ? '_blank' : undefined} rel={label ? 'noreferrer' : undefined}
                    className={cn('flex h-7 items-center rounded-md px-2 text-[13px] transition-colors',
                      link.on ? 'bg-primary/10 font-semibold text-foreground' : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground')}>
                    {link.label}
                    {label && <WslBadge label={label} />}
                    {link.href === '/work' && needsYou > 0 && <span className="ml-auto rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold leading-4 text-black">{needsYou}</span>}
                  </Control>
                </li>
              );
            })}
          </ul>
        )}
        {/* DESKTOP-APPS-FIND-RUN — the last apps run (one click runs again): the list of the Apps page. */}
        {!compact && here === 'apps' && <PinnedApps onNavigate={onNavigate} />}
        {listPlace}
      </div>
      </div>
      {/* The line under the page's list: it ends there, not somewhere above the bell. */}
      <div className={cn('shrink-0 px-2', !compact && 'border-t border-sidebar-border pt-1')}>
        {/* The desktop app puts its sign-in button here on pages without a place for it in their top bar (apps/desktop/src/desktop-sign-in.ts). */}
        <div data-el="desktop.rail.sign-in" />
        {foot}
      </div>
      {rows.bottom.length > 0 && (
        <ul data-elanous-rail-bottom className="shrink-0 space-y-0.5 px-2 py-1.5">
          {rows.bottom.map(renderRow)}
        </ul>
      )}
    </>
  );
}
