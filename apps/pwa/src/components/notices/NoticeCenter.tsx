'use client';
// ONE-DOOR-FOR-NOTICES — one per page: says where the person is, shows what the door gives this device (a line in the app when it is in
// front, else the notice of the system), takes back what is over, and holds the list of the bell.
import { useEffect } from 'react';
import { toast } from 'sonner';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { surfaceForwards } from '@/lib/daemon-config';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { NOTICE_BAR_MS, NOTICE_BEAT_MS, askSystem, desktopHands, deviceId, deviceKind, mayNotify, noticeCall, noticeLines, noticeList, onPlaceChange, openNotice, openPlaces, pressedHere, setNotices, systemSaid, useNotices, type Notice } from '@/lib/notices';
import { useKorean, useWords } from '@/lib/screen-words';
import { NoticePanel } from './NoticePanel';
import { noticeSpoken, quietNow } from '@/voice/spoken-answers';

type Badge = Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

export function NoticeCenter() {
  const { config } = useDaemon(), korean = useKorean(), t = useWords(), { waiting } = useNotices();
  const { baseUrl, token } = config;

  useEffect(() => {
    if (!baseUrl || !token || !surfaceForwards('/v1/notices/here')) return;
    const server = { baseUrl, token }, page = `page-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const app = isDesktopUserAgent(navigator.userAgent), kind = deviceKind(navigator);
    const shown = new Map<string, Notification>();
    let touched = Date.now(), stopped = false, away = false;

    const show = (notice: Notice, front: boolean): void => {
      const lines = noticeLines(notice, korean);
      void noticeSpoken(notice, lines);
      if (front) {
        toast(lines.title, { id: notice.key, description: lines.body, duration: NOTICE_BAR_MS, action: { label: t('View'), onClick: () => openNotice(server, notice) } });
        return;
      }
      try {
        const n = new Notification(lines.title, { body: lines.body, tag: notice.key, icon: '/app/icons/elanous-192.png', silent: !notice.waits, requireInteraction: notice.waits });
        n.onclick = () => { void desktopHands().bring?.().catch(() => undefined); window.focus(); n.close(); openNotice(server, notice); };
        shown.set(notice.key, n);
      } catch { /* a system without notices: it is in the list */ }
    };
    const takeBack = (keys: readonly string[]): void => {
      for (const key of keys) { shown.get(key)?.close(); shown.delete(key); toast.dismiss(key); }
      if (!keys.length || !('serviceWorker' in navigator)) return;
      void navigator.serviceWorker.getRegistration().then(async (worker) => { for (const n of await worker?.getNotifications() ?? []) if (keys.includes(n.tag)) n.close(); }).catch(() => undefined);
    };
    let last = '';
    const say = async (leaving = false): Promise<void> => {
      if (stopped || (leaving && away)) return;
      away = leaving;
      const mine = Date.now() - touched;
      // Leaving is said at once: a page that goes away has no time to ask.
      const idle = leaving ? mine : await desktopHands().idle?.().catch(() => null) ?? mine;
      if (stopped || (away && !leaving)) return;
      const front = !leaving && document.visibilityState === 'visible' && document.hasFocus();
      void noticeCall(server, '/here', { page, device: deviceId(), kind, front, places: front ? openPlaces() : [], idleMs: Math.max(0, idle),
        can: mayNotify({ permission: typeof Notification === 'undefined' ? undefined : Notification.permission, pressed: pressedHere(), app, system: systemSaid() }), zone: Intl.DateTimeFormat().resolvedOptions().timeZone })
        .then(async (answer) => {
          if (answer.status >= 400 && answer.status < 500) { stopped = true; return; } // an older Elanous, or not mine
          if (!answer.ok) return;
          const told = await answer.json() as { waiting: number; show: Notice[]; over: string[]; quiet?: boolean };
          quietNow(told.quiet);
          setNotices({ known: true, waiting: told.waiting });
          for (const notice of told.show) show(notice, front);
          const now = told.over.join();
          if (now !== last) { last = now; takeBack(told.over); }
        }, () => undefined);
    };
    const touch = (): void => { touched = Date.now(); if (away) void say(); };
    const look = (): void => { void say(); };
    const gone = (): void => { void say(true); };
    const timer = setInterval(look, NOTICE_BEAT_MS);
    onPlaceChange(look);
    // Asked first, so that a notice is not given to a computer that holds it back; and again when the person comes back from its settings.
    const back = (): void => { void askSystem(); };
    void askSystem().then(look);
    if (new URLSearchParams(window.location.search).get('notices') === 'open') setNotices({ open: true });
    const touches = ['pointerdown', 'keydown', 'wheel'] as const;
    for (const name of touches) window.addEventListener(name, touch, { passive: true, capture: true });
    window.addEventListener('focus', touch); window.addEventListener('focus', back); window.addEventListener('blur', gone); window.addEventListener('pagehide', gone);
    document.addEventListener('visibilitychange', look);
    return () => {
      gone(); stopped = true; clearInterval(timer); onPlaceChange(null);
      for (const name of touches) window.removeEventListener(name, touch, { capture: true });
      window.removeEventListener('focus', touch); window.removeEventListener('focus', back); window.removeEventListener('blur', gone); window.removeEventListener('pagehide', gone);
      document.removeEventListener('visibilitychange', look);
    };
  }, [baseUrl, token, korean, t]);

  useEffect(() => {
    const badge = navigator as Badge;
    void (waiting ? badge.setAppBadge?.(waiting) : badge.clearAppBadge?.())?.catch(() => undefined);
  }, [waiting]);
  return <OpenList />;
}

/** The list follows what happens while it is open. */
function OpenList() {
  const { config: { baseUrl, token } } = useDaemon(), { open, waiting } = useNotices();
  useEffect(() => {
    if (!open || !baseUrl || !token) return;
    const load = (): void => { void noticeList({ baseUrl, token }); };
    load();
    const timer = setInterval(load, NOTICE_BEAT_MS);
    return () => clearInterval(timer);
  }, [open, waiting, baseUrl, token]);
  return open && token ? <NoticePanel server={{ baseUrl, token }} /> : null;
}

/** In the phone app: the list alone, when a notice that was pressed there leads to it. The app itself shows the notices and says where the
 *  person is; a page that did it too would keep them from the phone. */
export function NoticeListHere() {
  useEffect(() => { if (new URLSearchParams(window.location.search).get('notices') === 'open') setNotices({ open: true }); }, []);
  return <OpenList />;
}
