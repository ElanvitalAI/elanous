'use client';

// BACKLOG #21 — bottom drawer banner that nudges the user to install
// the PWA. Mounted in AppShell so every PWA route surfaces the prompt
// once. Supports two flows:
//
// 1. Android / desktop Chrome / Edge — capture `beforeinstallprompt`
//    and call `prompt()` on click.
// 2. iOS Safari — no programmatic install; render manual instructions
//    ("공유 → 홈 화면에 추가") with a Share icon hint.
//
// Dismiss is sticky for 7 days (install-banner-state.ts) and the banner
// stays hidden when the app is already running standalone.

import { Suspense, useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { Download, Share, X } from 'lucide-react';
import { debugLog } from '@/lib/debug';
import { useCompactMode } from '@/lib/compact-mode';
import { useInPhoneApp } from '@/lib/phone-look';
import { useQuietSurfaceActive } from '@/lib/quiet-surface';
import {
  detectPlatform,
  isStandalone,
  quietFor,
  readDismissAt,
  recordDismiss,
  shouldShow,
  type InstallPlatform,
} from '@/lib/install-banner-state';
import { isPwaRoute } from '@/lib/route-path';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function InstallBanner() {
  return <Suspense fallback={null}><InstallBannerContent /></Suspense>;
}

function InstallBannerContent() {
  const [visible, setVisible] = useState(false);
  const [platform, setPlatform] = useState<InstallPlatform>('unsupported');
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const pathname = usePathname();
  const { compact } = useCompactMode();
  // GRAPH-WIZARD — the editor's «말로 만들기» needs the whole screen; the banner comes back when it closes.
  const quietSurface = useQuietSurfaceActive();
  // Inside the phone app there is nothing to install.
  const inPhoneApp = useInPhoneApp();
  const searchParams = useSearchParams();
  const capture = searchParams?.get('capture');
  const demo = searchParams?.get('demo');
  const installed = useRef(false);
  const currentPlatform = useRef<InstallPlatform>('unsupported');

  const decide = (currentPlatform: InstallPlatform) => {
    let stored: string | null = null;
    try { stored = window.localStorage.getItem('elanous.inside.demo'); } catch { /* storage unavailable */ }
    const decision = shouldShow({
      now: Date.now(),
      standalone: isStandalone(),
      platform: currentPlatform,
      dismissedAt: readDismissAt(),
      // A stubbed window (shell tests) may have no location; without a URL there is nothing to quiet.
      quiet: window.location?.href ? quietFor(window.location.href, stored) : false,
    });
    setVisible(decision.show && !installed.current);
    return decision;
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onPrompt = (ev: Event): void => {
      ev.preventDefault();
      setInstallEvent(ev as BeforeInstallPromptEvent);
      currentPlatform.current = 'beforeInstallPromptCapable';
      setPlatform(currentPlatform.current);
      const decision = decide(currentPlatform.current);
      debugLog('pwa.install-banner.beforeinstallprompt', { decision });
    };

    window.addEventListener('beforeinstallprompt', onPrompt as EventListener);

    // Initial decision for iOS Safari (no event to wait for).
    const initialPlatform = detectPlatform(navigator.userAgent, false);
    currentPlatform.current = initialPlatform;
    setPlatform(initialPlatform);
    const initialDecision = decide(initialPlatform);
    debugLog('pwa.install-banner.mount', {
      platform: initialPlatform,
      decision: initialDecision,
    });

    const onAppInstalled = (): void => {
      installed.current = true;
      setVisible(false);
      debugLog('pwa.install-banner.appinstalled');
    };
    const onDemo = (): void => { decide(currentPlatform.current); };
    window.addEventListener('appinstalled', onAppInstalled);
    window.addEventListener('elanous:inside-demo', onDemo);

    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt as EventListener);
      window.removeEventListener('appinstalled', onAppInstalled);
      window.removeEventListener('elanous:inside-demo', onDemo);
    };
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined') decide(currentPlatform.current);
  }, [pathname, capture, demo]);

  const dismiss = (): void => {
    setVisible(false);
    recordDismiss(Date.now());
    debugLog('pwa.install-banner.dismiss');
  };

  const triggerInstall = async (): Promise<void> => {
    if (!installEvent) return;
    try {
      await installEvent.prompt();
      const choice = await installEvent.userChoice;
      debugLog('pwa.install-banner.userChoice', { outcome: choice.outcome });
      // accepted: appinstalled handler hides; dismissed: respect 7d.
      if (choice.outcome === 'dismissed') {
        recordDismiss(Date.now());
        setVisible(false);
      }
    } catch (e) {
      debugLog('pwa.install-banner.prompt-error', { reason: String(e) });
    } finally {
      setInstallEvent(null);
    }
  };

  if (!visible || inPhoneApp || quietSurface || (isPwaRoute(pathname, '/chat') && compact)) return null;

  // ⛔ 고정 층(`fixed bottom-0`)으로 띄우지 않는다 — AppShell 세로 띠(`h-screen flex-col`)의 마지막 칸으로
  //  자리를 차지해, 본문이 그만큼 줄고 채팅 입력칸이 띠 «위»에 남는다(10-02 0.2.9 릴리스 게이트 C2a·C2b 실측:
  //  1280×800 에서 입력칸 가운데를 누르면 띠의 글이 클릭을 받아 입력이 안 됐다).

  return (
    <div
      role="dialog"
      aria-label="elanous 홈 화면에 추가"
      data-testid="install-banner"
      className="shrink-0 border-t border-border bg-card/95 px-4 py-3 shadow-lg backdrop-blur"
    >
      <div className="mx-auto flex max-w-2xl items-start gap-3">
        <div className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-primary/30 bg-primary/10 text-primary">
          <Download className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">elanous 를 홈 화면에 추가하세요</p>
          {platform === 'iosSafari' ? (
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              <Share className="inline-block h-3.5 w-3.5 align-text-bottom" /> 공유 버튼 →
              <span className="mx-1 rounded bg-muted px-1 font-medium">홈 화면에 추가</span>
              를 누르면 앱처럼 쓸 수 있습니다 · 알림·카메라를 쓰고 화면을 닫아도 대화가 이어집니다.
            </p>
          ) : (
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              한 번 눌러 설치하면 앱처럼 열리고, 알림을 받고, 화면을 닫아도 대화가 이어집니다.
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {platform === 'beforeInstallPromptCapable' && installEvent && (
            <button
              type="button"
              onClick={() => { void triggerInstall(); }}
              className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              data-testid="install-banner-install"
            >
              설치
            </button>
          )}
          <button
            type="button"
            onClick={dismiss}
            aria-label="설치 안내 닫기"
            data-testid="install-banner-dismiss"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
