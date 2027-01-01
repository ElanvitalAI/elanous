import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';

// Cell FU-MAIN-A90E625B1C9AB9ADAE77 (RECOVERY · release 0.4.32 review). The original finding: nodeHarvest
// re-read an already-harvested batch — a second harvest duplicated the batch-harvested event and re-collected
// the same envelopes. The repair that landed on main (PR #60679 · merge bd1a5fa9bf9d) is the placed-state
// filter in the nodeHarvest batch loop (graph-nodes.ts): `x.state === 'placed' && …` — a batch whose state is
// already 'harvested' is skipped, so one completed capsule is harvested exactly once.
// This scene measures C1 at the landed head the judge reads:
//   fixed  — the filter present on this checkout: two nodeHarvest reads, exactly one batch-harvested event,
//            the goal stays done with pr=123 and one pregate row (the original scene's idempotent read);
//   mutant — the filter line taken out: the second harvest re-harvests the batch and the finding comes back
//            (a second batch-harvested event for the same batch).
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const rel = 'src/kit/fleet-conductor/graph-nodes.ts';
const filterLine = "for (const b of Object.values(l.batches).filter(x => x.state === 'placed' && (!only || only.has(x.id)))) {";
const mutantLine = 'for (const b of Object.values(l.batches).filter(x => (!only || only.has(x.id)))) {';
const id = 'FU-MAIN-A90E625B1C9AB9ADAE77';
const head = 'a'.repeat(40);
type Run = { kind: string; batchHarvestedEvents: number; eventKinds: string[]; firstPr: number | null; firstStatus: string | null; againPr: number | null; againStatus: string | null; pregateCount: number; scenes: number };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-A90E625B1C9AB9ADAE77-PROOF',
  title: 'a completed capsule with an open PR is harvested once, and is re-harvested when the placed-state filter is taken out',
  async run(ctx) {
    const source = readFileSync(join(REPO_ROOT, rel), 'utf8');
    if (source.split(filterLine).length !== 2) return simWorldFailure('placed-state filter line not found exactly once', 'repair filter missing on this checkout');
    const runs: Run[] = [];
    for (const kind of ['fixed', 'mutant'] as const) {
      const root = join(ctx.universeRoot, kind);
      rmSync(root, { recursive: true, force: true });
      fixture(root, kind === 'mutant' ? source.replace(filterLine, mutantLine) : null);
      const mod = await import(`${join(root, rel)}?c1=${kind}`);
      const dir = join(root, 'state', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const now = new Date('2026-12-25T12:00:00Z');
      const at = now.toISOString();
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: { id, version: '0.4.31', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at, triedHosts: [], batch: 'batch', host: 'synthetic' } }, batches: { batch: { id: 'batch', host: 'synthetic', goals: [id], at, state: 'placed', account: null, executionPath: 'capsule' } }, pregates: {} }));
      const summary = `CHILD_RESULT ${id} pr=123 head=${head.slice(0, 12)} expect=green`;
      const ports = { hosts: () => ['synthetic'], readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary }] }), prView: () => ({ state: 'OPEN', isDraft: true, head, branch: 'fleet/proof', base: 'main', title: 'proof', body: '', labels: [], changedFiles: 3 }) } as unknown as ConductorPorts;
      const d = { dir, now, policy: mod.loadFleetConductorPolicy(), ports, runId: 'proof' };
      mod.nodeHarvest(d, undefined, new Set(['batch']));
      const first = mod.readLedger(d);
      mod.nodeHarvest(d, undefined, new Set(['batch']));
      const again = mod.readLedger(d);
      const ev = readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(x => x.trim()).map(x => JSON.parse(x) as { kind?: string });
      const run: Run = {
        kind,
        batchHarvestedEvents: ev.filter(e => e.kind === 'batch-harvested').length,
        eventKinds: ev.map(e => e.kind ?? ''),
        firstPr: first.goals[id]?.pr ?? null,
        firstStatus: first.goals[id]?.status ?? null,
        againPr: again.goals[id]?.pr ?? null,
        againStatus: again.goals[id]?.status ?? null,
        pregateCount: Object.keys(again.pregates ?? {}).length,
        scenes: ev.filter(e => e.kind === 'implementation-scene').length,
      };
      ctx.recorder.event('harvest-c1', run);
      runs.push(run);
    }
    const fixed = runs.find(r => r.kind === 'fixed')!;
    if (fixed.batchHarvestedEvents !== 1) return simWorldFailure(`fixed: batch-harvested events = ${fixed.batchHarvestedEvents}, expected 1\n${JSON.stringify(fixed.eventKinds)}`, 'with the repair present the completed batch is harvested exactly once');
    if (fixed.firstPr !== 123 || fixed.firstStatus !== 'done') return simWorldFailure(`fixed: first read pr=${fixed.firstPr} status=${fixed.firstStatus}`, 'with the repair present the goal is done with the PR recorded');
    if (fixed.againPr !== 123 || fixed.againStatus !== 'done') return simWorldFailure(`fixed: second read pr=${fixed.againPr} status=${fixed.againStatus}`, 'with the repair present the second read is an idempotent no-op');
    if (fixed.pregateCount !== 1) return simWorldFailure(`fixed: pregate rows = ${fixed.pregateCount}, expected 1`, 'with the repair present exactly one pregate row is queued');
    const mutant = runs.find(r => r.kind === 'mutant')!;
    if (mutant.batchHarvestedEvents < 2) return simWorldFailure(`mutant: batch-harvested events = ${mutant.batchHarvestedEvents}, expected at least 2 (the finding)\n${JSON.stringify(mutant.eventKinds)}`, 'taking the placed-state filter out did not bring the double harvest back');
    return { ok: true };
  },
}];

// Mirror only the patched module; every other repository input is a read-only symlink. The final directory's
// siblings are linked too, so the patched module's same-directory relative imports keep resolving.
function fixture(root: string, patchedText: string | null): void {
  const parts = rel.split('/');
  let source = REPO_ROOT;
  let dest = root;
  for (const part of parts.slice(0, -1)) {
    mkdirSync(dest, { recursive: true });
    for (const entry of readdirSync(source)) {
      if (entry === part || entry === 'loop-logs') continue;
      symlinkSync(join(source, entry), join(dest, entry));
    }
    source = join(source, part);
    dest = join(dest, part);
  }
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(source)) {
    if (entry === parts.at(-1)) continue;
    symlinkSync(join(source, entry), join(dest, entry));
  }
  writeFileSync(join(dest, parts.at(-1)!), patchedText ?? readFileSync(join(source, parts.at(-1)!), 'utf8'));
}
