'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useKorean, useWords } from '@/lib/screen-words';
import { withPartScreen } from '@/lib/work-part-screen';
import type { Entry, EntryState } from '../../../../../../src/works/inbox';
import type { BookingPart, Part, SendAnswer } from '../../../../../../src/works/parts';
import { ChatPageCard } from './ChatPageCard';

type WorkView = {
  id: string;
  title: string;
  closed?: boolean;
  parts: readonly Part[];
  newEntries?: number;
};

type PartMsg = {
  type: 'elanous-part';
  n: number;
  call: 'send' | 'taken';
  part: string;
  id?: string;
  content?: unknown;
  slots?: readonly string[];
};

/** Is this the page of this card, in the card, beside the chat or over the window? Two cards may bear one name: the number tells them apart. */
function isCardFrame(card: HTMLElement | null, source: MessageEventSource | null): source is Window {
  if (!card || !source) return false;
  const frames: HTMLIFrameElement[] = Array.from(card.querySelectorAll('iframe'));
  const page = card.querySelector('[data-elanous-chat-page-id]')?.getAttribute('data-elanous-chat-page-id');
  if (page) {
    for (const place of document.querySelectorAll('[data-elanous-chat-page-id]')) {
      if (place.getAttribute('data-elanous-chat-page-id') === page) frames.push(...place.querySelectorAll('iframe'));
    }
  }
  return frames.some((f) => f.contentWindow === source);
}

function slotWhen(entry: Entry, locale: string): string {
  const first = entry.slots[0];
  if (!first) return entry.receivedAt.slice(0, 16).replace('T', ' ');
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(first);
  return m ? `${new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'long', day: 'numeric', weekday: 'short' }).format(new Date(`${m[1]}T00:00:00Z`))} ${m[2]}` : first;
}

