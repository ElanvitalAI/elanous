'use client';

// Automations (user term · 대표 12-07 21:3x · internal = nexus triggers) — the desktop rail's ⏰ item (DESKTOP-RAIL-EMOJI-MENU)
// and the chat ScheduleCard's «Automations» link land here: the schedules the daemon lists (GET /v1/schedules).
import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';

interface Automation { id: string; name: string; state: string; next: string[] }

export default function AutomationsPage() {
  const { client } = useDaemon();
  const [rows, setRows] = useState<Automation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    client.fetchJson<{ schedules?: Automation[] }>('/v1/schedules')
      .then((body) => { if (live) setRows(body.schedules ?? []); })
      .catch((cause: unknown) => { if (live) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { live = false; };
  }, [client]);
  return (
    <div className="mx-auto max-w-3xl space-y-4 px-6 py-6" data-el="automations.page">
      <h1 className="text-lg font-semibold">Automations</h1>
      {error && <p className="text-sm text-destructive" data-el="automations.error">Could not load automations: {error}</p>}
      {!error && rows === null && <p className="text-sm text-muted-foreground">Loading…</p>}
      {rows && rows.length === 0 && <p className="text-sm text-muted-foreground" data-el="automations.empty">No automations yet — ask in Chat to run something on a schedule.</p>}
      {rows && rows.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border" data-el="automations.list">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-3 px-4 py-2 text-sm" data-el={`automations.row.${row.id}`}>
              <span className="font-medium">{row.name}</span>
              <span className="text-xs text-muted-foreground">{row.state}</span>
              {row.next[0] && <span className="ml-auto text-xs tabular-nums text-muted-foreground">next {row.next[0]}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
