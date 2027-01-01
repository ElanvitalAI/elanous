'use client';

import { useEffect, useState } from 'react';
import { LIVE_PICTURES_PATH, type LiveComputerView, type LivePicturesView } from '../../../../../src/rtcu/multi-os/live-pictures';

export type TwoComputersProps = {
  readonly runId: string;
  readonly onStop?: () => void;
  readonly endpoint?: string;
};

const labels = { windows: 'Windows PC', mac: 'Mac window' } as const;
const empty: LivePicturesView = { runId: '', stopped: false, computers: { windows: null, mac: null } };

function Computer({ computer, view }: { computer: keyof typeof labels; view: LiveComputerView | null }) {
  return <article className="min-w-0 rounded-xl border border-border bg-card p-3" data-live-computer={computer}>
    <h2 className="font-semibold text-card-foreground">{labels[computer]}</h2>
    <div className="mt-2 flex aspect-video items-center justify-center overflow-hidden rounded-lg bg-muted text-xs text-muted-foreground">
      {view && !view.old ? <img src={`data:image/png;base64,${view.picture}`} alt={`${labels[computer]} current picture`} className="h-full w-full object-contain" />
        : <span>{view?.old ? 'Picture is old — waiting for a new one.' : 'No picture yet.'}</span>}
    </div>
    <div className="mt-2 text-sm text-card-foreground">{view?.step ?? 'Waiting for the first picture…'}</div>
    <div className="mt-1 text-xs text-muted-foreground" data-live-age>{view ? `${Math.floor(view.ageMs / 1000)}s since last picture${view.old ? ' · old' : ''}` : 'No picture has been looked at yet.'}</div>
  </article>;
}

export function TwoComputers({ runId, onStop, endpoint = LIVE_PICTURES_PATH }: TwoComputersProps) {
  const [view, setView] = useState<LivePicturesView>(empty);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch(`${endpoint}?runId=${encodeURIComponent(runId)}`, { credentials: 'same-origin', cache: 'no-store' });
        if (!response.ok) throw new Error(`Live pictures unavailable (${response.status}).`);
        const next = await response.json() as LivePicturesView;
        if (active) { setView(next); setError(null); }
      } catch (cause) { if (active) setError(cause instanceof Error ? cause.message : 'Live pictures unavailable.'); }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [endpoint, runId]);
  const stop = async () => {
    try {
      const response = await fetch(endpoint, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'stop', runId }) });
      if (!response.ok) throw new Error(`Stop was not confirmed (${response.status}).`);
      setView(previous => ({ ...previous, stopped: true }));
      onStop?.();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Stop was not confirmed.'); }
  };
  return <section className="mx-auto w-full max-w-5xl space-y-3 p-3" data-two-computers>
    <div className="flex items-center justify-between gap-3"><h1 className="text-lg font-semibold">Two computers at work</h1><button type="button" onClick={() => void stop()} disabled={view.stopped} className="rounded-md bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground disabled:opacity-50">{view.stopped ? 'Stopped' : 'Stop both'}</button></div>
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    <div className="grid gap-3 md:grid-cols-2"><Computer computer="windows" view={view.computers.windows} /><Computer computer="mac" view={view.computers.mac} /></div>
  </section>;
}
