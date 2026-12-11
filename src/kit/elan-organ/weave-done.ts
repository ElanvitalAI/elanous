// kit/elan-organ/weave-done — organ form source `weave:<id>.done` (WEAVE-ORGAN-SIGNAL-TRIGGER · WEAVE-DYNAMIC-ELAN §1 ⓖ): every run of
// weave <id> that ended done (announced by src/loops/weave-organ-trigger.ts announceWeaveDone) is one pending unit of an organ whose
// organ.yaml says `form: { source: weave:<id>.done }`. One row per run (the announcer writes a run once) · the latest row per id wins.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const weaveDonePath = (stateRoot: string, graphId: string): string => join(stateRoot, 'elan-organ', 'weave-done', `${graphId}.jsonl`);

/** Pending units of `weave:<id>.done` — a string = unreadable (never an empty list for a weave that never announced). */
export function weaveDoneUnits(stateRoot: string, weaveId: string): Array<{ id: string; since: string }> | string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(weaveId)) return `not a weave id: ${weaveId}`;
  const path = weaveDonePath(stateRoot, weaveId);
  if (!existsSync(path)) return `no weave:${weaveId}.done announced on this state root`;
  const rows = new Map<string, { id: string; since: string }>();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line) continue;
    try { const r = JSON.parse(line) as { id?: unknown; since?: unknown }; if (typeof r.id === 'string' && typeof r.since === 'string') rows.set(r.id, { id: r.id, since: r.since }); }
    catch { /* torn line */ }
  }
  return [...rows.values()];
}
