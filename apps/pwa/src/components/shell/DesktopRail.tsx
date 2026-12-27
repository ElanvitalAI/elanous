'use client';

// DESKTOP-RAIL-EMOJI-MENU (polish goal · Figma xq2JyLt9… Page 1 · 5:55 · 11:75) — the desktop window's left rail, drawn in the
// order graphs/policies/desktop-menu-tree.yaml `rail:` lists it: Home · Chat · Terminal · Browser · Design · Rooms (disabled)
// · Apps · Utilities · Automations · Settings. No code constant decides the order, the glyphs or which item is inert.
// Older destinations (Overview · Work · Copilot · Project · Agents · Space) are kept INSIDE their rail item (`inside:`) and
// list under it while you are in that item; the Utilities registry lists under Utilities the same way.
// Stable ids: data-el="desktop.rail.<id>" on every row · data-el="desktop.rail.<id>.inside.<child id>" on what is inside.
import { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { LayoutGrid, type LucideIcon } from 'lucide-react';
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

/** An item without an emoji (an advanced route) keeps its screen icon. */
const SCREEN_ICON: ReadonlyMap<string, LucideIcon> = new Map([...DESKTOP_RAIL_EXTRA_ITEMS, ...SIDEBAR_NAV_ITEMS].map((item) => [item.href, item.icon]));

interface Props {
  viewer?: FeatureViewer;
  current: string;
  search: string;
  compact: boolean;
  advanced: boolean;
  enterprise: boolean;
  desktopMode: DesktopSpace;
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

export function DesktopRail({ current, search, compact, advanced, enterprise, desktopMode, needsYou, onNavigate, onAction, viewer }: Props) {
  const t = useWords(), keys = useKeysHere();
  const limited = useLimitedMode();
  const browserTurn = useSyncExternalStore(subscribeBrowserTurn, readBrowserTurn, () => null);
  const badgeFor = (route: string, capability?: string) => wslBadgeText(limited.mode, limited.locale, route, capability);
  const context = { advanced, enterprise };
  const baseRows = desktopRailRows(DESKTOP_MENU_TREE, context);
  const featureId = (entry: DesktopRailEntry) => entry.action ? entry.id : entry.route.slice(1); // 출처: desktop routes start with '/'.
  const filterRows = (rows: readonly DesktopRailRow[]) => rows.filter(({ entry }) => mayUseFeature(featureId(entry), viewer).allowed)
    .map(({ entry, inside }) => ({ entry, inside: inside.filter(child => mayUseFeature(child.route.slice(1), viewer).allowed) })); // 출처: desktop routes start with '/'.
  const rows = { top: filterRows(baseRows.top), bottom: filterRows(baseRows.bottom) };
  const utilities = shownUtilities(DESKTOP_UTILITIES, context).filter(u => mayUseFeature(u.id, viewer).allowed);
  const project = new URLSearchParams(search).get('project');
  // «You are here»: the cells page (/chat) answers by its mode (Chat or Terminal); /utility by Utilities; else the owner.
  const here = current === '/chat' ? (desktopModeView(desktopMode).activeEntry === '/term' ? 'terminal' : 'chats')
    : current === '/utility' || utilities.some((u) => !utilityHref(u).startsWith('/utility') && current === utilityHref(u).replace(/\/+$/, '')) ? 'utilities'
      : desktopRailOwner(DESKTOP_MENU_TREE, current === '/bots/detail' ? '/bots' : current)?.id;

  const glyph = (entry: DesktopRailEntry, active: boolean) => {
    if (entry.emoji) return <span aria-hidden data-rail-emoji className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-[15px] leading-none">{entry.emoji}</span>;
    const Icon = SCREEN_ICON.get(entry.route) ?? LayoutGrid;
    return <Icon className={cn('h-4 w-4 shrink-0', active ? 'text-primary' : 'text-current')} />;
  };
  const rowClass = (active: boolean, disabled = false) => cn('flex w-full items-center rounded-md text-sm transition-colors',
    compact ? 'justify-center px-1.5 py-2' : 'gap-3 px-3 py-2',
    disabled ? 'cursor-not-allowed text-sidebar-foreground/35'
      : active ? 'bg-primary/15 text-foreground font-semibold ring-1 ring-primary/40'
        : 'text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground');

  const hrefOf = (entry: DesktopRailEntry): string => {
    const target = desktopRailTarget(entry, { project, firstUtilityHref: utilities[0] ? utilityHref(utilities[0]) : null, modeQuery: DESKTOP_MODE_QUERY });
    return target.kind === 'link' ? target.href : entry.route;
  };

  const renderRow = ({ entry, inside }: DesktopRailRow) => {
    const active = here === entry.id;
    const badge = (entry.id === 'home' || entry.route === '/work') && needsYou > 0;
    // Action rows use their policy ID as the capability ID (Browser shares the Chat route).
    const wslBadge = badgeFor(entry.route, entry.action ? entry.id : undefined);
    const state = mayUseFeature(featureId(entry), viewer).state;
    const name = `${t(entry.label)}${state === 'preview' ? ` · ${t('Preview')}` : state === 'hidden' ? ` · ${t('Not yet public')}` : ''}`;
    const title = entry.disabled ? t('{name} — coming soon', { name }) : entry.shortcut ? `${name} (${keys(entry.shortcut)})` : name;
    let control;
    if (entry.disabled) {
      // Inert: drawn and focusable (it is on the canonical screen) but a click or Enter does nothing.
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
          aria-keyshortcuts={entry.shortcut === '⌘⇧B' ? (keys('⌘⇧B') === '⌘⇧B' ? 'Meta+Shift+B' : 'Control+Shift+B') : undefined} className={rowClass(false)}>
          {glyph(entry, false)}
          {!compact && name}
          {turn && (
            <span data-browser-turn-badge className={cn('rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-semibold leading-none text-primary-foreground', compact ? 'ml-1' : 'ml-auto')}>
              {compact ? '!' : t('My turn')}
            </span>
          )}
          {!compact && !turn && entry.shortcut && <kbd className="ml-auto text-[10px] text-sidebar-foreground/50">{keys(entry.shortcut)}</kbd>}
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
              className={cn('rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold leading-4 tabular-nums text-black', compact ? 'absolute right-0.5 top-0.5' : 'ml-auto')}>
              {needsYou}
            </span>
          )}
        </Link>
      );
    }
    const open = active && !compact;
    const insideLinks = entry.id === 'utilities'
      ? utilities.map((u) => {
        const state = mayUseFeature(u.id, viewer).state;
        return { id: u.id, emoji: undefined, label: `${t(u.title)}${state === 'preview' ? ` · ${t('Preview')}` : state === 'hidden' ? ` · ${t('Not yet public')}` : ''}`, href: utilityHref(u), on: current === '/utility' ? new URLSearchParams(search).get('id') === u.id : current === utilityHref(u).replace(/\/+$/, '') };
      })
      : inside.map((child) => ({ id: child.id, emoji: child.emoji, label: t(child.label), href: child.route, on: current === child.route || current.startsWith(`${child.route}/`) }));
    return (
      <li key={entry.id} className="group/nav relative" data-rail-row={entry.id}>
        {control}
        {open && insideLinks.length > 0 && (
          <ul data-el={`desktop.rail.${entry.id}.inside`} className="ml-5 mt-1 space-y-0.5 border-l border-sidebar-border pl-2">
            {insideLinks.map((link) => {
              const label = badgeFor(link.href);
              const Control = label ? 'a' : Link;
              return (
                <li key={link.id}>
                  <Control href={(label ? WSL_SETUP_URL : link.href) as never} data-el={`desktop.rail.${entry.id}.inside.${link.id}`}
                    aria-current={link.on ? 'page' : undefined} onClick={onNavigate}
                    target={label ? '_blank' : undefined} rel={label ? 'noreferrer' : undefined}
                    className={cn('flex items-center rounded px-2 py-1 text-xs transition-colors',
                      link.on ? 'bg-primary/10 font-semibold text-foreground' : 'text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground')}>
                    {link.emoji && <span aria-hidden className="mr-1">{link.emoji}</span>}{link.label}
                    {label && <WslBadge label={label} />}
                    {link.href === '/work' && needsYou > 0 && <span className="ml-auto rounded-full bg-amber-500 px-1.5 text-[10px] font-semibold leading-4 text-black">{needsYou}</span>}
                  </Control>
                </li>
              );
            })}
          </ul>
        )}
        {/* DESKTOP-APPS-FIND-RUN — the last apps run, pinned under Apps (one click runs again). */}
        {!compact && entry.route === '/apps' && <PinnedApps onNavigate={onNavigate} />}
        {/* HQ-MENU — under Chat, only on the headquarters owner's screen. */}
        {entry.id === 'chats' && <HeadquartersEntry variant={compact ? 'rail' : 'row'} onNavigate={onNavigate} />}
      </li>
    );
  };

  return (
    <>
      <div className={cn('flex-1', compact ? 'px-1 py-2' : 'px-2 py-3')}>
        <ul data-el="desktop.rail" data-elanous-rail-top className="space-y-1">{rows.top.map(renderRow)}</ul>
      </div>
      {rows.bottom.length > 0 && (
        <ul data-elanous-rail-bottom className={cn('mt-auto space-y-1 border-t border-sidebar-border', compact ? 'px-1 py-2' : 'px-2 py-2')}>
          {rows.bottom.map(renderRow)}
        </ul>
      )}
    </>
  );
}
