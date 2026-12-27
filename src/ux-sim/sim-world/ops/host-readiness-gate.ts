// HOST-READINESS-GATE scene — core = host-readiness-core.ts (real node · real node-pty · ready path) · E1 borrowed node_modules ·
// E2 onboarding held · E3 row older than the health change void · E4·E5 host-readiness-edges.ts · U1 gate off → pregate child 127.
// Fakes = the machine and its ssh transport only (host-readiness-sandbox.ts).
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReadinessRow } from '../../../kit/host-readiness/index.js';
import { sweepReadiness, type SweepReport } from '../../../kit/host-readiness/live.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { RemoteRunOutcome } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario } from '../types.js';
import { sweepCutScenario } from './host-readiness-cut.js';
import { readyPath, setup, type World } from './host-readiness-core.js';
import { midProbeEdge, partialWriteEdge } from './host-readiness-edges.js';
import { LANES, REPO, candidates, makeHost, permFact, pregateFocused, roomy, sandboxSsh, scenePolicy, spotFact, world, type Machine } from './host-readiness-sandbox.js';
export { hostReadinessUnmeasurable } from './host-readiness-core.js';

export interface HostReadinessSceneResult {
  readonly before: Record<string, string[]>;
  readonly measuredBroken: SweepReport; readonly afterBroken: Record<string, string[]>;
  readonly fixed: { node: boolean; install: number | null };
  readonly measuredFixed: SweepReport; readonly afterFixed: Record<string, string[]>;
  readonly borrowed: SweepReport; readonly borrowedAfter: Record<string, string[]>;
  readonly returning: Record<string, string[]>;
  readonly transition: { readonly stale: Record<string, string[]>; readonly measured: SweepReport; readonly fresh: Record<string, string[]> };
  readonly midProbe: { readonly report: SweepReport; readonly changedAt: string; readonly rowAt: string | null; readonly after: Record<string, string[]> };
  readonly partial: { readonly rowsWhileRunning: string[]; readonly pending: boolean; readonly finalRows: string[] };
  readonly gateOff: { placed: string[]; run: RemoteRunOutcome | null };
  readonly gateOn: { placed: string[] };
  readonly node: World['node'];
}

