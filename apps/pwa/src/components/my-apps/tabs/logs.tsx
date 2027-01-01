'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { writeSharePrefill } from '@/lib/share-prefill';

type RecordLine = { time: string; version: string; stream: 'stdout' | 'stderr'; ref: string; line?: string; binaryBytes?: number };
type Page = { records: RecordLine[]; before: number };

export function Logs({ slug, name, liveVersion }: { slug: string; name: string; liveVersion?: string | null }) {
  const { client } = useDaemon();
  const t = useWords();
  const [page, setPage] = useState<Page | 'error' | null>(null);
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  const load = useCallback(async (before?: number) => {
    const id = ++sequence.current;
    setBusy(true);
    try {
      const suffix = before === undefined ? '' : `?before=${before}`;
      const next = await client.fetchJson<Page>(`/v1/my-apps/${encodeURIComponent(`hosted:${slug}`)}/logs${suffix}`);
      if (id === sequence.current) setPage(old => before === undefined || !old || old === 'error' ? next : { records: [...next.records, ...old.records], before: next.before });
    } catch { if (id === sequence.current) setPage('error'); }
    finally { if (id === sequence.current) setBusy(false); }
  }, [client, slug]);
  useEffect(() => {
    void load();
    const visible = () => { if (document.visibilityState === 'visible') void load(); };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visible);
    return () => { ++sequence.current; if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visible); };
  }, [load]);
  const fix = (index: number) => {
    if (!page || page === 'error') return;
    const record = page.records[index]!;
    if (!/^[a-f0-9]{64}$/.test(record.ref)) return;
    const reference = `/v1/my-apps/${encodeURIComponent(`hosted:${slug}`)}/logs?ref=${record.ref}`;
    const text = `${t('Please help fix this app error.')}\n${t('App')}: ${name} (${slug})\n${t('Version')}: ${record.version}\n${liveVersion && liveVersion !== record.version ? `${t('This is not the current live version.')}\n` : ''}${t('Log reference')}: ${reference}`;
    writeSharePrefill(text);
    window.location.assign('/app/chat/');
  };
  return <div className="mt-3 space-y-3">
    <button type="button" className="mr-2 min-h-11 rounded border border-border px-3" onClick={() => void load()} disabled={busy}>{t('Refresh logs')}</button>
    {page === null && <p role="status">{t('Loading logs…')}</p>}
    {page === 'error' && <p role="alert">{t('Could not read logs.')}</p>}
    {page && page !== 'error' && (page.records.length === 0 ? <p>{t('This app has printed nothing yet.')}</p> : <>
      {page.before > 0 && <button type="button" className="min-h-11 rounded border border-border px-3" onClick={() => void load(page.before)} disabled={busy}>{t('Older lines')}</button>}
      <ol className="space-y-2">{page.records.map((row, index) => <li key={`${index}:${row.time}`} className="rounded border border-border p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground"><time dateTime={row.time}>{row.time}</time><span>{t('Version')}: {row.version}</span>{row.stream === 'stderr' && <strong className="text-destructive">{t('Error')}</strong>}</div>
        <pre className="mt-1 whitespace-pre-wrap break-all">{row.line ?? `[${row.binaryBytes ?? 0} bytes]`}</pre>
        {row.stream === 'stderr' && <button type="button" className="mt-2 min-h-11 rounded border border-border px-3" onClick={() => fix(index)}>{t('Fix this error')}</button>}
      </li>)}</ol>
    </>)}
  </div>;
}
