'use client';
import { useEffect, useState } from 'react';
import { messagesEn as text } from '../../../../../src/expression/i18n/messages.en';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { useKorean, useWords } from '@/lib/screen-words';
import { chatCardLabel } from '../../../../../src/domains/chat-card';
import type { FleetViewModel } from '../../../../../src/domains/fleet-view';
import { GraphRunTabPanel } from '../views/GraphRunView';

export function FleetUtility() {
  const t = useWords();
  const language = useKorean() ? 'ko' : 'en';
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
  return <div className="space-y-4">
    <Button type="button" variant="outline" onClick={() => setRetry(n => n + 1)}>{chatCardLabel('view.fleet.refresh', language)}</Button>
    {error ? <p role="alert" className="text-sm">{chatCardLabel('view.fleet.unavailable', language)}</p> : model ?
      <GraphRunTabPanel
        requests={[{ view: 'fleet', params: {} }]}
        resolveRun={() => null}
        resolveFleet={() => model}
        fleetClient={client}
        onFleetCapsuleStopped={id => { setStopped(rows => rows.includes(id) ? rows : [...rows, id]); setRetry(n => n + 1); }}
      /> :
      <p role="status" className="text-sm text-muted-foreground">{chatCardLabel('view.fleet.loading', language)}</p>}
    {stopped.length > 0 && <table aria-label={t('Stopped capsules')} className="text-sm"><tbody>
      {stopped.map(id => <tr key={id} data-fleet-stopped={id}><td className="pr-4">{id}</td><td>{t(text.capsuleStopped)}</td></tr>)}
    </tbody></table>}
  </div>;
}
