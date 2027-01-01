'use client';
import { chatCardLabel } from '../../../../../src/domains/chat-card';
import type { FleetViewModel } from '../../../../../src/domains/fleet-view';
import type { DaemonClient } from '@/lib/daemon-client';
import { useKorean } from '@/lib/screen-words';
import { CapsuleStop } from '../home/CapsuleStop';

export function FleetView({ model, locale, client, onStopped }: {
  model: FleetViewModel;
  locale?: string;
  client?: Pick<DaemonClient, 'fetchJson'>;
  onStopped?: (id: string) => void;
}) {
  const korean = useKorean();
  const language = locale ?? (korean ? 'ko' : 'en');
  const t = (key: string) => chatCardLabel(`view.fleet.${key}`, language);
  const value = (v: number | null, percent = false) => v === null ? t('unmeasured') : `${(v * (percent ? 100 : 1)).toFixed(2)}${percent ? '%' : ''}`;
  return <section data-view-kind="fleet" aria-label={t('title')} className="flex flex-col gap-4">
    <h2 className="text-sm font-semibold">{t('title')}</h2>
    <div className="grid gap-3 sm:grid-cols-3">
      <div data-fleet-kpi="output" className="rounded-lg border border-border bg-card p-4 text-sm"><h3 className="text-xs text-muted-foreground">{t('output')}</h3>
        <p>{t('memory')}: <span data-fleet-value="memory">{value(model.kpis.memoryOutput)}</span></p>
        <p>{t('disk')}: <span data-fleet-value="disk">{value(model.kpis.diskOutput)}</span></p></div>
      <div data-fleet-kpi="share" className="rounded-lg border border-border bg-card p-4 text-sm"><h3 className="text-xs text-muted-foreground">{t('share')}</h3><span data-fleet-value="share">{value(model.kpis.share, true)}</span></div>
      <div data-fleet-kpi="landings" className="rounded-lg border border-border bg-card p-4 text-sm"><h3 className="text-xs text-muted-foreground">{t('landings')}</h3><span data-fleet-value="landings">{value(model.kpis.landings)}</span></div>
    </div>
    {model.capsules.length === 0 ? <p role="status" className="text-sm text-muted-foreground" data-fleet-empty="">{t('empty')}</p> :
      <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead><tr>{['capsule', 'level', 'body', 'host', 'verb', 'elapsed'].map(k => <th key={k} scope="col" className="p-2">{t(k)}</th>)}{client && <th scope="col" className="p-2">{language.toLowerCase().startsWith('ko') ? '멈춤' : 'Action'}</th>}</tr></thead>
        <tbody>{model.capsules.map(row => <tr key={row.id} data-fleet-capsule={row.id} data-host-state={row.hostState}
          className={row.hostState === 'offline' ? 'text-gray-500 opacity-50' : ''}>
          <td className="p-2">{row.id}</td><td className="p-2">{row.level ?? t('unmeasured')}</td><td className="p-2">{row.body}</td>
          <td className="p-2">{row.host ?? t('unmeasured')} · {t(row.hostState)}</td><td className="p-2">{row.verb ?? t('unmeasured')}</td>
          <td className="p-2">{row.elapsedMs === null ? t('unmeasured') : `${Math.floor(row.elapsedMs / 1000)} s`}</td>
          {client && <td className="p-2"><CapsuleStop id={row.id} client={client} onStopped={() => onStopped?.(row.id)} /></td>}
        </tr>)}</tbody>
      </table></div>}
    <time dateTime={model.at} className="text-xs text-muted-foreground">{t('observed')}: {model.at}</time>
  </section>;
}
