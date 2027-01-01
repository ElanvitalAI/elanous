'use client';

import { WindowTitleLineProvider } from './WindowTitleLine';

// Mobile-first shell — iPad / iPhone 좁은 공간 우선.
//
// Layout:
//   ┌─────────────────────────────────────────────┐
//   │ TopBar (h-9) — single-row icon strip         │
//   │ [☰] [session] [theme] [voice]                │
//   ├─────────────────────────────────────────────┤
//   │           main content                       │
//   │                                              │
//   └─────────────────────────────────────────────┘
//
// Sidebar:
//   - default COLLAPSED on every viewport (saves vertical space on
//     iPad, horizontal on phone). User toggles via the ☰ hamburger.
//   - md+: collapsed = w-10 icon-only narrow rail · expanded = inline
//     aside (w-56). The narrow rail keeps Voice/Chat/Intake/Control/
//     Terminal/Settings reachable without re-opening the drawer (U-6b).
//   - <md (phone): collapsed = no sidebar (max content area on phone)
//     · expanded = drawer overlay with backdrop, click backdrop to close.
//   - State persists to localStorage so the user's preference survives
//     reload.
//
// The app window (ONE-LEFT-MENU · 대표 12-28) has none of the two: LeftMenu is its one column at the left, on every page and in both
// views, from under the title line to the bottom; the rows of the full view stand beside it, not above it.

import { useIsBareWebChat } from '@/lib/use-bare-webchat';
import { useHqOutside } from '@/lib/hq-outside';
import { OutsideShell } from './OutsideShell';
import { useIsDesktopEmbed } from '@/components/work/DesktopArtifactActions';
import { useInScreenCell } from '@/components/cells/ScreenCell';
import { useIsStageEmbed } from '@/components/chat/use-stage-link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { LimitedModeProvider } from './LimitedModeBanner';
import { LeftMenu } from './LeftMenu';
import { SidebarNav } from './SidebarNav';
import { DesktopCommandPalette } from './DesktopCommandPalette';
import { NoticeCenter, NoticeListHere } from '@/components/notices/NoticeCenter';
import { PhoneZone } from '@/components/notices/PhoneZone';
import { useInPhoneApp } from '@/lib/phone-look';
import { CaptureWindow } from '@/components/saved/CaptureWindow';
import { SharePicker } from '@/components/share/SharePicker';
import { DrawHost } from '@/components/draw/DrawHost';
import { LookAtThis } from '@/components/look/LookAtThis';
import { TopBar, useTopBarWakeLock } from './TopBar';
import { CompactTopBar } from './CompactTopBar';
import { MobileBottomTabs } from './MobileBottomTabs';
import { showMobileBottomTabs } from './mobile-tabs-rule';
import { useCompactMode } from '@/lib/compact-mode';
import type { ShellActivitySnapshot } from './activity-snapshot';
import { useShellActivity } from './use-shell-activity';
import { InstallBanner } from '@/components/install-banner';
import { AuthRequiredBanner } from './AuthRequiredBanner';
import { SkillProblemsBanner } from './SkillProblemsBanner';
import { StudioSwitcher } from './StudioSwitcher';
import { useNavVisitLog } from './use-nav-visit-log';
import { isPwaRoute } from '@/lib/route-path';
import { closedMemberFunctionAt } from '../../../../../src/members/closed-member-functions';
import { ClosedMemberFunctionPage } from './ClosedMemberFunction';
import { useFeatureViewer } from '@/lib/use-feature-viewer';
import { usePwaRole } from '@/lib/pwa-role';
import { useScreenKeyboard } from '@/lib/use-screen-keyboard';
import { useWords } from '@/lib/screen-words';
import { OtherComputerPane } from './OtherComputerPane';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { useDesktopView, useDesktopViewKey, useDesktopViewParts } from '@/lib/use-desktop-view';
import { DESKTOP_SIDE_EVENT, desktopSideEntry } from '@/lib/desktop-sides';
import { LeftMenuContext, loadLeftMenu, saveLeftMenu, SIDEBAR_KEY } from '@/lib/left-menu';

