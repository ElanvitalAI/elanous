// HEAL-FIX-STALE-CELLS-AWAITING-DISPATCH-2612281906 — replay «Stale cells awaiting dispatch»
// with the observed readings (511 stale owned cells) and the twenty-one fleet-refill wakeups,
// proving the warning wakes the refill loop, the one failing host rests under a timed hold
// that ends by itself, and the rest of the line keeps placing work.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { match } from 'node:assert/strict';
import { catchTick } from '../../../kit/director-catch/live.js';
import { operate } from '../../../kit/director-catch/surgery.js';
import { writeJsonAtomic, readJson } from '../../../kit/homeostasis/ledger.js';
import { heldHosts, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger, requestFire } from '../../../loops/trigger-registry.js';
import { simWorldScenarios as priorScenes } from './heal-fix-stale-cells-awaiting-dispatch-2612222357.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const METRICS = { open_prs: 1266, open_prs_decrease_per_h: null, idle_2h_prs: 1111, new_untriaged_prs: 1218,
  placed_per_30m: 40, outcome_fail_ratio_1h: 0, done_1h: 55, failed_1h: 0, canary_pass_ratio: 1 / 3,
  stale_owned_cells: 511, loop_windows_folded_30m: 139, canary_decided_open: 1 };
const WAKE_HISTORY = Array.from({ length: 21 }, () => 'wake:fleet-refill');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-STALE-CELLS-AWAITING-DISPATCH-2612281906',
  title: 'Stale cells awaiting dispatch keep the line moving with scoped timed holds',
  async run(ctx) {
    // The earlier replay of this same warning supplies the production trigger-graph path.
    const prior = await priorScenes[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'stale-prior') });
    if (!prior.ok) return prior;
    const root = join(ctx.universeRoot, 'stale-511');
    const dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = Date.parse('2026-12-28T19:06:44.057Z'), date = new Date(now);
    const goal = (id: string, over: Partial<GoalRow> = {}): GoalRow => ({ id, version: '0.4.32', kind: 'implement', world: 'ops', priority: 'P0', title: id, done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: '2026-12-28T17:00:00.000Z', triedHosts: [], goal: `Implement ${id}`, ...over });
    // 511 owned cells older than two hours: one verified ready to place and 510 written awaiting dispatch.
    const goals: Record<string, GoalRow> = { unrelated: goal('unrelated') };
    for (let i = 1; i <= 510; i++) goals[`s${i}`] = goal(`s${i}`, { status: 'written' });
    writeJsonAtomic(join(dir, 'ledger.json'), { goals, batches: {}, pregates: {} });
    writeJsonAtomic(join(dir, 'candidates.json'), { at: date.toISOString(), capacity: { freeHosts: 2 }, supply: { read: true } });
    const db = openTriggerRegistry(root);
    try { for (const id of ['fleet-conductor', 'fleet-refill', 'pr-triage']) registerTrigger(db, readTriggerDecl(`graphs/triggers/${id}.yaml`, process.cwd()), { now: date }); }
    finally { db.close(); }
    const wake = (graph: string, reason: string, at: Date) => { const r = openTriggerRegistry(root); try { return requestFire(r, graph, at, reason) ? true as const : 'not requested'; } finally { r.close(); } };
    const ports = { wake, value: () => 'not asked', repair: (cell: { id: string }) => cell.id };
    const watch = catchTick(root, now, { decisions: [], hosts: () => ['bad', 'good'], snapshot: { at: now, count: METRICS.open_prs },
      git: () => ({ status: 1, stdout: '', stderr: '' }), door: () => ({ rc: 0, out: '' }), surgery: ports });
    const n = watch.result.numbers;
    if (n.stale_owned_cells !== 511) return simWorldFailure(`U1 expected 511 stale owned cells, got ${n.stale_owned_cells}`);
    if (!watch.result.active.includes('Stale cells awaiting dispatch:dispatch'))
      return simWorldFailure(`U1 expected the stale-cells warning active, got ${JSON.stringify(watch.result.active)}`);
    const episode = readJson<{ episodes: Record<string, { line: string; evidence: string; status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'))?.episodes['Stale cells awaiting dispatch:dispatch'];
    if (episode?.status !== 'open' || !episode.evidence.includes('511')) return simWorldFailure('U1 stale-cells diagnostic episode was not preserved');
    const recorded = readJson<{ numbers: { stale_owned_cells: number }; waited_long: string[] }>(join(root, 'loop-agents/fed-auditor/catch/numbers.json'));
    if (recorded?.numbers.stale_owned_cells !== 511 || recorded.waited_long?.length !== 511)
      return simWorldFailure(`U1 recorded WATCH reading mismatch: ${JSON.stringify(recorded?.numbers)} waited ${recorded?.waited_long?.length}`);
    const withRegistry = <T>(fn: (r: ReturnType<typeof openTriggerRegistry>) => T): T => { const r = openTriggerRegistry(root); try { return fn(r); } finally { r.close(); } };
    const fire = withRegistry(r => r.query("SELECT status, reason FROM graph_trigger_fires WHERE graph_id = 'fleet-conductor'").get() as { status: string; reason: string } | undefined);
    if (fire?.reason !== 'DISPATCH stale cells') return simWorldFailure(`E1 dispatch fire reason mismatch: ${JSON.stringify(fire)}`);
    const baseline = withRegistry(r => (r.query('SELECT COUNT(*) AS n FROM graph_trigger_fires WHERE graph_id = ?').get('fleet-refill') as { n: number }).n);
    // The recorded history: WATCH woke fleet-refill twenty-one times while the warning stayed open.
    const decisions = WAKE_HISTORY.map((action, i) => operate(ports, action, 'Stale cells awaiting dispatch', JSON.stringify(METRICS), now + (i + 1) * 60000));
    if (decisions.some(d => !d.ok || d.said !== 'woke fleet-refill'))
      return simWorldFailure(`wake history replay failed: ${JSON.stringify(decisions.filter(d => !d.ok || d.said !== 'woke fleet-refill'))}`);
    const wakeFires = withRegistry(r => (r.query('SELECT COUNT(*) AS n FROM graph_trigger_fires WHERE graph_id = ?').get('fleet-refill') as { n: number }).n) - baseline;
    if (wakeFires !== 21) return simWorldFailure(`wake history expected 21 fleet-refill fires, got ${wakeFires}`);
    // Enter the real placement door after all wake requests, in the very same universe.
    const launched: string[] = [];
    const placementPorts = { hosts: () => ['bad', 'good'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
      accountPin: () => ({ account: null, why: 'test' }), launch: (host: string) => { launched.push(host); return host === 'bad' ? { ok: false, detail: 'mkdir: No space left on device' } : { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
    const at = now + 22 * 60000;
    const deps: ConductorDeps = { now: new Date(at), dir, runId: 'sim-after-wakes', policy: loadFleetConductorPolicy(), ports: placementPorts };
    const placed = nodePlace(deps), ledger = readLedger(deps);
    const held = [...heldHosts(deps, ledger)], expired = [...heldHosts({ now: new Date(at + 20 * 60000) }, ledger)];
    ctx.recorder.event('stale-cells-511-replay', { metrics: METRICS, wakeFires, outcome: placed.outcome, launched, held, expired });
    if (placed.outcome !== 'placed' || launched.join(',') !== 'bad,good')
      return simWorldFailure(`C1 expected placement via bad,good after the wakes, got ${placed.outcome} ${launched}`);
    if (held.join(',') !== 'bad' || expired.length !== 0)
      return simWorldFailure(`C1 expected only bad held then self-expiry, got ${held}/${expired}`);
    if (ledger.goals.unrelated?.status !== 'placed') return simWorldFailure(`C1 unrelated goal not placed: ${ledger.goals.unrelated?.status}`);
    // The failing launch takes the launch-time hold path (graph-nodes.ts:3450 —
    // `launch: <infra pattern>`), unlike the autopsy path's `infra:` key.
    if (ledger.hostHoldCounts?.['launch: no space left on device'] !== 1)
      return simWorldFailure(`C1 signal not kept: ${JSON.stringify(ledger.hostHoldCounts)}`);
    match(readFileSync(join(dir, 'events.jsonl'), 'utf8'), /host-held/);
    return { ok: true };
  },
}];
