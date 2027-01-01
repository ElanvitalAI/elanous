'use client';
// ONE-DOOR-FOR-NOTICES — the list behind the bell: what waits for the person first, then what ended. One press answers what can be taken
// back; everything else opens where it is decided. On a phone it is the whole screen.
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { noticeLines, noticeList, openNotice, setNotices, useLookingAt, useNotices, type Notice, type NoticeServer } from '@/lib/notices';
import { useKorean, useWords } from '@/lib/screen-words';
import { cn } from '@/lib/utils';
import { useNoticesHere } from './use-notices-here';
import { laterChoices } from '@/lib/notice-later';

const MINUTE = 60_000;
export function whenSaid(at: number, now: number, korean: boolean): string {
  const minutes = Math.max(0, Math.floor((now - at) / MINUTE));
  if (minutes < 1) return korean ? '방금' : 'just now';
  if (minutes < 60) return korean ? `${minutes}분 전` : `${minutes} min ago`;
  const day = new Date(at), clock = new Intl.DateTimeFormat(korean ? 'ko-KR' : 'en-US', { hour: 'numeric', minute: '2-digit' }).format(day);
  if (day.toDateString() === new Date(now).toDateString()) return clock;
  return `${new Intl.DateTimeFormat(korean ? 'ko-KR' : 'en-US', { month: 'long', day: 'numeric' }).format(day)} ${clock}`;
}

