'use client';

// Mobile-first top bar — single-row icon strip (h-9).
//
// Per user UX spec (iPad/iPhone narrow space):
//   - 사이드탭 접기 → ☰ hamburger (essential)
//   - 상단 숨기기 → h-9 thin strip, no brand text, no labels
//   - 셋팅 아이콘으로 기능 다 흡수 → ⚙️ popover holds theme + session
//   - 보이스 아이콘도 첫줄에 → 🎙 always visible
//   - 필수 표현외 모두 숨김 → no provider chip in main strip (in
//     settings popover instead)
//
// Layout (left → right):
//   [☰]                          [🎙] [⚙️]
//
// Voice icon stays visible per user request even though the WT-V-1
// quick-pass is parked (Tailscale magic-DNS WS handshake doesn't reach
// daemon — re-enabled when HTTPS path is wired).

import { type ReactNode, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Copy, Menu, Settings as SettingsIcon, Sun, X } from 'lucide-react';
import { COMPACT_MAX_WIDTH } from '@/lib/compact-mode';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useTheme, PWA_THEMES, THEME_LABELS, type ThemeName } from '@/components/providers/ThemeProvider';
import { toast } from 'sonner';
import { debugLog } from '@/lib/debug';
import { useWakeLock } from '@/lib/use-wake-lock';
import { cn } from '@/lib/utils';
import { useWords } from '@/lib/screen-words';
// 2026-05-07 — Workspace tab strip 을 TopBar 안 inline 으로 mount.
// useWorkspaceOptional 은 provider 미mount 환경 (예: pre-AppShell 테스트)
// 에서 null 반환 → 안전한 graceful no-op.
import { TopBarActivityIndicator } from './TopBarActivityIndicator';
import { NoticeBell } from '@/components/notices/NoticeBell';
import { ShareCaptureButton } from './ShareCaptureButton';
import type { ShellActivitySnapshot } from './activity-snapshot';
import { DESKTOP_MENU_TREE, useDesktopShell } from '@/lib/desktop-menu-tree';
import { desktopChromeShown } from '../../../../../src/maturity/desktop-menu-tree';

const WAKE_LOCK_KEY = 'elanous.pwa.wakeLockOn';

export interface TopBarWakeLock {
  on: boolean;
  status: ReturnType<typeof useWakeLock>;
  toggle: () => void;
}

export function useTopBarWakeLock(enabled = true): TopBarWakeLock {
  const [on, setOn] = useState(false);
  const status = useWakeLock(enabled && on);
  useEffect(() => {
    if (!enabled) return;
    try { if (window.localStorage.getItem(WAKE_LOCK_KEY) === '1') setOn(true); } catch { /* Storage is optional. */ }
  }, [enabled]);
  const toggle = (): void => {
    setOn((prev) => {
      const next = !prev;
      try { window.localStorage.setItem(WAKE_LOCK_KEY, next ? '1' : '0'); } catch { /* Keep the current choice. */ }
      debugLog('pwa.topbar.wake-lock.toggle', { next });
      return next;
    });
  };
  return { on, status, toggle };
}

interface Props {
  onToggleSidebar: () => void;
  /** The app window's left menu has the one button that folds it: this row then has none. */
  menuButton?: boolean;
  sidebarOpen: boolean;
  activity?: ShellActivitySnapshot;
  onCompactView?: () => void;
  sheetMode?: boolean;
  wakeControl?: TopBarWakeLock;
  /** The word «Studios» after the menu; its list opens over the page. */
  studios?: ReactNode;
}

