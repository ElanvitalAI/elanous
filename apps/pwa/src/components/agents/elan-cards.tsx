'use client';

import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { PageSection } from '@/components/shell/PageFrame';
import { useWords, type Words } from '@/lib/screen-words';
import { DESKTOP_ELAN_CARDS_PATH } from '../../../../../src/nexus/api/rest-route-paths';
import type { DesktopElanCard, DesktopElanCardsResponse } from '../../../../../src/nexus/api/desktop-elan-cards-contract';

function checkLabel(check: DesktopElanCard['nextCheck'], t: Words): string {
  if (!check) return t('No check recorded');
  if (check.kind === 'scheduled') return t('On schedule');
  if (check.maxWaitMinutes === null) return t('On a matching event');
  return t('On a matching event, and after {count} minutes at the latest', { count: check.maxWaitMinutes });
}

export function ElanCards({ refresh }: { readonly refresh: number }): React.ReactElement | null {
  const t = useWords();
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

  if (result === null) return null;
  if (result === 'error') return <p role="status" className="text-sm text-muted-foreground">{t('Could not load Elans. Select Refresh to retry.')}</p>;
  // The service sends the staff of headquarters only to its confirmed operator (AGENTS-PAGE-HIDES-HEADQUARTERS-STAFF).
  const own = result.cards.filter((elan) => elan.audience === 'product');
  const staff = result.cards.filter((elan) => elan.audience !== 'product');
  return <>
    {own.length > 0 && <PageSection title={t('Elans')}><CardList cards={own} /></PageSection>}
    {staff.length > 0 && <details data-headquarters-staff>
      <summary className="text-sm text-muted-foreground">{t('Headquarters staff ({count})', { count: staff.length })}</summary>
      <div className="mt-3"><CardList cards={staff} /></div>
    </details>}
  </>;
}

function CardList({ cards }: { readonly cards: readonly DesktopElanCard[] }): React.ReactElement {
  const t = useWords();
  return (
    <ul className="grid gap-3 md:grid-cols-2">
      {cards.map((elan) => (
        <li key={elan.id} className="min-w-0 rounded-lg border border-border bg-card p-4 text-sm" data-elan-card={elan.id}>
          <h3 className="break-words font-semibold">{elan.id}</h3>
          <p className="mt-0.5 break-words">{elan.supervises ?? t('No duty recorded')}</p>
          <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 break-words text-xs">
            <dt className="text-muted-foreground">{t('Last check')}</dt><dd>{elan.lastTickAt
              ? <time dateTime={elan.lastTickAt} title={elan.lastTickAt}>{readableTime(elan.lastTickAt)}</time>
              : t('No check recorded')}</dd>
            <dt className="text-muted-foreground">{t('Last action')}</dt><dd>{elan.lastAction ?? t('No action recorded')}</dd>
            <dt className="text-muted-foreground">{t('Next check')}</dt><dd>{checkLabel(elan.nextCheck, t)}</dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}

function readableTime(at: string): string {
  const time = new Date(at);
  return Number.isNaN(time.getTime()) ? at : time.toLocaleString();
}
