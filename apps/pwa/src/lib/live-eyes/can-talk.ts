'use client';

// LIVE-EYES-WITHOUT-A-KEY — the ordinary picture-and-sentence card remains the fallback.
import { createElement, useCallback, useEffect, useState } from 'react';
import { LiveTalk as Talk } from '../../components/look/LiveTalk';
import { Button } from '../../components/ui/button';
import { useDaemon } from '../../components/providers/DaemonProvider';
import { useWords } from '../screen-words';
import { forgetStoredFacts, LIVE_PATH, startTalk, type LiveAbout, type TalkView } from './talk';

const dollars = (n: number) => `$${n.toFixed(2)}`;

export function LiveTalkOffer({ start }: { start: () => void }) {
  const t = useWords(), { client } = useDaemon();
  const [about, setAbout] = useState<LiveAbout | null>(null);
  useEffect(() => {
    let alive = true;
    forgetStoredFacts(); // also for a person who does not start a talk again
    const refresh = () => {
      if (!navigator.onLine) { setAbout(null); return; }
      void client.fetchJson<LiveAbout>(LIVE_PATH).then((row) => { if (alive && navigator.onLine && typeof row?.can === 'boolean') setAbout(row); }, () => { if (alive) setAbout(null); });
    };
    refresh();
    window.addEventListener('online', refresh); window.addEventListener('offline', refresh);
    return () => { alive = false; window.removeEventListener('online', refresh); window.removeEventListener('offline', refresh); };
  }, [client]);
  if (!about) return null;
  const price = t('It sees this window and hears you until you end it. About ${price} a minute, at most ${limit} a day.').replace('${price}', dollars(about.perMinute)).replace('${limit}', dollars(about.limit));
  if (!about.can) return createElement('p', { 'data-el': 'live.needs-key', className: 'border-t border-border pt-3 text-xs text-muted-foreground' }, t('Talking live needs your own OpenAI key. Until then, speak and one picture goes along.'), ' ', price);
  const used = about.limit - about.today < about.perMinute;
  return createElement('div', { className: 'flex flex-col gap-2 border-t border-border pt-3' },
    createElement(Button, { type: 'button', size: 'sm', variant: 'outline', ...{ 'data-el': 'live.start' }, disabled: used, onClick: start, className: 'self-start' }, t('Talk live')),
    createElement('p', { className: 'text-xs text-muted-foreground' }, price, ' ', used ? `${t('The limit of today is reached. It opens again tomorrow.')} ` : '', t('Your voice and pictures of this window go to OpenAI. Passwords, codes and card numbers are covered first.')));
}

/** Preserve the person's last words when the connection fails; do not send them automatically. */
export function LiveTalk({ fallback, ...props }: { chat: string | null; onPage: boolean; close: () => void; fallback: (words: string) => void }) {
  const [lost, setLost] = useState<string | null>(null);
  useEffect(() => { if (lost !== null) fallback(lost); }, [lost, fallback]);
  const begin: typeof startTalk = useCallback((on, parts) => startTalk({ ...on, changed(view: TalkView) {
    on.changed(view);
    if (view.phase === 'ended' && ['lost', 'service', 'daemon-stopped', 'page-gone', 'not-watched'].includes(view.why ?? '')) setLost(view.heard);
  } }, parts), []);
  return createElement(Talk, { ...props, begin });
}