export async function hostReadinessScene(root: string): Promise<HostReadinessSceneResult | { unmeasurable: string }> {
  const w = setup(root);
  if ('unmeasurable' in w) return w;
  const SPOT = 'spot-aws-12182301-sim'; const SPLIT = 'spot-aws-12182302-sim'; const BACK = 'gate-back-sim'; const OFF = 'spot-aws-12182303-sim';
  const rows = new Map<string, ReadinessRow>();
  // Routing checks verdict age against wall time. Replay the ordered probes within the last minute.
  let clock = Date.now() - 60_000;
  const tick = (ms: number) => new Date(clock += ms);
  const now = () => tick(1_000);
  // C1–C3 — the core of the proof (host-readiness-core.ts readyPath)
  const core = await readyPath(w, root, SPOT, rows, now);
  const { before, measuredBroken, afterBroken, fixed } = core;
  const machines: Record<string, Machine> = {
    [SPOT]: core.machine, [SPLIT]: makeHost(root, SPLIT, w.env, { deps: true, secondCheckoutWithModules: true }),
    [OFF]: makeHost(root, OFF, w.env),
  };
  const ssh = sandboxSsh(machines, w.env);
  const sweep = (fact: HostFact): Promise<SweepReport> => sweepReadiness({ policy: scenePolicy(w.text, machines[fact.host]!), done: null, hosts: [fact], ssh,
    role: { hqVersion: JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).version, maxPatchLag: 0, hqGeneration: 1, mirrorMaxMainAgeS: loadReadinessContract().mirrorMaxMainAgeS },
    now, writeRows: rs => { for (const r of rs) rows.set(r.host, r.row); return rs.length; } });
  const row = (h: string): Partial<HostFact> => (rows.get(h) ? { readiness: rows.get(h) } : {});
  // Measure the recovered host with the simulated HQ version and generation used by the fleet lane.
  const measuredFixed = await sweep(spotFact(SPOT, row(SPOT)));
  const afterFixed = candidates([spotFact(SPOT, row(SPOT))]);

  // E1 — node present, the work checkout's dependency not installed, another checkout has node_modules
  mkdirSync(join(machines[SPLIT]!.prefix, 'bin'), { recursive: true }); symlinkSync(w.node.path, join(machines[SPLIT]!.prefix, 'bin', 'node'));
  const borrowed = await sweep(spotFact(SPLIT));
  const borrowedAfter = candidates([spotFact(SPLIT, row(SPLIT))]);
  // E2 — a returning host (onboarding) with a ready row from before it left
  const returning = candidates([permFact(BACK, { registryHealth: 'onboarding', readiness: { verdict: 'ready', at: '2026-12-10T00:00:00.000Z', failed: [] } })]);
  // E3 — SPOT's ready row, then its registry health changes (down → ready): the row is void until a probe after the change
  const changedAt = now().toISOString();
  const stale = candidates([spotFact(SPOT, { ...row(SPOT), registryHealthAt: changedAt })]);
  const measured = await sweep(spotFact(SPOT, { ...row(SPOT), registryHealthAt: changedAt }));
  const fresh = candidates([spotFact(SPOT, { ...row(SPOT), registryHealthAt: changedAt })]);
  // E4 · E5 (r1d) — host-readiness-edges.ts
  const midProbe = await midProbeEdge(w, machines[SPOT]!, ssh, SPOT, tick);
  const partial = await partialWriteEdge(w, machines[SPOT]!, ssh, SPOT, OFF, tick);
  // U1 — the revert line (gate.on: false): the node-less spot is placed and the real pregate focused run on it is RED
  const offPath = join(root, 'host-readiness-off.yaml');
  writeFileSync(offPath, w.text.replace(/^ {2}on: true$/mu, '  on: false'));
  const prev = process.env.ELANOUS_HOST_READINESS_POLICY;
  let gateOff: HostReadinessSceneResult['gateOff'];
  try {
    process.env.ELANOUS_HOST_READINESS_POLICY = offPath;
    const placed = hostsFor('pregate', { facts: world([spotFact(OFF)]), capacity: null, probe: roomy });
    gateOff = { placed, run: placed.includes(OFF) ? pregateFocused(w, OFF, machines[OFF]!) : null };
  } finally { if (prev === undefined) delete process.env.ELANOUS_HOST_READINESS_POLICY; else process.env.ELANOUS_HOST_READINESS_POLICY = prev; }
  const gateOn = { placed: hostsFor('pregate', { facts: world([spotFact(OFF)]), capacity: null, probe: roomy }) };
  return { before, measuredBroken, afterBroken, fixed, measuredFixed, afterFixed, borrowed, borrowedAfter, returning, transition: { stale, measured, fresh }, midProbe, partial, gateOff, gateOn, node: w.node };
}

const NODE_MISSING = /env: '?node'?: No such file or directory/u;

