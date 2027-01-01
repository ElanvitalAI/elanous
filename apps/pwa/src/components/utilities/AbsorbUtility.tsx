'use client';

// DESKTOP-UTILITIES-MENU · Absorb — drop links or text; they go into the absorb ledger (the same ledger
// `eln intake ingest` writes and `eln intake items` reads · POST/GET /v1/intake-ledger/items). The absorb loop picks
// them up and files notes; each row shows where its item stands.
import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { PageFrame, PageSection } from '@/components/shell/PageFrame';
import { PlainError } from '@/components/shell/PlainError';
import { Button } from '@/components/ui/button';
import { useKeysHere, useWords } from '@/lib/screen-words';
import { submitAbsorb } from '@/lib/intake-front-door-api';

type Row = { id: string; status: string; kind: string; url?: string; title?: string; lastSeenAt: string; outputs: { kind: string; ref: string }[] };

const STATUS: Record<string, string> = { new: 'Waiting', queued: 'Up next', absorbed: 'Filed', checked: 'Checked', routed: 'Sorted', discarded: 'Skipped', deferred: 'Later' };

export function AbsorbUtility() {
  const t = useWords(), keys = useKeysHere();
  const { client } = useDaemon();
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState<{ said: string; raw: string } | null>(null);
  const load = useCallback(async () => {
    try {
      const body = await client.fetchJson<{ items?: Row[] }>('/v1/intake-ledger/items?limit=30');
      setRows(Array.isArray(body.items) ? body.items : []);
    } catch (error) {
      setRows([]);
      setFailed({ said: 'Could not read the list. Check that Elanous is running, then open this page again.', raw: error instanceof Error ? error.message : String(error) });
    }
  }, [client]);
  useEffect(() => { void load(); }, [load]);
  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setMessage('');
    setFailed(null);
    try {
      const result = await submitAbsorb(client, text);
      setText('');
      setMessage(result.added > 0 ? t('Added {count}. Elanous reads it next.', { count: result.added }) : t('This was already here. Nothing new was added.'));
      await load();
    } catch (error) {
      setFailed({ said: 'Not added. Your text is still in the box; try again in a moment.', raw: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-6" data-elanous-absorb>
      <div className="space-y-2">
        <textarea aria-label={t('Links or text to absorb')} value={text} onChange={(e) => setText(e.target.value)} rows={4}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); } }}
          placeholder={t('Paste links, one on each line, or any text')} className="w-full rounded-lg border border-input bg-card p-3 text-sm" />
        <div className="flex items-center gap-3">
          <Button type="button" disabled={!text.trim() || busy} onClick={() => void submit()}>{busy ? t('Adding…') : t('Absorb')}</Button>
          <span className="text-xs text-muted-foreground">{keys('⌘↵')}</span>
          {message && <span className="text-sm text-muted-foreground" role="status">{message}</span>}
        </div>
        {failed && <PlainError raw={failed.raw}>{t(failed.said)}</PlainError>}
      </div>
      <PageSection title={t('Recently absorbed')}>
        {rows === null && <p className="text-sm text-muted-foreground">{t('Loading…')}</p>}
        {rows?.length === 0 && !failed && <p className="text-sm text-muted-foreground">{t('Nothing yet. Paste a link above to start.')}</p>}
        {rows !== null && rows.length > 0 && <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-3 px-3 py-2 text-sm" data-elanous-absorb-row={row.status}>
              <span className="min-w-0 flex-1 truncate">{row.title || row.url || t('Text note')}</span>
              {row.outputs.find((o) => o.kind === 'note') && <span className="text-xs text-muted-foreground">{t('note ready')}</span>}
              <span className="shrink-0 text-xs text-muted-foreground">{t(STATUS[row.status] ?? row.status)}</span>
            </li>
          ))}
        </ul>}
      </PageSection>
    </div>
  );
}