export function NoticePanel({ server }: { server: NoticeServer }) {
  const { items, waiting } = useNotices(), korean = useKorean(), t = useWords(), here = useNoticesHere(server);
  const [busy, setBusy] = useState(''), [late, setLate] = useState(''), [choosing, setChoosing] = useState(''), box = useRef<HTMLElement>(null);
  // It opens beside the bell that was pressed: at the foot of the desktop's rail, else under the bar at the top.
  const [byRail] = useState(() => { const at = [...document.querySelectorAll('[data-el="notices.bell"]')].map((bell) => bell.getBoundingClientRect()).find((bell) => bell.width > 0); return !!at && at.left < window.innerWidth / 2; });
  useLookingAt('notices');
  const close = (): void => setNotices({ open: false });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const key = (event: KeyboardEvent): void => { if (event.key === 'Escape') close(); };
    const press = (event: PointerEvent): void => { const at = event.target as Element; if (!box.current?.contains(at) && !at.closest?.('[data-el="notices.bell"]')) close(); };
    document.addEventListener('keydown', key); document.addEventListener('pointerdown', press);
    return () => { document.removeEventListener('keydown', key); document.removeEventListener('pointerdown', press); before?.focus?.(); };
  }, []);
  const answer = async (notice: Notice, yes: boolean): Promise<void> => {
    setBusy(notice.key); setLate('');
    if (!await noticeList(server, '/answer', { key: notice.key, yes })) { setLate(t('It was already answered.')); await noticeList(server); }
    setBusy('');
  };
  const snooze = async (notice: Notice, until: number): Promise<void> => {
    setBusy(notice.key); setLate('');
    if (!await noticeList(server, '/later', { key: notice.key, until })) { setLate(t('Could not put this off. Try again.')); await noticeList(server); }
    setChoosing(''); setBusy('');
  };
  const waits = items.filter((notice) => notice.waits && !notice.over), ended = items.filter((notice) => !notice.waits);
  const heading = 'px-4 pb-1 pt-3 text-xs font-medium text-muted-foreground';
  const words = (notice: Notice) => {
    const lines = noticeLines(notice, korean);
    return (
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium max-md:text-base">{notice.name ? lines.body : lines.title}</span>
        <span className="block truncate text-xs text-muted-foreground max-md:text-[13px]">{notice.name ? `${lines.title} · ` : ''}{whenSaid(notice.at, Date.now(), korean)}</span>
      </span>
    );
  };
  return (
    <section ref={box} role="dialog" aria-label={t('Notices')} tabIndex={-1} data-el="notices.panel"
      className={cn('fixed inset-0 z-50 flex flex-col bg-card text-card-foreground outline-none md:inset-auto', byRail ? 'md:bottom-3 md:left-12' : 'md:right-3 md:top-12', 'md:max-h-[min(36rem,calc(100dvh-4rem))] md:w-96 md:rounded-lg md:border md:border-border md:shadow-lg')}>
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <h2 className="flex-1 text-sm font-semibold max-md:text-lg">{t('Notices')}</h2>
        {ended.length > 0 && <Button variant="ghost" size="sm" onClick={() => { void noticeList(server, '/clear', {}); }}>{t('Clear what ended')}</Button>}
        <Button variant="ghost" size="icon" aria-label={t('Close')} onClick={close}><X strokeWidth={1.75} /></Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">
        {late && <p role="status" className="px-4 pt-3 text-xs text-muted-foreground">{late}</p>}
        {waits.length > 0 && <>
          <h3 className={heading}>{t('Waiting for me')} {waiting}</h3>
          <ul>{waits.map((notice) => (
            <li key={notice.key} className="flex min-h-14 flex-wrap items-center gap-2 px-4 py-2">
              <span className="h-2 w-2 shrink-0 rounded-full bg-[#E95047]" aria-hidden="true" />
              {words(notice)}
              {!notice.laterUntil && (notice.laterCount ?? 0) < 3 && <Button variant="ghost" size="sm" disabled={busy === notice.key} onClick={() => setChoosing(choosing === notice.key ? '' : notice.key)}>{t('Later')}</Button>}
              {notice.laterUntil && <span className="w-full text-xs text-muted-foreground">{t('Returns at {when}', { when: new Intl.DateTimeFormat(korean ? 'ko-KR' : 'en-US', { dateStyle: 'short', timeStyle: 'short' }).format(notice.laterUntil) })}</span>}
              {choosing === notice.key && <div className="flex w-full flex-wrap gap-2">
                {notice.deadline != null && <p className="w-full text-xs text-muted-foreground">{t('Ends at {when}', { when: new Intl.DateTimeFormat(korean ? 'ko-KR' : 'en-US', { dateStyle: 'short', timeStyle: 'short' }).format(notice.deadline) })}</p>}
                {laterChoices(Date.now(), notice.deadline).map(choice => <Button key={choice.label} variant="outline" size="sm" disabled={busy === notice.key} onClick={() => void snooze(notice, choice.until)}>{t(choice.label)}</Button>)}
              </div>}
              {notice.answers && <>
                <Button variant="ghost" size="sm" disabled={busy === notice.key} onClick={() => { void answer(notice, false); }}>{t('Deny')}</Button>
                <Button variant="outline" size="sm" disabled={busy === notice.key} onClick={() => { void answer(notice, true); }}>{t('Allow')}</Button>
              </>}
              {!notice.answers && <Button variant="outline" size="sm" onClick={() => openNotice(server, notice)}>{t('View')}</Button>}
            </li>
          ))}</ul>
        </>}
        {ended.length > 0 && <>
          <h3 className={heading}>{t('Ended lately')}</h3>
          <ul>{ended.map((notice) => (
            <li key={notice.key}>
              <button type="button" onClick={() => openNotice(server, notice)} className={cn('flex min-h-12 w-full items-center gap-2 px-4 py-2 text-left hover:bg-muted', notice.over && 'text-muted-foreground')}>{words(notice)}</button>
            </li>
          ))}</ul>
        </>}
        {!waits.length && !ended.length && <div className="px-4 py-10 text-center">
          <p className="text-sm font-medium max-md:text-base">{t('Nothing for you right now')}</p>
          <p className="mt-1 text-xs text-muted-foreground max-md:text-[13px]">{t('When an answer is ready or something waits for you, it shows here.')}</p>
        </div>}
      </div>
      {here.asks && <footer className="flex shrink-0 items-center gap-3 border-t border-border px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground max-md:text-[13px]">{here.trouble ?? t('Be told on this device too, when you are elsewhere.')}</p>
        {here.here === 'refused' ? <Button size="sm" onClick={here.settings}>{t('Open settings')}</Button>
          : <Button size="sm" disabled={here.busy} onClick={() => { void here.turnOn(); }}>{t('Turn on')}</Button>}
      </footer>}
    </section>
  );
}
