// Replay the supplied inventory counts and wake history through WATCH and the trigger registry.
// The existing inventory scene supplies the real fleet placement and host-cooldown path.
import { appendFileSync, mkdirSync, readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { operate } from '../../../kit/director-catch/surgery.js';
import { writeJsonAtomic, readJson } from '../../../kit/homeostasis/ledger.js';
import { heldHosts, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger, requestFire } from '../../../loops/trigger-registry.js';
import { simWorldScenarios as placement } from './heal-fix-pr-inventory-below-target-2612222357.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const prInventoryScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612272233',
  title: 'Inventory warning leaves unrelated work moving',
  async run(ctx) {
    const prior = await placement[0]!.run(ctx);
    if (!prior.ok) return prior;
    const root = join(ctx.universeRoot, 'inventory-1519');
    const now = Date.parse('2026-12-27T22:33:00Z'), head = 'b'.repeat(40), date = new Date(now);
    const metrics = { open_prs: 1519, open_prs_decrease_per_h: null, idle_2h_prs: 1407, new_untriaged_prs: 1393,
      placed_per_30m: 54, outcome_fail_ratio_1h: 0.05, done_1h: 57, failed_1h: 3, canary_pass_ratio: 1,
      stale_owned_cells: 739, loop_windows_folded_30m: 41, canary_decided_open: 1 };
    for (const path of ['elan/organs/op/landing-audit.jsonl', 'elan/organs/op/ceo-ticks.jsonl', 'elan/organs/pipeline-council/ticks.jsonl', 'elan/organs/capacity-council/ticks.jsonl', 'stage-meter/last-tick.json', 'loop-agents/steward-mail/last-tick.json', 'loop-agents/heal/last-tick.json']) {
      writeJsonAtomic(join(root, path), { at: date.toISOString() }); utimesSync(join(root, path), date, date);
    }
    writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: date.toISOString(), head, status: 'green' });
    const db = openTriggerRegistry(root);
    try { for (const graph of ['pr-triage', 'landing-repair', 'land-graph']) registerTrigger(db, readTriggerDecl(`graphs/triggers/${graph}.yaml`, process.cwd()), { now: new Date(now - 60000) }); }
    finally { db.close(); }
    const prs = Array.from({ length: 1519 }, (_, i) => ({ number: i + 1, headRefOid: head, updatedAt: new Date(now - (i < 1407 ? 3 : 1) * 3600000).toISOString() }));
    const triage = join(root, 'land-graph/pr-triage.jsonl'); mkdirSync(join(root, 'land-graph'), { recursive: true });
    for (let i = 1; i <= 126; i++) appendFileSync(triage, JSON.stringify({ at: date.toISOString(), pr: i, head, state: 'readied' }) + '\n');
    const wake = (graph: string, reason: string, at: Date) => { const r = openTriggerRegistry(root); try { return requestFire(r, graph, at, reason) ? true as const : 'not requested'; } finally { r.close(); } };
    const ports = { wake, value: () => 'not asked', repair: (cell: { id: string }) => cell.id };
    const watch = catchTick(root, now, { decisions: [], hosts: () => ['minih', 'aws2'], snapshot: { at: now, count: 1519, prs },
      git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? head : '25' }), door: () => ({ rc: 0, out: '' }), surgery: ports });
    const n = watch.result.numbers;
    if (n.open_prs !== 1519 || n.open_prs_decrease_per_h !== null || n.idle_2h_prs !== 1407 || n.new_untriaged_prs !== 1393 || !watch.result.active.includes('PR inventory below target:open-prs'))
      return simWorldFailure(`U1 inventory readings: expected 1519/null/1407/1393 and active warning, got ${JSON.stringify(n)}`);
    const episode = readJson<{ episodes: Record<string, { line: string; evidence: string; status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'))?.episodes['PR inventory below target:open-prs'];
    if (episode?.status !== 'open' || !episode.evidence.includes('1519')) return simWorldFailure('U1 inventory diagnostic episode was not preserved');
    const history = ['landing-repair','landing-repair','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','landing-repair','landing-repair','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','land-graph','landing-repair','landing-repair','landing-repair','land-graph','land-graph','landing-repair'];
    const decisions = history.map((graph, i) => operate(ports, `wake:${graph}`, 'PR inventory below target', JSON.stringify(metrics), now + (i + 1) * 60000));
    const registry = openTriggerRegistry(root);
    let repairFires: number, landFires: number;
    try {
      repairFires = (registry.query('SELECT COUNT(*) AS n FROM graph_trigger_fires WHERE graph_id = ?').get('landing-repair') as { n: number }).n;
      landFires = (registry.query('SELECT COUNT(*) AS n FROM graph_trigger_fires WHERE graph_id = ?').get('land-graph') as { n: number }).n;
    } finally { registry.close(); }
    ctx.recorder.event('inventory-wake-history', { metrics, repairFires, landFires, failures: decisions.filter(x => !x.ok) });
    // WATCH wakes PR triage; the supplied history requests landing-repair 24 times.
    if (decisions.some(x => !x.ok) || repairFires !== 24 || landFires !== 8)
      return simWorldFailure(`wake history expected 24 repair and 8 land requests, got ${repairFires}/${landFires}: ${JSON.stringify(decisions.filter(x => !x.ok))}`);
    // Enter the real placement door after all wake requests, in the very same universe.
    const dir = join(root, 'loop-agents/fleet-conductor');
    const goal: GoalRow = { id: 'B', version: '0.4.31', kind: 'implement', world: 'ops', priority: 'P0', title: 'B', done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: date.toISOString(), triedHosts: [], goal: 'unrelated work' };
    writeJsonAtomic(join(dir, 'ledger.json'), { goals: { B: goal }, batches: {}, pregates: {} });
    const launched: string[] = [];
    const placementPorts = { hosts: () => ['minih', 'aws2'], batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
      accountPin: () => ({ account: null, why: 'test' }), launch: (host: string) => { launched.push(host); return host === 'minih' ? { ok: false, detail: 'mkdir: No space left on device' } : { ok: true, detail: 'ok' }; } } as unknown as ConductorPorts;
    const at = now + 33 * 60000;
    const deps: ConductorDeps = { now: new Date(at), dir, runId: 'sim-after-wakes', policy: loadFleetConductorPolicy(), ports: placementPorts };
    const placed = nodePlace(deps), ledger = readLedger(deps);
    const held = [...heldHosts(deps, ledger)], expired = [...heldHosts({ now: new Date(at + 20 * 60000) }, ledger)];
    ctx.recorder.event('placement-after-wakes', { outcome: placed.outcome, launched, held, expired });
    if (placed.outcome !== 'placed' || launched.join(',') !== 'minih,aws2')
      return simWorldFailure(`C1 expected placement via minih,aws2 after wakes, got ${placed.outcome} ${launched}`);
    if (held.join(',') !== 'minih' || expired.length !== 0)
      return simWorldFailure(`C1 expected only minih held, then expiry, got ${held}/${expired}`);
    return { ok: true };
  },
}];
// HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612272233 — replay «PR inventory below target»
// with the observed metrics and repeated pr-triage wakeups, proving
// only the failing PR or host is held under a timed limit and the rest of the line keeps moving.
import { prInventory, parsePrInventoryPolicy, type InventoryPr } from '../../../kit/pr-aging/inventory.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { simWorldScenarios as mainInventoryScenarios } from './heal-fix-pr-inventory-below-target-2612222357.js';
import type { TrainRunResult } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type QueueLine, type QueueStore, type ServeDeps } from '../../../land-graph/train/queue.js';

