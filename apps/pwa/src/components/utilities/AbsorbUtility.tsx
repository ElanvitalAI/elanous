'use client';

// DESKTOP-UTILITIES-MENU · Absorb — drop links or text; they go into the absorb ledger (the same ledger
// `eln intake ingest` writes and `eln intake items` reads · POST/GET /v1/intake-ledger/items). The absorb loop picks
// them up and files notes; each row shows where its item stands.
import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { submitAbsorb } from '@/lib/intake-front-door-api';

type Row = { id: string; status: string; kind: string; url?: string; title?: string; lastSeenAt: string; outputs: { kind: string; ref: string }[] };

const STATUS: Record<string, string> = { new: 'Waiting', queued: 'Up next', absorbed: 'Filed', checked: 'Checked', routed: 'Sorted', discarded: 'Skipped', deferred: 'Later' };

export function AbsorbUtility() {
  const { client } = useDaemon();
  const [text, setText] = useState('');
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const load = useCallback(async () => {
    try {
      const body = await client.fetchJson<{ items?: Row[] }>('/v1/intake-ledger/items?limit=30');
      setRows(Array.isArray(body.items) ? body.items : []);
    } catch (error) {
      setRows([]);
      setMessage(`Could not load the list (${error instanceof Error ? error.message : String(error)}).`);
    }
  }, [client]);
  useEffect(() => { void load(); }, [load]);
  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await submitAbsorb(client, text);
      setText('');
      setMessage(result.added > 0 ? `Added ${result.added}. Elanous will read ${result.added === 1 ? 'it' : 'them'} next.` : 'Already here — nothing new added.');
      await load();
    } catch (error) {
      setMessage(`Not added (${error instanceof Error ? error.message : String(error)}). Your text is still in the box.`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4" data-elanous-absorb>
      <div className="flex flex-col gap-2">
        <textarea aria-label="Links or text to absorb" value={text} onChange={(e) => setText(e.target.value)} rows={4}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); } }}
          placeholder="Paste links (one per line) or any text…" className="w-full rounded-lg border border-border bg-background p-3 text-sm" />
        <div className="flex items-center gap-3">
          <button type="button" disabled={!text.trim() || busy} onClick={() => void submit()}
            className="rounded bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50">{busy ? 'Adding…' : 'Absorb'}</button>
          <span className="text-xs text-muted-foreground">⌘↵</span>
          {message && <span className="text-sm text-muted-foreground" role="status">{message}</span>}
        </div>
      </div>
      <section aria-label="Recently absorbed">
        <h2 className="mb-2 text-sm font-medium">Recently absorbed</h2>
        {rows === null && <p className="text-sm text-muted-foreground">Loading…</p>}
        {rows?.length === 0 && <p className="text-sm text-muted-foreground">Nothing yet. Paste a link above to start.</p>}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {rows?.map((row) => (
            <li key={row.id} className="flex items-center gap-3 px-3 py-2 text-sm" data-elanous-absorb-row={row.status}>
              <span className="min-w-0 flex-1 truncate">{row.title || row.url || 'Text note'}</span>
              {row.outputs.find((o) => o.kind === 'note') && <span className="text-xs text-muted-foreground">note ready</span>}
              <span className="shrink-0 rounded border border-border px-1.5 text-xs">{STATUS[row.status] ?? row.status}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
