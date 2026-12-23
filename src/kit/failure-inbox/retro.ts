import type { Failure } from './index.js';
import { opsNumber } from '../ops-values/reader.js';

// One latest revision per incident. Duplicate reports have no individual timestamp.
export function failureRetro(rows: readonly Failure[], root: string, now: number) {
  const days = opsNumber('failure-inbox.yaml#failure_retro_days', root);
  const since = now - days * 24 * 60 * 60 * 1000;
  const groups = new Map<string, { kind: Failure['kind']; incidents: number; open: number; example: string }>();
  let incidents = 0;
  for (const row of rows) {
    if (!(row.submitted > since && row.submitted <= now)) continue;
    incidents++;
    // Signatures are scoped to a target. Otherwise compare exact diagnostics across targets.
    const key = JSON.stringify(row.signature
      ? [row.kind, 'signature', row.ref, row.signature]
      : [row.kind, 'line', row.line]);
    const group = groups.get(key) ?? { kind: row.kind, incidents: 0, open: 0, example: row.id };
    group.incidents++;
    if (row.closed === undefined || row.closed > now) {
      if (!group.open) group.example = row.id;
      group.open++;
    }
    groups.set(key, group);
  }
  const repeats = [...groups.values()].filter(g => g.incidents > 1)
    .sort((a, b) => b.open - a.open || b.incidents - a.incidents || a.example.localeCompare(b.example));
  const focus = repeats[0] ?? null;
  const action = focus
    ? `${focus.open ? 'Investigate' : 'Review prevention for'} ${focus.kind} · ${focus.open} open of ${focus.incidents} · eln fail show ${focus.example}`
    : incidents ? 'No repeated pattern' : 'No incidents in window';
  return { since, until: now, incidents, repeats, focus,
    line: `Failure retro (${days}d) · L4 ${repeats.length} repeated patterns across ${incidents} ${incidents === 1 ? "incident" : "incidents"} · L5 ${action}` };
}