const empty = (c: Record<string, string[]>): boolean => LANES.every(l => c[l]!.length === 0);
const gateLanes = (c: Record<string, string[]>, h: string): boolean => LANES.every(l => c[l]!.includes(h));

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'HOST-READINESS-GATE', title: 'A node-less new spot is no candidate until GUARDIAN\'s readiness probe measures it ready · borrowed node_modules · a returning host and a verdict older than the health change do not count · gate off = the real pregate focused child exits 127', async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'host-readiness-'));
    try {
      const r = await hostReadinessScene(root);
      if ('unmeasurable' in r) { ctx.recorder.event('host.readiness', r); throw new Error(`unmeasurable here: ${r.unmeasurable}`); }
      const SPOT = 'spot-aws-12182301-sim'; const SPLIT = 'spot-aws-12182302-sim';
      const one = (x: SweepReport) => x.results[0];
      const check = (x: SweepReport, id: string) => one(x)?.checks.find(c => c.id === id)?.value;
      const off = r.gateOff.run;
      const offErr = off && 'stderr' in off ? String(off.stderr) : '';
      const measured = {
        before: r.before,
        broken: { outcome: one(r.measuredBroken)?.outcome, failed: one(r.measuredBroken)?.failed, row: r.measuredBroken.changed }, afterBroken: r.afterBroken,
        fixed: r.fixed, ready: { outcome: one(r.measuredFixed)?.outcome, node: check(r.measuredFixed, 'node'), modules: check(r.measuredFixed, 'node_modules') }, afterFixed: r.afterFixed,
        borrowed: { outcome: one(r.borrowed)?.outcome, failed: one(r.borrowed)?.failed, modules: check(r.borrowed, 'node_modules') }, borrowedAfter: r.borrowedAfter,
        returning: r.returning, transition: { stale: r.transition.stale, outcome: one(r.transition.measured)?.outcome, written: r.transition.measured.written, fresh: r.transition.fresh },
        gateOff: { placed: r.gateOff.placed, kind: off?.kind, rc: off && off.kind === 'ran' ? off.rc : null, child: /tool rc=(\d+)/u.exec(offErr)?.[1] ?? null, env: NODE_MISSING.exec(offErr)?.[0] ?? null },
        midProbe: { outcome: one(r.midProbe.report)?.outcome, rowAt: r.midProbe.rowAt, changedAt: r.midProbe.changedAt, after: r.midProbe.after },
        partial: r.partial,
        gateOn: r.gateOn, node: r.node,
      };
      ctx.recorder.event('host.readiness', measured);
      const readyRow = r.measuredFixed.results[0];
      const fact = spotFact(SPOT, { readiness: { verdict: 'ready', at: readyRow!.measuredAt, failed: [], passed: readyRow!.passed?.filter(id => id !== 'work_tree'), hqGeneration: 1 } });
      const noWorkTree = candidates([fact])['ta-launch'] ?? [];
      const unknownHq = candidates([{ ...fact, readiness: { ...fact.readiness!, passed: readyRow!.passed, hqGeneration: 0 } }])['ta-launch'] ?? [];
      const ok = noWorkTree.length === 0 && unknownHq.length === 0 && empty(r.before)
        && one(r.measuredBroken)?.outcome === 'not-ready' && JSON.stringify(one(r.measuredBroken)?.failed) === JSON.stringify(['node', 'node_modules', 'pty_spawn']) && empty(r.afterBroken)
        && r.fixed.install === 0 && one(r.measuredFixed)?.outcome === 'ready' && /\/source\/elanous-agent native ok$/u.test(measured.ready.modules ?? '') && gateLanes(r.afterFixed, SPOT)
        && one(r.borrowed)?.outcome === 'not-ready' && JSON.stringify(one(r.borrowed)?.failed) === JSON.stringify(['node_modules', 'pty_spawn']) && measured.borrowed.modules === 'no node_modules' && empty(r.borrowedAfter)
        && empty(r.returning)
        && empty(r.transition.stale) && one(r.transition.measured)?.outcome === 'ready' && r.transition.measured.written === 1 && gateLanes(r.transition.fresh, SPOT)
        && r.gateOff.placed.length === 1 && off?.kind === 'ran' && off.rc === 1 && measured.gateOff.child === '127' && measured.gateOff.env !== null
        && r.gateOn.placed.length === 0 && !r.afterBroken.pregate!.includes(SPLIT)
        && one(r.midProbe.report)?.outcome === 'ready' && !!r.midProbe.rowAt && r.midProbe.rowAt < r.midProbe.changedAt && empty(r.midProbe.after)
        && r.partial.pending && JSON.stringify(r.partial.rowsWhileRunning) === JSON.stringify([`${SPOT}:ready`]) && r.partial.finalRows.length === 2;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(measured).slice(0, 4000) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  } },
  sweepCutScenario,
];