function AppShellContent({
  children,
  activity: activityOverride,
}: {
  children: React.ReactNode;
  activity?: ShellActivitySnapshot;
}) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const desktop = useDesktopShell();
  const [desktopView] = useDesktopView();
  const [viewParts] = useDesktopViewParts();
  const { compact, setWide } = useCompactMode();
  const pathname = usePathname();
  const words = useWords();
  // The simple view holds on every page of the app: no rows above the page (CEO 12-28).
  const simpleApp = desktop.desktop && desktopView === 'simple';
  const onChat = isPwaRoute(pathname, '/chat');
  const simpleDesktop = simpleApp && onChat;
  useDesktopViewKey(desktop.desktop && !onChat); // the chat page has its own (CellShell)
  const bareWebChat = useIsBareWebChat();
  const phoneTabs = showMobileBottomTabs({ compact, bareWebChat, userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent ?? '' });
  // The start page is the chat too. On a phone it has the chat's own head line and no second bar; what that bar holds stands behind «More» below.
  const mobileChat = compact && (onChat || (phoneTabs && isPwaRoute(pathname, '/')));
  // DESKTOP-WORK-RIGHT-TAB — inside the desktop's right panel (?embed=desktop) the page is the whole view: no top bar,
  // sidebar or banners in a 500 px pane.
  // DESKTOP-ELAN-STAGE — the Work board the stage keeps beside its tiles (?embed=stage) is bare the same way.
  const inDesktopPane = useIsDesktopEmbed();
  const inStagePane = useIsStageEmbed();
  const inScreenCell = useInScreenCell();
  const inPhoneApp = useInPhoneApp();
  const desktopEmbed = inDesktopPane || inStagePane || inScreenCell || inPhoneApp;
  const wakeControl = useTopBarWakeLock();
  const keyboard = useScreenKeyboard();
  const polled = useShellActivity();
  // Raw run ids and their last log line are for the people who run the system: a «general» device does not show them.
  const role = usePwaRole();
  const viewer = useFeatureViewer();
  const closedHere = closedMemberFunctionAt(pathname || '/', viewer.functions);
  const activity: ShellActivitySnapshot = activityOverride ?? (role === 'general' ? { kind: 'quiet' } : polled);
  // 탭 방문 계측 — `elanous logs --category pwa.nav.visit`(트리아지 P1 · 탭의 «의미»를 수로).
  useNavVisitLog();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const stored = window.localStorage.getItem(SIDEBAR_KEY);
    if (stored === '1') setSidebarOpen(true);
  }, []);

  // ONE-LEFT-MENU — folded or open is said in one place and holds for every page of the app window.
  const [menuOpen, setMenuOpen] = useState(false);
  const [listPlace, setListPlace] = useState<HTMLElement | null>(null);
  const [footPlace, setFootPlace] = useState<HTMLElement | null>(null);
  const menuNow = useRef(menuOpen);
  menuNow.current = menuOpen;
  const foldMenu = useCallback((open?: boolean) => {
    const next = open ?? !menuNow.current;
    setMenuOpen(next);
    try { saveLeftMenu(window.localStorage, next); } catch { /* It still holds while the app runs. */ }
  }, []);
  useEffect(() => {
    if (!desktop.desktop) return;
    try { setMenuOpen(loadLeftMenu(window.localStorage)); } catch { /* folded */ }
    // View › Show or Hide the Left Side and its key (apps/desktop right-panel.ts toggleSide).
    const onSide = (event: Event): void => { const entry = desktopSideEntry((event as CustomEvent).detail); if (entry?.side === 'left') foldMenu(entry.shown); };
    window.addEventListener(DESKTOP_SIDE_EVENT, onSide);
    return () => window.removeEventListener(DESKTOP_SIDE_EVENT, onSide);
  }, [desktop.desktop, foldMenu]);
  const oneMenu = desktop.desktop && !bareWebChat && !desktopEmbed;
  const menu = useMemo(() => (oneMenu ? { open: menuOpen, listPlace, footPlace } : null), [oneMenu, menuOpen, listPlace, footPlace]);

  const toggleSidebar = (): void => {
    if (oneMenu) { foldMenu(); return; }
    setSidebarOpen((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(SIDEBAR_KEY, next ? '1' : '0');
      }
      return next;
    });
  };

  const closeSidebar = (): void => {
    setSidebarOpen(false);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SIDEBAR_KEY, '0');
    }
  };

  if (desktopEmbed) {
    return (
      <div className="flex h-dvh min-h-0 w-full flex-1 flex-col bg-background text-foreground">
        {!inScreenCell && <CaptureWindow />}
        {!inScreenCell && <DrawHost />}
        <PhoneZone />
        {inPhoneApp && <NoticeListHere />}
        <SharePicker />
        <main className="flex-1 overflow-auto min-w-0">{closedHere ? <ClosedMemberFunctionPage item={closedHere} /> : children}</main>
      </div>
    );
  }

  return (
      <div className="group/shell flex h-dvh min-h-0 w-full flex-1 flex-col bg-background text-foreground"
        data-keyboard={keyboard === null ? undefined : 'up'} style={keyboard === null ? undefined : { height: keyboard }}>
        <WindowTitleLineProvider>
        <LeftMenuContext.Provider value={menu}>
        <DesktopCommandPalette compact={compact} />
        <NoticeCenter />
        {!bareWebChat && <CaptureWindow />}
        {!bareWebChat && <SharePicker />}
        {!bareWebChat && <LookAtThis />}
        <DrawHost />
        <div className="flex min-h-0 flex-1">
        {oneMenu && <OtherComputerPane />}
        {oneMenu && <LeftMenu open={menuOpen} onToggle={() => foldMenu()} listRef={setListPlace} footRef={setFootPlace} />}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* On the chat the connect card says the same (WEB-CHAT-ACTIVITY-ERROR); other screens keep the banner. */}
        {!isPwaRoute(pathname, '/chat') && <AuthRequiredBanner />}
        {!(compact && onChat) && <SkillProblemsBanner />}
        {/* An on-screen keyboard leaves about 270 px on an iPad held sideways: these rows give their place to the work. */}
        <div className="contents group-data-[keyboard=up]/shell:hidden">
        {simpleDesktop && viewParts.studios && <StudioSwitcher />}
        {!simpleApp && !mobileChat && (compact
          ? <CompactTopBar studios={<StudioSwitcher />} menuButton={!oneMenu} onToggleSidebar={toggleSidebar} sidebarOpen={oneMenu ? menuOpen : sidebarOpen} activity={activity} setWide={setWide} wakeControl={wakeControl} />
          : <TopBar studios={<StudioSwitcher inline />} menuButton={!oneMenu} onToggleSidebar={toggleSidebar} sidebarOpen={sidebarOpen} activity={activity} onCompactView={() => setWide(false)} wakeControl={wakeControl} />)}
        </div>
        <div className="flex flex-1 min-h-0">
          {/* md+ inline sidebar — expanded: w-56 with labels, collapsed:
              w-10 icon-only rail (U-6b) so navigation stays one tap away
              without re-opening the drawer. */}
          {bareWebChat || oneMenu ? null : sidebarOpen ? (
            <aside className="hidden md:flex md:w-56 md:flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
              <SidebarNav onNavigate={closeSidebar} onClose={closeSidebar} />
            </aside>
          ) : (
            <aside className="hidden md:flex md:w-10 has-[[data-elanous-hq-entry]]:md:w-14 md:flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground">
              <SidebarNav onNavigate={closeSidebar} compact />
            </aside>
          )}

          {/* mobile drawer overlay — collapsed = nothing (max content
              area on phone); expanded = full-width drawer with backdrop. */}
          {sidebarOpen && !mobileChat && !bareWebChat && !oneMenu && (
            <>
              <button
                type="button"
                aria-label="close menu"
                className="fixed inset-0 z-30 bg-black/40 md:hidden"
                onClick={closeSidebar}
              />
              <aside className={compact
                ? 'fixed left-0 top-10 z-40 h-[calc(100dvh-2.5rem)] w-56 border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:hidden'
                : 'fixed left-0 top-9 z-40 h-[calc(100dvh-2.25rem)] w-56 border-r border-sidebar-border bg-sidebar text-sidebar-foreground md:hidden'}>
                <SidebarNav onNavigate={closeSidebar} onClose={closeSidebar} />
              </aside>
            </>
          )}

          <main className="flex-1 overflow-auto min-w-0">{closedHere ? <ClosedMemberFunctionPage item={closedHere} /> : children}</main>
        </div>
        {!bareWebChat && <InstallBanner />}
        </div>
        </div>
        {phoneTabs && <MobileBottomTabs {...(mobileChat && !simpleApp ? { bar: (close: () => void) => <>
          <StudioSwitcher />
          <TopBar sheetMode menuButton={false} onToggleSidebar={toggleSidebar} sidebarOpen={false} activity={activity} wakeControl={wakeControl} />
          <button type="button" className="mt-2 min-h-11 w-full rounded-md px-3 text-left text-sm hover:bg-accent" onClick={() => { close(); setWide(true); }}>{words('Wide view')}</button>
        </> } : {})} />}
        </LeftMenuContext.Provider>
        </WindowTitleLineProvider>
      </div>
  );
}

export function AppShell(props: Parameters<typeof AppShellContent>[0]) {
  const outside = useHqOutside(), { compact } = useCompactMode();
  // HQ-OUTSIDE-SCREENS — behind the outside door the app has a small frame of its own.
  if (outside) return <LimitedModeProvider><OutsideShell parts={outside} compact={compact}>{props.children}</OutsideShell></LimitedModeProvider>;
  return <LimitedModeProvider><AppShellContent {...props} /></LimitedModeProvider>;
}