const NOW = Date.parse('2026-12-27T22:33:04.067Z');
const HEAD = 'a'.repeat(40);
const HEAD_BAD = 'b'.repeat(40);
const HEAD_OK_1 = 'c'.repeat(40);
const HEAD_OK_2 = 'd'.repeat(40);
const BAD = 1520;
const REST = [2001, 2002] as const;

const inventoryRows = (count: number, at: number): InventoryPr[] => Array.from({ length: count }, (_, i) => ({
  pr: i + 1, draft: false, headAt: { at: at - 60_000, source: 'updatedAt' }, createdAt: at - 60_000,
  redSteps: [], reviewFail: false, sameHeadRed: false,
} as unknown as InventoryPr));

function queueWorld(): { store: QueueStore; lines: () => QueueLine[]; takes: number[][] } {
  let current: QueueLine[] = [
    { pr: BAD, note: 'p0 head=bbbbbbbbbbbb' },
    { pr: REST[0], note: 'head=cccccccccccc' },
    { pr: REST[1], note: 'head=dddddddddddd' },
  ];
  const takes: number[][] = [];
  const store: QueueStore = {
    read: () => current.map(row => ({ ...row })),
    take: prs => { takes.push([...prs]); current = current.filter(row => !prs.includes(row.pr)); },
    requeue: rows => { current = [...rows.map(row => ({ ...row })), ...current]; },
  };
  return { store, lines: () => current, takes };
}