export function TopBar({ onToggleSidebar, menuButton = true, sidebarOpen, activity, onCompactView, sheetMode = false, wakeControl, studios }: Props) {
  const { sessionId, config } = useDaemon();
  const { theme, setTheme } = useTheme();
  const t = useWords();
  // DESKTOP-MENU-TREE-V1 — in the desktop window the live-session strip, camera and microphone follow the policy
  // (hidden until verified · Settings → Advanced brings them back). A browser tab keeps them.
  const shell = useDesktopShell();
  const chromeShown = (id: string): boolean => !shell.desktop || desktopChromeShown(DESKTOP_MENU_TREE, id, { advanced: shell.advanced });
  const [settingsOpen, setSettingsOpen] = useState(sheetMode);
  const [narrowViewport, setNarrowViewport] = useState(false);
  const localWakeControl = useTopBarWakeLock(!wakeControl);
  const { on: wakeLockOn, status: wakeLock, toggle: toggleWakeLock } = wakeControl ?? localWakeControl;
  useEffect(() => {
    if (!onCompactView) return;
    const measure = () => setNarrowViewport(window.innerWidth <= COMPACT_MAX_WIDTH);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [onCompactView]);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Click-outside dismissal for the settings popover.
  useEffect(() => {
    if (!settingsOpen || sheetMode) return undefined;
    const onDocClick = (ev: MouseEvent): void => {
      if (!popoverRef.current) return;
      if (popoverRef.current.contains(ev.target as Node)) return;
      setSettingsOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [settingsOpen, sheetMode]);

  const copySession = async (): Promise<void> => {
    if (!sessionId) return;
    try {
      await navigator.clipboard.writeText(sessionId);
      toast.success(t('Copied'));
      debugLog('pwa.topbar.session-copy', { sessionId });
    } catch (err) {
      toast.error(t('Could not copy.'));
      debugLog('pwa.topbar.session-copy-error', { err: String(err) });
    }
  };

  return (
    <header className={sheetMode ? 'flex flex-col gap-2 text-xs' : 'flex h-9 shrink-0 items-center gap-1 border-b border-border bg-background px-2 text-xs'}>
      {/* ☰ sidebar toggle — discoverability: p-2 hit target + visible
          label so first-time users find it. Stays inside h-9 strip. */}
      {!sheetMode && menuButton && <button
        type="button"
        onClick={onToggleSidebar}
        aria-label={t(sidebarOpen ? 'close menu' : 'open menu')}
        title={t(sidebarOpen ? 'close menu' : 'open menu')}
        className="flex shrink-0 items-center gap-1.5 rounded-md p-2 text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        {sidebarOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
        <span className="hidden text-[11px] font-medium leading-none sm:inline">
          {t(sidebarOpen ? 'Close' : 'Menu')}
        </span>
      </button>}
      {studios}

      {/* 2026-05-07 dogfood feedback — workspace 탭 strip 을 TopBar
          안 inline 으로 mount. provider 가 AppShell 위에 있어 모든 route
          에서 동일 state. 빈 워크스페이스 (탭 0개) 일 때는 자체 hidden
          → 첫 진입 사용자가 메뉴 + 아이콘만 보게 정리. */}
      {activity && chromeShown('topbar.activity') && <TopBarActivityIndicator snapshot={activity} />}

      <div className={sheetMode ? 'flex flex-wrap items-center gap-2' : 'ml-auto flex items-center gap-1'}>
        {onCompactView && narrowViewport && (
          <button type="button" onClick={onCompactView} className="rounded-md px-2 py-1 text-muted-foreground hover:bg-accent hover:text-foreground">
            {t('Compact view')}
          </button>
        )}
        {/* 📷 SC1 공유용 캡처(beta) — 가린 화면을 데몬에 저장 */}
        {!sheetMode && menuButton && <NoticeBell />}
        {chromeShown('topbar.share-capture') && <ShareCaptureButton />}
        {/* ⚙️ settings popover — absorbs theme + session + provider */}
        <div ref={popoverRef} className={sheetMode ? 'w-full' : 'relative'}>
          <button
            type="button"
            onClick={() => setSettingsOpen((v) => !v)}
            aria-expanded={sheetMode ? settingsOpen : undefined}
            aria-label={t('Quick settings')}
            title={t('Quick settings')}
            className={cn(
              'rounded-md p-1.5 hover:bg-accent', sheetMode && 'flex items-center',
              settingsOpen ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <SettingsIcon className="h-4 w-4" />
            {sheetMode && <span className="ml-1">{t('Settings')}</span>}
          </button>
          {settingsOpen && (
            <div className={sheetMode ? 'w-full rounded-md border border-border bg-popover p-2' : 'absolute right-0 top-full z-50 mt-1 min-w-[240px] rounded-md border border-border bg-popover p-2 shadow-md'}>
              {/* Session row */}
              <div className="mb-2 border-b border-border pb-2">
                <div className="mb-1 text-[11px] uppercase tracking-wide text-muted-foreground">
                  {t('Conversation number (for support)')}
                </div>
                <button
                  type="button"
                  onClick={copySession}
                  className="flex w-full items-center justify-between rounded border border-border bg-card px-2 py-1 font-mono text-[11px] hover:bg-secondary"
                  title={t('Copy')}
                >
                  <span className="truncate">{sessionId || t('Not connected')}</span>
                  <Copy className="ml-2 h-3 w-3 shrink-0" />
                </button>
                {config.provider && (
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {t('AI in use')}: <span className="font-medium text-foreground">{config.provider}</span>
                  </div>
                )}
              </div>

              {/* Wake-lock toggle (WT-N-6) — phone/iPad keeps screen on
                  during long-running terminal commands. Hidden when the
                  browser doesn't expose the API or HTTP context blocks it. */}
              {wakeLock.supported && (
                <div className="mb-2 border-b border-border pb-2">
                  <div className="mb-1 text-[11px] uppercase tracking-wide text-muted-foreground">
                    {t('Screen')}
                  </div>
                  <button
                    type="button"
                    onClick={toggleWakeLock}
                    className={cn(
                      'flex w-full items-center justify-between rounded-sm px-2 py-1 text-xs hover:bg-accent',
                      wakeLockOn && 'bg-accent text-accent-foreground',
                    )}
                    title={t(wakeLockOn ? 'Let the screen sleep' : 'Keep the screen awake')}
                  >
                    <span className="flex items-center gap-1.5">
                      <Sun className={cn('h-3.5 w-3.5', wakeLockOn && 'text-amber-500')} aria-hidden />
                      {t('Keep the screen awake')}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {t(wakeLock.held ? 'On' : wakeLockOn ? 'Turning on…' : 'Off')}
                    </span>
                  </button>
                  {wakeLock.error && (
                    <p className="mt-1 truncate text-[11px] text-rose-500" title={wakeLock.error}>
                      {wakeLock.error}
                    </p>
                  )}
                </div>
              )}

              {/* Theme picker */}
              <div className="mb-1">
                <div className="mb-1 text-[11px] uppercase tracking-wide text-muted-foreground">
                  {t('Appearance')}
                </div>
                <ul className="max-h-56 overflow-auto">
                  {PWA_THEMES.map((name: ThemeName) => (
                    <li key={name}>
                      <button
                        type="button"
                        className={cn(
                          'flex w-full items-center justify-between rounded-sm px-2 py-1 text-xs hover:bg-accent',
                          name === theme && 'bg-accent text-accent-foreground',
                        )}
                        onClick={() => {
                          setTheme(name);
                          debugLog('pwa.topbar.theme', { theme: name });
                        }}
                      >
                        <span className="truncate">{t(THEME_LABELS[name])}</span>
                        {name === theme && <span className="ml-2 text-[11px]">✓</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Link to full /settings page */}
              <div className="mt-2 border-t border-border pt-2">
                <Link
                  href="/settings"
                  className="block rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                  onClick={() => setSettingsOpen(false)}
                >
                  {t('All settings')}
                </Link>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
