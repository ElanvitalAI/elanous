// Show the relay's monthly state only on its authenticated webchat origin.
'use client';

import { useEffect, useState } from 'react';
import { hqOutsideNow } from '@/lib/hq-outside-rules';
import { startRelayNoticePoll } from '../../../../../src/relay/relay-notice-poll';

type Notice = { state: 'near' | 'slow'; endsAt: string };

export function RelayTrafficNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [korean, setKorean] = useState(false);
  useEffect(() => {
    if (!window.location.pathname.startsWith('/app/chat') || hqOutsideNow()) return;
    setKorean(navigator.language.toLowerCase().startsWith('ko'));
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const response = await fetch('/app/chat/relay-status', { cache: 'no-store', signal: controller.signal });
        // An answer left unread keeps its connection, and a browser has six for one computer.
        if (!response.ok) { await response.body?.cancel(); return; }
        const value: unknown = await response.json();
        if (!value || typeof value !== 'object') return;
        const candidate = value as { state?: unknown; endsAt?: unknown };
        if (candidate.state === 'ok') { setNotice(null); return; }
        if ((candidate.state !== 'near' && candidate.state !== 'slow') || typeof candidate.endsAt !== 'string' ||
            !/^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(candidate.endsAt)) return;
        const key = `relay-notice:${candidate.endsAt}:${candidate.state}`;
        try { if (localStorage.getItem(key) === 'dismissed') { setNotice(null); return; } }
        catch { /* A notice is still useful when local storage is unavailable. */ }
        setNotice({ state: candidate.state, endsAt: candidate.endsAt });
      } catch { /* A direct connection or an older relay has no status endpoint. */ }
    };
    void refresh();
    // Each question itself goes over the relay: ask rarely, and never from a page nobody looks at.
    const stopPolling = startRelayNoticePoll(() => { void refresh(); }, 600_000);
    return () => { controller.abort(); stopPolling(); };
  }, []);
  if (!notice) return null;
  const message = notice.state === 'near'
    ? (korean ? '이번 달에 쓸 수 있는 빠른 원격 연결을 거의 다 썼어요. 다 쓰면 느려지지만 끊기지는 않아요.' : "You have used most of this month's fast remote connection. After that it gets slower, but it does not stop.")
    : (korean ? '이번 달에 쓸 수 있는 빠른 원격 연결을 다 썼어요. 짧은 글은 계속 주고받을 수 있고, 다음 달 1일에 다시 빨라져요.' : "You have used this month's fast remote connection. Short messages keep working, and it is fast again on the 1st of next month.");
  return <aside role="status" className="p-3 text-sm">
    <p>{message}</p>
    <p>{korean ? '같은 집이나 사무실에서 바로 연결하면 이 양이 줄지 않아요.' : 'Connecting directly at the same home or office does not use this amount.'}</p>
    <button type="button" onClick={() => {
      try { localStorage.setItem(`relay-notice:${notice.endsAt}:${notice.state}`, 'dismissed'); } catch { /* Storage may be unavailable. */ }
      setNotice(null);
    }}>{korean ? '닫기' : 'Dismiss'}</button>
  </aside>;
}