const car = (pr: number, head: string): Car => ({ pr, head, files: [`src/line/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `receipt-${pr}` });

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612272233',
    title: 'PR inventory below target keeps the line moving with scoped timed holds',
    async run(ctx) {
      const prResult = await prInventoryScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'pr-inventory') });
      if (!prResult.ok) return prResult;
      // Main registered this same ID to the earlier replay; keep its checks as well.
      const mainScenario = mainInventoryScenarios.find(scene => scene.id === 'HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612272233');
      if (!mainScenario) return simWorldFailure('main inventory replay is missing');
      const mainResult = await mainScenario.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'main-inventory') });
      if (!mainResult.ok) return mainResult;
      const root = ctx.universeRoot;
      const failures: string[] = [];
      const check = (label: string, actual: unknown, expected: unknown) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
        }
      };

      const touchTicks = (atMs: number) => {
        const date = new Date(atMs);
        for (const path of [
          'elan/organs/op/landing-audit.jsonl',
          'elan/organs/op/ceo-ticks.jsonl',
          'elan/organs/pipeline-council/ticks.jsonl',
          'elan/organs/capacity-council/ticks.jsonl',
          'stage-meter/last-tick.json',
          'loop-agents/steward-mail/last-tick.json',
          'loop-agents/heal/last-tick.json',
        ]) {
          writeJsonAtomic(join(root, path), { at: date.toISOString() });
          utimesSync(join(root, path), date, date);
        }
      };
      touchTicks(NOW);
      writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: new Date(NOW).toISOString(), head: HEAD, status: 'green' });
      mkdirSync(join(root, 'land-graph/train'), { recursive: true });
      writeJsonAtomic(join(root, 'land-graph/pr-triage.json'), { unanswered: 0, short_in_a_row: 0 });
      writeJsonAtomic(join(root, 'land-graph/train/asides.json'), { at: new Date(NOW).toISOString(), called: null, waiting: [] });
      appendFileSync(join(root, 'land-graph/train/train.jsonl'), JSON.stringify({ at: new Date(NOW).toISOString(), event: 'train.ok' }) + '\n');
      appendFileSync(join(root, 'land-graph/train/hq-lane.queue'), '');

      // U1: replay the exact observed metrics from HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612272233.
      const goals: Record<string, GoalRow> = {};
      for (let i = 0; i < 739; i++) {
        goals[`stale-${i}`] = { id: `stale-${i}`, version: '0.4.31', kind: 'implement', world: 'ops', priority: 'P1', title: `stale-${i}`, done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: new Date(NOW - 3 * 3600_000).toISOString(), triedHosts: [], goal: `stale-${i}` };
      }
      for (let i = 0; i < 57; i++) {
        goals[`done-${i}`] = { id: `done-${i}`, version: '0.4.31', kind: 'implement', world: 'ops', priority: 'P1', title: `done-${i}`, done: '', route: 'goal', why: '', status: 'done', attempts: 0, at: new Date(NOW - 60_000).toISOString(), triedHosts: [], goal: `done-${i}` };
      }
      for (let i = 0; i < 3; i++) {
        goals[`failed-${i}`] = { id: `failed-${i}`, version: '0.4.31', kind: 'implement', world: 'ops', priority: 'P1', title: `failed-${i}`, done: '', route: 'goal', why: '', status: 'failed', attempts: 0, at: new Date(NOW - 60_000).toISOString(), triedHosts: [], goal: `failed-${i}` };
      }
      const fcDir = join(root, 'loop-agents/fleet-conductor');
      mkdirSync(fcDir, { recursive: true });
      writeJsonAtomic(join(fcDir, 'ledger.json'), {
        goals,
        batches: { b: { at: new Date(NOW - 60_000).toISOString(), state: 'running', goals: Array.from({ length: 54 }, (_, i) => `placed-${i}`) } },
        pregates: {},
      });
      writeJsonAtomic(join(fcDir, 'candidates.json'), { at: new Date(NOW).toISOString(), capacity: { freeHosts: 2 } });
      writeJsonAtomic(join(root, 'loop-agents/fleet-lead/last-tick.json'), { at: NOW, canary_pass_ratio: 1, canary_decided_open: true });

      const registry = openTriggerRegistry(root);
      const insertFolded = registry.query("INSERT INTO graph_trigger_fires (graph_id, window, stage, status, attempt, error, updated_at) VALUES ('folded', ?, 'live', 'stale-skipped', 1, 'coalesced: cap-deferred', ?)");
      for (let i = 0; i < 41; i++) {
        const at = new Date(NOW - i * 1000).toISOString();
        insertFolded.run(at, at);
      }
      registry.close();

      // 1519 open PRs: 1407 idle >= 2h, 1393 untriaged (126 sorted).
      const prs = Array.from({ length: 1519 }, (_, i) => ({
        number: i + 1,
        headRefOid: HEAD,
        updatedAt: new Date(NOW - (i < 1407 ? 3 : 1) * 3600_000).toISOString(),
      }));
      for (let i = 1393; i < 1519; i++) {
        appendFileSync(join(root, 'land-graph/pr-triage.jsonl'), JSON.stringify({ at: new Date(NOW).toISOString(), pr: i + 1, head: HEAD, state: 'readied' }) + '\n');
      }

      const wakes: { graph: string; reason: string; at: number }[] = [];
      const runCatch = (atMs: number) => {
        touchTicks(atMs);
        writeJsonAtomic(join(fcDir, 'candidates.json'), { at: new Date(atMs).toISOString(), capacity: { freeHosts: 2 } });
        writeJsonAtomic(join(root, 'loop-agents/fleet-lead/last-tick.json'), { at: atMs, canary_pass_ratio: 1, canary_decided_open: true });
        writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: new Date(atMs).toISOString(), head: HEAD, status: 'green' });
        return catchTick(root, atMs, {
          decisions: [],
          hosts: () => ['minih', 'aws2'],
          snapshot: { at: atMs, count: 1519, prs },
          git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? HEAD : '25' }),
          door: () => ({ rc: 0, out: '' }),
          surgery: {
            wake: (graph, reason, at) => { wakes.push({ graph, reason, at: at.getTime() }); return true; },
            value: () => 'not asked',
            repair: cell => cell.id,
          },
        });
      };

      const first = runCatch(NOW);
      const n = first.result.numbers;
      check('U1 observed metrics', {
        open_prs: n.open_prs,
        open_prs_decrease_per_h: n.open_prs_decrease_per_h,
        idle_2h_prs: n.idle_2h_prs,
        new_untriaged_prs: n.new_untriaged_prs,
        placed_per_30m: n.placed_per_30m,
        outcome_fail_ratio_1h: n.outcome_fail_ratio_1h,
        done_1h: n.done_1h,
        failed_1h: n.failed_1h,
        canary_pass_ratio: n.canary_pass_ratio,
        stale_owned_cells: n.stale_owned_cells,
        loop_windows_folded_30m: n.loop_windows_folded_30m,
        canary_decided_open: n.canary_decided_open,
      }, {
        open_prs: 1519,
        open_prs_decrease_per_h: null,
        idle_2h_prs: 1407,
        new_untriaged_prs: 1393,
        placed_per_30m: 54,
        outcome_fail_ratio_1h: 0.05,
        done_1h: 57,
        failed_1h: 3,
        canary_pass_ratio: 1,
        stale_owned_cells: 739,
        loop_windows_folded_30m: 41,
        canary_decided_open: 1,
      });
      check('C1 initial PR inventory active', first.result.active.includes('PR inventory below target:open-prs'), true);

      // Drive the triage and owner-repair ladder across cycles (wait_min=5, again_min=20).
      runCatch(NOW + 6 * 60_000);   // rung 1: owner-repair
      runCatch(NOW + 12 * 60_000);  // rungs exhausted -> escalated
      runCatch(NOW + 33 * 60_000);  // again_min elapsed -> rung 0: wake:pr-triage
      const afterWakes = runCatch(NOW + 39 * 60_000); // rung 1: owner-repair
      const inventoryWakeGraphs = wakes
        .filter(w => w.reason.includes('WATCH frees «PR inventory below target»'))
        .map(w => w.graph);
      check('C1 repeated inventory wakeups go only to PR triage', inventoryWakeGraphs, ['pr-triage', 'pr-triage']);
      check('C1 signal stays observable across wakeups', afterWakes.result.active.includes('PR inventory below target:open-prs'), true);

      // C1: real land-graph ledger writer queues landing-repair for the failing PR head.
      appendLedger(root, { at: new Date(NOW).toISOString(), pr: BAD, head: HEAD_BAD, mode: 'live', event: 'refused', cls: 'merge-conflict', why: 'the failing pull request conflicts with main' } as never);
      const wake = readRepairWake(root);
      check('C1 repair-wake records failing PR', wake?.prs.map(row => [row.pr, row.head]), [[BAD, HEAD_BAD]]);

      // C1: production train intake holds only the failing PR with a timed limit; unrelated PRs land;
      // the timed hold expires automatically without manual release.
      const world = queueWorld();
      const policy = parseLandTrainPolicy(readFileSync('graphs/policies/land-train.yaml', 'utf8'));
      const timedPolicy: LandTrainPolicy = { ...policy, intake: { ...policy.intake, holdBackoffSec: 1, idleSec: 1, workers: 1, window: 3, runDeadlineSec: 0, stallSec: 0 } };
      let now = NOW;
      let resolveCount = 0;
      const events: Record<string, unknown>[] = [];
      const landed: number[] = [];
      const deps: ServeDeps = {
        queue: world.store,
        now: () => now,
        wait: async ms => { now += Math.max(ms, 1_001); },
        resolve: async prsToResolve => {
          resolveCount++;
          if (resolveCount === 1) {
            return {
              cars: [car(REST[0], HEAD_OK_1), car(REST[1], HEAD_OK_2)],
              skipped: [{ pr: BAD, why: 'pregate job failed on this head', hold: { head: HEAD_BAD } }],
            };
          }
          return { cars: prsToResolve.filter(pr => pr === BAD).map(pr => car(pr, HEAD_BAD)), skipped: [] };
        },
        runTrain: async cars => {
          landed.push(...cars.map(row => row.pr));
          return {
            status: 'done', path: [], runId: undefined,
            landed: cars.map(row => ({ pr: row.pr, head: row.head, train: 1 })),
            refused: [], culprits: [], sentBack: [], deferred: [], trains: [], human: [],
            adjustments: [], speculation: { started: 0, kept: 0, discarded: 0 }, kpis: {} as TrainRunResult['kpis'],
          } satisfies TrainRunResult;
        },
        ledger: event => events.push(event),
        stop: () => landed.includes(BAD),
      };
      await serveQueue(deps, timedPolicy);

      const parked = events.filter(row => row.event === 'train.parked' && row.pr === BAD);
      const unparked = events.filter(row => row.event === 'train.unpark' && row.pr === BAD);
      const holdUntil = typeof parked[0]?.until === 'string' ? Date.parse(parked[0].until) : NaN;
      check('C1 held only failing PR', [...new Set(parked.map(row => row.pr))], [BAD]);
      check('C1 timed hold expires automatically', [Number.isFinite(holdUntil), unparked.length > 0, now > NOW], [true, true, true]);
      check('C1 rest of train line lands without manual release', [REST.every(pr => landed.includes(pr)), landed.includes(BAD), world.lines().length, world.takes.some(prs => prs.includes(BAD))], [true, true, 0, true]);
      check('C1 no line-wide composition hold', events.some(row => row.event === 'train.composition-hold'), false);

      // C1: fleet placement holds only the failing host (minih) and keeps placing on aws2; host hold expires automatically.
      const goal: GoalRow = { id: 'A', version: '0.4.31', kind: 'implement', world: 'ops', priority: 'P0', title: 'A', done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: new Date(NOW).toISOString(), triedHosts: [], goal: 'goal A' };
      const placeDir = join(root, 'loop-agents/fleet-conductor-place');
      mkdirSync(placeDir, { recursive: true });
      writeJsonAtomic(join(placeDir, 'ledger.json'), { goals: { A: goal }, batches: {}, pregates: {} });
      const launched: string[] = [];
      const ports = {
        hosts: () => ['minih', 'aws2'],
        batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
        accountPin: () => ({ account: null, why: 'test' }),
        launch: (host: string) => { launched.push(host); return host === 'minih' ? { ok: false, detail: 'mkdir: No space left on device' } : { ok: true, detail: 'ok' }; },
      } as unknown as ConductorPorts;
      const cDeps: ConductorDeps = { now: new Date(NOW), dir: placeDir, runId: 'sim', policy: loadFleetConductorPolicy(), ports };
      const place = nodePlace(cDeps);
      const ledgerAfter = readLedger(cDeps);
      const heldAtNow = [...heldHosts(cDeps, ledgerAfter)];
      const heldAfterExpiry = [...heldHosts({ now: new Date(NOW + 20 * 60_000) }, ledgerAfter)];
      check('C1 placement continues on healthy host', [place.outcome, launched], ['placed', ['minih', 'aws2']]);
      check('C1 host hold scoped and auto-expires', [heldAtNow, heldAfterExpiry], [['minih'], []]);

      // U1: original failure signal remains observable after all holds expire.
      const inventoryPolicy = parsePrInventoryPolicy(readFileSync('graphs/policies/pr-aging.yaml', 'utf8'));
      const afterHoldExpiry = prInventory(inventoryRows(1519, now), inventoryPolicy, now);
      const postExpiryCatch = runCatch(NOW + 45 * 60_000);
      const heal = readJson<{ episodes: Record<string, { line: string; status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
      check('U1 signal remains observable after hold expiry', [
        afterHoldExpiry.open_pr_inventory,
        postExpiryCatch.result.active.includes('PR inventory below target:open-prs'),
        Object.values(heal?.episodes ?? {}).some(e => e.line === 'PR inventory below target' && (e.status === 'open' || e.status === 'escalated')),
      ], [1519, true, true]);

      ctx.recorder.event('pr-inventory-below-target.replay', {
        openPrs: afterHoldExpiry.open_pr_inventory,
        inventoryWakeGraphs,
        landed,
        heldPrs: [...new Set(parked.map(row => row.pr))],
        heldHosts: heldAtNow,
        heldHostsAfterExpiry: heldAfterExpiry,
      });

      if (failures.length) {
        return simWorldFailure(failures.join(' · '));
      }
      return { ok: true as const };
    },
  },
];
