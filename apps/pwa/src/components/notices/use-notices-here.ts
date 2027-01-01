'use client';
// ONE-DOOR-FOR-NOTICES — «get notices on this device»: the one place where the system's question for permission is asked, after a press.
import { useCallback, useEffect, useState } from 'react';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { askSystem, desktopHands, deviceKind, mayNotify, noticeLines, pressHere, pressedHere, systemSaid, type NoticeServer } from '@/lib/notices';
import { useKorean, useWords } from '@/lib/screen-words';
import { disableNotifications, enableNotifications } from '@/lib/web-push';

/** refused = switched on here, but the settings of the computer hold every notice back. */
type Here = 'on' | 'off' | 'blocked' | 'refused' | 'none';
const LOOK_AGAIN_MS = 3_000; // not-policy: how soon the answer to the system's own question shows here

function readHere(): Here {
  const kind = deviceKind(navigator);
  // An iPhone has notices only once Elanous is on its home screen.
  if (typeof Notification === 'undefined' || (kind === 'phone' && !('PushManager' in window))) return 'none';
  if (Notification.permission === 'denied') return 'blocked';
  const at = { permission: Notification.permission, pressed: pressedHere(), app: isDesktopUserAgent(navigator.userAgent) };
  if (!mayNotify(at)) return 'off';
  return mayNotify({ ...at, system: systemSaid() }) ? 'on' : 'refused';
}

export function useNoticesHere(server: NoticeServer) {
  const t = useWords(), korean = useKorean();
  const [here, setHere] = useState<Here>('none'), [busy, setBusy] = useState(false), [failed, setFailed] = useState('');
  const [system, setSystem] = useState(systemSaid);
  const look = useCallback(async (): Promise<void> => { setSystem(await askSystem()); setHere(readHere()); }, []);
  useEffect(() => {
    setHere(readHere()); void look();
    const back = (): void => { void look(); };
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [look]);
  const waits = here === 'on' && system === 'unasked';
  useEffect(() => {
    if (!waits) return;
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void look(); }, LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [waits, look]);
  const turnOn = useCallback(async (): Promise<void> => {
    setBusy(true); setFailed('');
    try {
      const kind = deviceKind(navigator);
      const made = isDesktopUserAgent(navigator.userAgent)
        ? await Notification.requestPermission() === 'granted' // the app has no push service; its own notices are enough
        : await enableNotifications({ ...server, kind }).then((result) => {
          if (result.status === 'error' || result.status === 'unsupported') { if (kind === 'phone') setFailed(result.reason); return kind === 'computer'; }
          return result.status === 'enabled';
        });
      if (made) pressHere(true);
      // A Mac asks at the first notice. That is now, after the press, and not hours later in the middle of something else.
      if (made && await askSystem() === 'unasked') { const lines = noticeLines({ kind: 'test', name: '', n: 1 }, korean); new Notification(lines.title, { body: lines.body, tag: 'test' }); }
    } catch (error) { setFailed(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); await look(); }
  }, [server, korean, look]);
  const turnOff = useCallback(async (): Promise<void> => {
    setBusy(true);
    try { await disableNotifications(server); } finally { pressHere(false); setBusy(false); setHere(readHere()); }
  }, [server]);
  const settings = useCallback((): void => { void desktopHands().settings?.().catch(() => undefined); }, []);
  const trouble = here === 'refused' ? t('This computer is blocking notices. Allow Elanous in its settings.') : failed ? t('Notifications could not be switched on.') : here === 'blocked' ? t('Notifications are blocked. Allow them in the settings of the browser or the phone.') : null;
  return { here, system, settings, asks: here === 'off' || here === 'refused' || !!failed, busy, failed, trouble, turnOn, turnOff };
}
