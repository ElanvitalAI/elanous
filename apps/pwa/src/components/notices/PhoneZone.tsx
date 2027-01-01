'use client';
// ONE-DOOR-FOR-NOTICES — a page inside the phone app has no bell and gives no beat: the app itself brings its notices. It says one thing,
// the name of the time zone, so that the quiet hours are counted where the phone is, and is told which lines stand here: iOS shows a notice
// for a moment and the app clears them all when it is opened, so an answer that came back stays over the page until the person opens it.
import { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { surfaceForwards } from '@/lib/daemon-config';
import { NOTICE_BEAT_MS, deviceKind, noticeCall, noticeLines, openNotice, type Notice } from '@/lib/notices';
import { useKorean, useWords } from '@/lib/screen-words';

/** Is this the page the notice leads to? */
function isHere(url: string): boolean {
  if (typeof window === 'undefined' || !window.location?.href) return false;
  const here = new URL(window.location.href), there = new URL(url, here), path = (one: URL) => one.pathname.replace(/\/$/, '');
  return path(here) === path(there) && [...there.searchParams].every(([name, value]) => here.searchParams.get(name) === value);
}
const mark = (line: Notice): string => `${line.key} ${line.at}`;

export function PhoneZone() {
  const { config: { baseUrl, token } } = useDaemon(), korean = useKorean(), t = useWords();
  const [lines, setLines] = useState<readonly Notice[]>([]), away = useRef(new Set<string>()), ask = useRef<() => void>(() => undefined);
  useEffect(() => {
    // The right panel of the app on a computer has the same bare page; it is no phone.
    if (!baseUrl || !token || deviceKind(navigator) !== 'phone' || !surfaceForwards('/v1/notices/zone')) return;
    const server = { baseUrl, token }, since = Date.now(); // a page kept behind another one does not know what came later
    let ended = false;
    const show = (told: readonly Notice[]): void => {
      const read = told.filter((one) => one.at < since && isHere(one.url)); // the page was opened for it
      for (const one of read) if (!one.waits) void noticeCall(server, '/open', { key: one.key }).catch(() => undefined);
      setLines(told.filter((one) => !read.includes(one) && !away.current.has(mark(one))));
    };
    const say = (): void => {
      if (document.visibilityState === 'hidden') return;
      void noticeCall(server, '/zone', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })
        .then(async (answer) => { const told = answer.ok ? (await answer.json() as { lines?: Notice[] }).lines : undefined; if (!ended && told) show(told); })
        .catch(() => undefined); // an older Elanous does not know it
    };
    ask.current = say;
    say();
    const timer = setInterval(say, NOTICE_BEAT_MS);
    document.addEventListener('visibilitychange', say);
    return () => { ended = true; clearInterval(timer); document.removeEventListener('visibilitychange', say); };
  }, [baseUrl, token]);
  /** A question that is put away here still waits; an end is over. */
  const putAway = useCallback((gone: readonly Notice[], path: string, body: unknown): void => {
    for (const one of gone) away.current.add(mark(one));
    setLines((now) => now.filter((one) => !gone.includes(one)));
    if (baseUrl && token) void noticeCall({ baseUrl, token }, path, body).then(() => ask.current(), () => undefined);
  }, [baseUrl, token]);

  if (!lines.length || !baseUrl || !token) return null;
  return (
    <section aria-label={t('Notices')} data-el="notices.lines" className="shrink-0 border-b border-border bg-popover py-1 pl-4 text-popover-foreground"
      style={{ paddingRight: 'max(0.5rem, var(--phone-side, 0px), var(--phone-head-room, 0px))' }}>
      <ul role="status">
        {lines.map((line) => {
          const said = noticeLines(line, korean);
          return (
            <li key={line.key} className="flex items-center gap-1" data-el="notices.line">
              <button type="button" className="flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left" onClick={() => openNotice({ baseUrl, token }, line)}>
                <span className="min-w-0 flex-1"><span className="block text-base font-medium">{said.title}</span><span className="block truncate text-sm text-muted-foreground">{said.body}</span></span>
                <span className="shrink-0 px-2 text-base font-medium text-link">{t('View')}</span>
              </button>
              <button type="button" aria-label={`${t('Put away')}: ${said.title}`} className="flex size-11 shrink-0 items-center justify-center text-muted-foreground"
                onClick={() => (line.waits ? putAway([line], '/zone', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone }) : putAway([line], '/open', { key: line.key }))}><X className="size-4" aria-hidden="true" /></button>
            </li>
          );
        })}
      </ul>
      {lines.length > 1 && <button type="button" data-el="notices.lines-away" className="min-h-11 text-sm text-muted-foreground" onClick={() => putAway(lines, '/put-away', {})}>{t('Put all away')}</button>}
    </section>
  );
}
