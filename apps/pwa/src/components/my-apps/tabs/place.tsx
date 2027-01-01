'use client';

import { useState } from 'react';
import { useWords } from '@/lib/screen-words';
import { MY_APPS_PLACE } from '@/lib/words/my-apps-place';

export type PlaceStatus = {
  location: string;
  capabilities: Record<string, { ok: boolean; reason?: string }>;
};
type Words = typeof MY_APPS_PLACE.en | typeof MY_APPS_PLACE.ko;
const actions = ['preview', 'publish', 'rollback', 'stop', 'start', 'logs', 'values', 'numbers', 'address', 'cost'] as const;
const hereReason = 'This computer cannot perform this action for this kind of app yet.';

export function PlaceCapabilities({ place, words }: { place: PlaceStatus; words: Words }) {
  return <div className="space-y-2">
    <p>{place.location === 'this computer' ? words.here : place.location}</p>
    {actions.map(action => {
      const capability = place.capabilities[action];
      if (!capability || capability.ok) return null;
      const reason = capability.reason === hereReason ? words.unavailable : capability.reason;
      return <div key={action} className="space-y-1">
        <button type="button" disabled className="min-h-11 opacity-50">{words[action]}</button>
        {reason && <p className="text-xs text-ink-muted">{reason}</p>}
      </div>;
    })}
  </div>;
}

export function PlaceTab({ load, korean }: { load: () => Promise<PlaceStatus>; korean: boolean }) {
  const words = MY_APPS_PLACE[korean ? 'ko' : 'en'];
  const [place, setPlace] = useState<PlaceStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const open = () => {
    if (place || loading) return;
    setLoading(true); setFailed(false);
    void load().then(setPlace).catch(() => setFailed(true)).finally(() => setLoading(false));
  };
  return <details onToggle={event => { if (event.currentTarget.open) open(); }}>
    <summary className="cursor-pointer text-sm">{words.place}</summary>
    {loading && <p role="status">{words.loading}</p>}
    {failed && <p role="alert">{words.failed}</p>}
    {place && <PlaceCapabilities place={place} words={words} />}
  </details>;
}

export function Place() {
  const t = useWords();
  return <p>{t('Coming soon')}</p>;
}
