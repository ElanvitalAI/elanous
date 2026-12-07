'use client';

import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { DESKTOP_ELAN_CARDS_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import type { DesktopElanCard, DesktopElanCardsResponse } from '../../../../../src/nexus/api/desktop-elan-cards-contract';

function checkLabel(check: DesktopElanCard['nextCheck']): string {
  if (!check) return 'No check recorded';
  if (check.kind === 'scheduled') return 'On schedule';
  if (check.maxWaitMinutes === null) return 'On a matching event';
  return `On a matching event, with a ${check.maxWaitMinutes}-minute fallback`;
}

export function ElanCards({ refresh }: { readonly refresh: number }): React.ReactElement {
  const { client, config } = useDaemon();
  const [result, setResult] = useState<DesktopElanCardsResponse | 'error' | null>(null);

  useEffect(() => {
    let current = true;
    setResult(null);
    void client.fetchJson<DesktopElanCardsResponse>(DESKTOP_ELAN_CARDS_PATH).then(
      (body) => { if (current) setResult(body); },
      () => { if (current) setResult('error'); },
    );
    return () => { current = false; };
  }, [client, config.baseUrl, config.token, refresh]);

  return (
    <section aria-labelledby="agents-elans-heading" className="space-y-2">
      <h2 id="agents-elans-heading" className="text-base font-semibold">Elans</h2>
      {result === null && <p role="status" className="text-sm text-muted-foreground">Loading Elans…</p>}
      {result === 'error' && <p role="alert" className="text-sm text-muted-foreground">Could not load Elans. Select Refresh to retry.</p>}
      {result && result !== 'error' && (result.cards.length === 0
        ? <p className="text-sm text-muted-foreground">No Elans are configured.</p>
        : <ul className="grid gap-2 md:grid-cols-2">
            {result.cards.map((elan) => (
              <li key={elan.id} className="min-w-0 rounded-lg border border-border bg-card p-3 text-sm" data-elan-card={elan.id}>
                <h3 className="break-words font-medium">{elan.id}</h3>
                <dl className="mt-2 grid gap-2 break-words">
                  <div><dt className="text-muted-foreground">Supervises</dt><dd>{elan.supervises ?? 'No duty recorded'}</dd></div>
                  <div><dt className="text-muted-foreground">Last check</dt><dd>{elan.lastTickAt
                    ? <time dateTime={elan.lastTickAt}>{elan.lastTickAt}</time>
                    : 'No check recorded'}</dd></div>
                  <div><dt className="text-muted-foreground">Last action</dt><dd>{elan.lastAction ?? 'No action recorded'}</dd></div>
                  <div><dt className="text-muted-foreground">Next check</dt><dd>{checkLabel(elan.nextCheck)}</dd></div>
                </dl>
              </li>
            ))}
          </ul>)}
    </section>
  );
}
