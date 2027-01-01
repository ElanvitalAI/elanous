'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';

type Report = { refused: number; visitors: Array<{ hash: string; refused: number; blocked: boolean }> };
export function ProtectLimits({ slug }: { slug: string }) {
  const { client } = useDaemon();
  const t = useWords();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const path = `/v1/my-apps/${encodeURIComponent(`hosted:${slug}`)}/limits`;
  const load = useCallback(async () => {
    try { setReport(await client.fetchJson<Report>(path)); setError(false); }
    catch { setError(true); }
  }, [client, path]);
  useEffect(() => { void load(); }, [load]);
  const block = async (hash: string) => {
    setBusy(true);
    try { await client.fetchJson(`${path}/${hash}`, { method: 'POST' }); await load(); }
    catch { setError(true); }
    finally { setBusy(false); }
  };
  return <section className="space-y-3">
    <h3 className="text-lg font-semibold">{t('Request protection')}</h3>
    <p>{t('Limits reset on restart. Daily counts and blocks reset at midnight UTC.')}</p>
    {error && <p role="alert">{t('Could not load request protection.')}</p>}
    {report && <><p>{t('Refused today')}: {report.refused}</p>
      <h4>{t('Busiest visitor hashes')}</h4>
      <ul>{report.visitors.filter(visitor => visitor.refused > 0).map(visitor => <li key={visitor.hash} className="break-all py-2">
        <code>{visitor.hash}</code> · {visitor.refused}{' '}
        <button type="button" className="min-h-11 rounded border border-border px-3" disabled={busy || visitor.blocked} onClick={() => void block(visitor.hash)}>
          {t(visitor.blocked ? 'Blocked for today' : 'Block for today')}
        </button>
      </li>)}</ul>
    </>}
    <button type="button" className="min-h-11 rounded border border-border px-3" onClick={() => void load()}>{t('Refresh')}</button>
  </section>;
}
