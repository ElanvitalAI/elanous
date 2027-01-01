'use client';

import { useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';

type Build = { version: string; runId: string; outcome: string; failureLine: string | null; steps: { name: string; startedAt: string | null; endedAt: string | null; outcome: string }[] };

export function BuildHistory({ id }: { id: string }) {
  const daemon = useOptionalDaemon();
  const [builds, setBuilds] = useState<Build[] | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  async function load() {
    if (busy) return;
    setBusy(true); setError(false);
    try {
      if (!daemon) throw new Error('Daemon unavailable');
      setBuilds((await daemon.client.fetchJson<{ builds: Build[] }>(`/v1/my-apps/${encodeURIComponent(id)}/build-history`)).builds);
    }
    catch { setError(true); } finally { setBusy(false); }
  }
  return <section aria-label="Build history" className="text-sm">
    <button type="button" className="min-h-11 underline" disabled={busy} onClick={() => void load()}>Build history</button>
    {busy && <p role="status">Loading build history…</p>}
    {error && <p role="alert">Could not load build history.</p>}
    {builds?.length === 0 && <p>No build history is available.</p>}
    {builds?.map(build => <div key={`${build.version}:${build.runId}`} className="break-words">
      <p>Version {build.version} · {build.outcome}</p>
      <ul>{build.steps.map((step, index) => <li key={`${index}:${step.name}`}>{step.name} · {step.outcome} · {step.startedAt ?? 'start time unknown'} – {step.endedAt ?? 'end time unknown'}</li>)}</ul>
      {build.failureLine && <pre className="whitespace-pre-wrap">{build.failureLine}</pre>}
      {(build.outcome === 'failed' || build.outcome === 'budget-exceeded') && !build.failureLine && <p>Failing line unavailable.</p>}
    </div>)}
  </section>;
}
