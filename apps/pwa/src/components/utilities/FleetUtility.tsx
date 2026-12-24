'use client';
import { useEffect, useState } from 'react';
import { messagesEn as text } from '../../../../../src/expression/i18n/messages.en';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { chatCardLabel } from '../../../../../src/domains/chat-card';
import type { FleetViewModel } from '../../../../../src/domains/fleet-view';
import { GraphRunTabPanel } from '../views/GraphRunView';

export function FleetUtility() {
  const { client } = useDaemon();
  const [model, setModel] = useState<FleetViewModel | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [stopped, setStopped] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const next = await client.fetchJson<FleetViewModel>('/v1/fleet/view');
        if (!active) return;
        setModel(next); setError(false);
        // Refresh at the registry's existing freshness boundary, not a second polling policy.
        if (Number.isFinite(next.maxFreshnessMs) && next.maxFreshnessMs > 0) timer = setTimeout(load, next.maxFreshnessMs);
      } catch { if (active) { setModel(null); setError(true); } }
    };
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [client, retry]);
  return <div>
    <button type="button" onClick={() => setRetry(n => n + 1)}>{chatCardLabel('view.fleet.refresh')}</button>
    {error ? <p role="alert">{chatCardLabel('view.fleet.unavailable')}</p> : model ?
      <GraphRunTabPanel
        requests={[{ view: 'fleet', params: {} }]}
        resolveRun={() => null}
        resolveFleet={() => model}
        fleetClient={client}
        onFleetCapsuleStopped={id => { setStopped(rows => rows.includes(id) ? rows : [...rows, id]); setRetry(n => n + 1); }}
      /> :
      <p role="status">{chatCardLabel('view.fleet.loading')}</p>}
    {stopped.length > 0 && <table aria-label="Stopped capsules"><tbody>
      {stopped.map(id => <tr key={id} data-fleet-stopped={id}><td>{id}</td><td>{text.capsuleStopped}</td></tr>)}
    </tbody></table>}
  </div>;
}
