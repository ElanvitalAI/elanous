'use client';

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

import { useIsBareWebChat } from '@/lib/use-bare-webchat';
import { useIsDesktopEmbed } from '@/components/work/DesktopArtifactActions';
import { useInScreenCell } from '@/components/cells/ScreenCell';
import { useIsStageEmbed } from '@/components/chat/use-stage-link';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { LimitedModeProvider } from './LimitedModeBanner';
import { SidebarNav } from './SidebarNav';
import { DesktopCommandPalette } from './DesktopCommandPalette';
import { HitlNotifier } from '@/components/hitl/HitlNotifier';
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
import { usePwaRole } from '@/lib/pwa-role';
import { useScreenKeyboard } from '@/lib/use-screen-keyboard';
import { useDesktopShell } from '@/lib/desktop-menu-tree';
import { useDesktopView, useDesktopViewParts } from '@/lib/use-desktop-view';

const SIDEBAR_KEY = 'elanous.pwa.sidebarOpen';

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
  const simpleDesktop = desktop.desktop && desktopView === 'simple' && isPwaRoute(pathname, '/chat');
  const mobileChat = compact && isPwaRoute(pathname, '/chat');
  const bareWebChat = useIsBareWebChat();
  // DESKTOP-WORK-RIGHT-TAB — inside the desktop's right panel (?embed=desktop) the page is the whole view: no top bar,
  // sidebar or banners in a 500 px pane.
  // DESKTOP-ELAN-STAGE — the Work board the stage keeps beside its tiles (?embed=stage) is bare the same way.
  const inDesktopPane = useIsDesktopEmbed();
  const inStagePane = useIsStageEmbed();
  const inScreenCell = useInScreenCell();
  const desktopEmbed = inDesktopPane || inStagePane || inScreenCell;
  const wakeControl = useTopBarWakeLock();
  const keyboard = useScreenKeyboard();
  const polled = useShellActivity();
  // Raw run ids and their last log line are for the people who run the system: a «general» device does not show them.
  const role = usePwaRole();
  const activity: ShellActivitySnapshot = activityOverride ?? (role === 'general' ? { kind: 'quiet' } : polled);
  // 탭 방문 계측 — `elanous logs --category pwa.nav.visit`(트리아지 P1 · 탭의 «의미»를 수로).
  useNavVisitLog();

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const stored = window.localStorage.getItem(SIDEBAR_KEY);
    if (stored === '1') setSidebarOpen(true);
  }, []);

  const toggleSidebar = (): void => {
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
      <div className="flex h-dvh w-full flex-col bg-background text-foreground">
        <main className="flex-1 overflow-auto min-w-0">{children}</main>
      </div>
    );
  }

  return (
      <div className="group/shell flex h-dvh w-full flex-col bg-background text-foreground"
        data-keyboard={keyboard === null ? undefined : 'up'} style={keyboard === null ? undefined : { height: keyboard }}>
        <DesktopCommandPalette compact={compact} />
        <HitlNotifier />
        {/* On the chat the connect card says the same (WEB-CHAT-ACTIVITY-ERROR); other screens keep the banner. */}
        {!isPwaRoute(pathname, '/chat') && <AuthRequiredBanner />}
        {!mobileChat && <SkillProblemsBanner />}
        {/* An on-screen keyboard leaves about 270 px on an iPad held sideways: these rows give their place to the work. */}
        <div className="contents group-data-[keyboard=up]/shell:hidden">
        {(!simpleDesktop || viewParts.studios) && <StudioSwitcher />}
        {!simpleDesktop && !mobileChat && (compact
          ? <CompactTopBar onToggleSidebar={toggleSidebar} sidebarOpen={sidebarOpen} activity={activity} setWide={setWide} wakeControl={wakeControl} />
          : <TopBar onToggleSidebar={toggleSidebar} sidebarOpen={sidebarOpen} activity={activity} onCompactView={() => setWide(false)} wakeControl={wakeControl} />)}
        </div>
        <div className="flex flex-1 min-h-0">
          {/* md+ inline sidebar — expanded: w-56 with labels, collapsed:
              w-10 icon-only rail (U-6b) so navigation stays one tap away
              without re-opening the drawer. */}
          {bareWebChat || (simpleDesktop && !viewParts.rail) ? null : sidebarOpen ? (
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
          {sidebarOpen && !mobileChat && !bareWebChat && (!simpleDesktop || viewParts.rail) && (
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

          <main className="flex-1 overflow-auto min-w-0">{children}</main>
        </div>
        {!bareWebChat && <InstallBanner />}
        {showMobileBottomTabs({ compact, bareWebChat, userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent ?? '' }) && <MobileBottomTabs />}
      </div>
  );
}

export function AppShell(props: Parameters<typeof AppShellContent>[0]) {
  return <LimitedModeProvider><AppShellContent {...props} /></LimitedModeProvider>;
}