export function WorkPageCard({ id }: { id: string }) {
  const t = useWords();
  const locale = useKorean() ? 'ko-KR' : 'en-US';
  const { client } = useDaemon();
  const cardRef = useRef<HTMLDivElement>(null);
  const [work, setWork] = useState<WorkView | null>(null);
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  const [rev, setRev] = useState(0);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState('');

  const pageName = work ? `${work.title || 'page'}.html` : `${id}.html`;

  const loadEntries = useCallback(async () => {
    try {
      const res = await client.fetchJson<{ entries?: Entry[] }>(`/v1/works/${encodeURIComponent(id)}/entries`);
      setEntries(res.entries ?? []);
    } catch { /* ignore transient refresh errors */ }
  }, [client, id]);

  const loadWork = useCallback(async () => {
    try {
      const data = await client.fetchJson<WorkView>(`/v1/works/${encodeURIComponent(id)}`);
      setWork(data);
      setFailed(false);
      await loadEntries();
    } catch {
      setFailed(true);
    }
  }, [client, id, loadEntries]);

  useEffect(() => {
    void loadWork();
  }, [loadWork]);

  const workRef = useRef<WorkView | null>(null);
  workRef.current = work;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as Partial<PartMsg> | null;
      if (!data || typeof data !== 'object' || data.type !== 'elanous-part') return;
      const current = workRef.current;
      if (!current || typeof data.part !== 'string' || !current.parts.some((p) => p.id === data.part)) return;
      if (!isCardFrame(cardRef.current, event.source)) return;
      const target = event.source;
      const reply = (answer: unknown): void => {
        target.postMessage({ type: 'elanous-part-answer', n: data.n, answer }, '*');
      };
      if (data.call === 'taken') {
        void client.fetchJson<{ slots?: string[] }>(`/v1/works/${encodeURIComponent(id)}/parts/${encodeURIComponent(data.part)}/taken`)
          .then((res) => reply(res.slots ?? []), () => reply([]));
        return;
      }
      if (data.call === 'send') {
        void client.fetchJson<{ answer?: SendAnswer }>(`/v1/works/${encodeURIComponent(id)}/parts/${encodeURIComponent(data.part)}/send`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: data.id, content: data.content, slots: data.slots ?? [] }),
        }).then((res) => {
          reply(res.answer ?? 'later');
          void loadEntries();
        }, () => reply('later'));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [client, id, loadEntries]);

  const loadPage = useCallback(async (): Promise<Response> => {
    const res = await client.fetchResponse(`/v1/works/${encodeURIComponent(id)}/page`);
    if (!res.ok) return res;
    const html = await res.text();
    const parts = workRef.current?.parts ?? [];
    return new Response(withPartScreen(html, parts, { standIn: true, closed: Boolean(workRef.current?.closed) }), {
      status: res.status,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }, [client, id]);

  const updateState = async (entryId: string, state: EntryState): Promise<void> => {
    setNotice('');
    try {
      const res = await client.fetchResponse(`/v1/works/${encodeURIComponent(id)}/entries/${encodeURIComponent(entryId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ state }),
      });
      if (res.status === 409) {
        setNotice(t('That time is already taken.'));
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      await loadEntries();
    } catch {
      setNotice(t('That did not work. Please try again.'));
    }
  };

  const handleBack = async (): Promise<void> => {
    setNotice('');
    try {
      const res = await client.fetchResponse(`/v1/works/${encodeURIComponent(id)}/back`, { method: 'POST' });
      if (res.status === 409) {
        setNotice(t('Nothing to step back.'));
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      setWork(await res.json() as WorkView);
      setRev((r) => r + 1);
      await loadEntries();
    } catch {
      setNotice(t('That did not work. Please try again.'));
    }
  };

  const handleToggleClosed = async (close: boolean): Promise<void> => {
    setNotice('');
    try {
      const res = await client.fetchResponse(`/v1/works/${encodeURIComponent(id)}/${close ? 'close' : 'open'}`, { method: 'POST' });
      if (!res.ok) throw new Error(String(res.status));
      setWork(await res.json() as WorkView);
      setRev((r) => r + 1);
      await loadEntries();
    } catch {
      setNotice(t('That did not work. Please try again.'));
    }
  };

  if (failed) return <p role="alert" className="my-2 text-xs text-destructive">{t('Could not load this page.')}</p>;
  if (!work) return <p role="status" className="my-2 text-xs text-muted-foreground">{t('Waking up…')}</p>;

  const partMap = new Map(work.parts.map((p) => [p.id, p]));
  const takesBookings = work.parts.some((p) => p.kind === 'booking');
  const activeCount = entries.filter((e) => e.state !== 'cancelled').length;

  return (
    <div ref={cardRef} data-elanous-work-card={id}>
      <ChatPageCard key={`${id}-${rev}`} name={pageName} load={loadPage}>
        <section data-elanous-work-entries className="border-t border-border px-3 py-2 text-xs">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <strong className="text-[13px]">{t(takesBookings ? 'Incoming bookings {count}' : 'Incoming messages {count}', { count: activeCount })}</strong>
            <div className="flex items-center gap-2">
              {work.closed && (
                <span data-elanous-work-closed-badge className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                  {t('Page is down')}
                </span>
              )}
              <button
                type="button"
                data-elanous-work-close={!work.closed ? '' : undefined}
                data-elanous-work-open={work.closed ? '' : undefined}
                onClick={() => void handleToggleClosed(!work.closed)}
                className="rounded border border-border px-2 py-0.5 font-medium hover:bg-muted"
              >
                {t(work.closed ? 'Open page again' : 'Take page down')}
              </button>
              <button type="button" data-elanous-work-back onClick={() => void handleBack()} className="rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">
                {t('Step back')}
              </button>
              <span className="text-muted-foreground">{t(takesBookings ? 'Bookings are kept.' : 'What people sent is kept.')}</span>
            </div>
          </div>
          {notice && <p role="status" className="mb-2 text-amber-600 dark:text-amber-400">{notice}</p>}
          {entries.length === 0 ? (
            <p className="text-muted-foreground">{t(takesBookings ? 'No bookings yet.' : 'Nothing has come in yet.')}</p>
          ) : (
            <ul className="space-y-2">
              {entries.map((entry) => {
                const part = partMap.get(entry.part);
                const svc = part?.kind === 'booking' ? (part as BookingPart).services.find((s: BookingPart['services'][number]) => s.id === entry.content.service) : undefined;
                const svcName = entry.content.serviceName ?? svc?.name;
                return (
                  <li key={entry.id} data-elanous-work-entry={entry.id} className="flex flex-wrap items-start justify-between gap-2 rounded border border-border p-2">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-medium">
                        <span>{slotWhen(entry, locale)}</span>
                        {svcName && <span>· {svcName}</span>}
                        {entry.state === 'confirmed' && <span className="rounded border border-border px-1.5 py-0.5 text-[11px]">{t('Confirmed')}</span>}
                        {entry.state === 'cancelled' && <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">{t('Cancelled')}</span>}
                        {entry.from === 'try' && <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">{t('Entered in the app')}</span>}
                        {entry.clash && <span className="rounded border border-amber-500/50 px-1.5 py-0.5 text-[11px] text-amber-600 dark:text-amber-400">{t('Two bookings at the same time')}</span>}
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-muted-foreground">
                        {Object.entries(entry.content.fields).map(([fid, val]) => {
                          const field = part?.fields.find((f) => f.id === fid);
                          const label = field?.label ?? fid;
                          const isPhone = field?.type === 'phone';
                          return (
                            <span key={fid}>
                              {label}:{' '}
                              {isPhone
                                ? <a href={`tel:${val.replace(/[^+\d]/g, '')}`} className="underline">{val}</a>
                                : val}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {entry.state !== 'cancelled' ? (
                        <>
                          {entry.state !== 'confirmed' && (
                            <button type="button" data-elanous-entry-confirm={entry.id} onClick={() => void updateState(entry.id, 'confirmed')} className="rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">
                              {t('Confirm')}
                            </button>
                          )}
                          <button type="button" data-elanous-entry-cancel={entry.id} onClick={() => void updateState(entry.id, 'cancelled')} className="rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">
                            {t('Cancel')}
                          </button>
                        </>
                      ) : (
                        <button type="button" data-elanous-entry-restore={entry.id} onClick={() => void updateState(entry.id, 'confirmed')} className="rounded border border-border px-2 py-0.5 font-medium hover:bg-muted">
                          {t('Restore')}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </ChatPageCard>
    </div>
  );
}
