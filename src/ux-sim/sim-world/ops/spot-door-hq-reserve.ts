// SPOT-DOOR-HQ-RESERVE (0.4.18 P0 · 12-17 09:5x KST · OP): test-run held 215 capability:userns jobs (e4-evidence ⊕ sim-scene) on 4
// spots (want 6 · launchLimit 13) while the spot door (guardian-spot-workers) had no tick from 00:07Z — windows 00:17 · 00:27 · 00:37 ·
// 00:47Z «deferred: run_concurrency.hq_max=19 − supervisor reserve 11 − landing critical reserve 1 reached (live=12–15)». It is a
// start_rate.capacity_reserve graph (passes the start gate) but its 45-min goal deadline classed it a batch → the ordinary open-slot
// share, full of ordinary runs.
// Scene (real policy file · real trigger declaration · real classifyReserve ⊕ admitLaunch — only the holder list is synthetic):
//   E1 the old policy (origin shape: no per_graph cap · not a reserve member) refuses the spot door with the same «reached» why
//   E2 the shipped policy: run cap 1800 s (not a batch) → a reserve member → admitted while the ordinary share stays full
//   E3 the ordinary share is untouched: an ordinary graph is still refused in the same full state (no borrowing)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { admitLaunch, classifyReserve, parseRunTimeoutPolicy, runTimeoutSec, type RunTimeoutPolicy, type SlotHolder } from '../../../loops/trigger-launch.js';
import { readTriggerDecl } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const SPOT = 'guardian-spot-workers';
const repo = resolve(import.meta.dir, '../../../..');

const run: SimWorldScenario['run'] = async (ctx) => {
  const shipped = parseRunTimeoutPolicy(readFileSync(resolve(repo, 'graphs/policies/trigger-registry.yaml'), 'utf8'));
  const decl = readTriggerDecl('graphs/triggers/guardian-spot-workers.yaml', repo);
  const declOf = { graphId: SPOT, goalDeadlineMin: decl.goalDeadlineMin };
  // the origin shape: the spot door neither capped at 1800 s nor listed (the two lines this change adds)
  const perGraph = Object.fromEntries(Object.entries(shipped.perGraph).filter(([g]) => g !== SPOT));
  const old: RunTimeoutPolicy = { ...shipped, perGraph, reserve: shipped.reserve && { ...shipped.reserve, graphs: shipped.reserve.graphs.filter((g) => g !== SPOT) } };
  const classify = (p: RunTimeoutPolicy) => classifyReserve(p, [declOf]);
  // 12-17 00:47Z shape: the ordinary open share full (live 15 · no reserve member among them)
  const holders: SlotHolder[] = Array.from({ length: 15 }, (_, i) => ({ graphId: `sim-ordinary-${i}`, live: true }));
  const before = classify(old); const after = classify(shipped);
  const e1 = { capSec: runTimeoutSec(before, SPOT, decl.goalDeadlineMin), member: before.reserve?.graphs.includes(SPOT) ?? false, admit: admitLaunch(before, SPOT, holders) };
  const e2 = { capSec: runTimeoutSec(after, SPOT, decl.goalDeadlineMin), member: after.reserve?.graphs.includes(SPOT) ?? false, admit: admitLaunch(after, SPOT, holders) };
  const e3 = admitLaunch(after, 'sim-ordinary-new', holders);
  ctx.recorder.event('E1:old-policy', e1);
  ctx.recorder.event('E2:shipped-policy', e2);
  ctx.recorder.event('E3:ordinary-unchanged', e3);
  const ok = !e1.member && !e1.admit.ok && /reached/u.test(e1.admit.ok ? '' : e1.admit.why)
    && e2.member && e2.capSec <= (after.reserve?.batchOverSec ?? 0) && e2.admit.ok && !e3.ok;
  return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ e1, e2, e3 }) };
};
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'SPOT-DOOR-HQ-RESERVE', title: 'The spot door admits into the HQ reserve while the ordinary share is full', run }];
export { run };
