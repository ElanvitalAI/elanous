// HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612301934 — Stop «PR inventory below target» from holding the line
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { watchHealPolicy } from '../../../kit/director-catch/heal.js';
import { liveSurgery } from '../../../kit/director-catch/surgery-live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { heldHosts, loadFleetConductorPolicy, nodePlace, readLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { readTriggerDecl } from '../../../loops/trigger-declaration.js';
import { openTriggerRegistry, registerTrigger } from '../../../loops/trigger-registry.js';
import { readHolds, setHold, tickLand } from '../../../land-graph/land-graph.js';
import { LandWorld, ORG_SPLIT } from '../../land-graph-world.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const NOW = Date.parse('2026-12-30T19:34:45.339Z');
const HEAD = 'a'.repeat(40);
const HEAD_BAD = 'b'.repeat(40);
const BAD = 1067;
const REST = [2001, 2002] as const;

type CatchTickFn = typeof catchTick;

function buildUnrepairedModuleRoot(scratchRoot: string): string {
  mkdirSync(join(scratchRoot, 'src', 'kit', 'director-catch'), { recursive: true });
  for (const entry of readdirSync(REPO_ROOT)) {
    if (entry !== 'src') symlinkSync(join(REPO_ROOT, entry), join(scratchRoot, entry));
  }
  for (const entry of readdirSync(join(REPO_ROOT, 'src'))) {
    if (entry !== 'kit') symlinkSync(join(REPO_ROOT, 'src', entry), join(scratchRoot, 'src', entry));
  }
  for (const entry of readdirSync(join(REPO_ROOT, 'src', 'kit'))) {
    if (entry !== 'director-catch') symlinkSync(join(REPO_ROOT, 'src', 'kit', entry), join(scratchRoot, 'src', 'kit', entry));
  }
  for (const file of ['live.ts', 'surgery.ts', 'surgery-live.ts']) {
    writeFileSync(join(scratchRoot, 'src', 'kit', 'director-catch', file), readFileSync(join(REPO_ROOT, 'src', 'kit', 'director-catch', file), 'utf8'));
  }
  const healSrc = readFileSync(join(REPO_ROOT, 'src', 'kit', 'director-catch', 'heal.ts'), 'utf8');
  const healCut = 'const wakeHeld = e.line === \'PR inventory below target\' && firstStep?.startsWith(\'wake:\') && priorWakes >= p.urgent_after && !hasInventoryProgress(e.wakeEvidence, e.evidence);';
  if (!healSrc.includes(healCut) && !healSrc.includes('const wakeHeld = false;')) throw new Error('E1 unrepaired anchor missing in heal.ts');
  writeFileSync(join(scratchRoot, 'src', 'kit', 'director-catch', 'heal.ts'), healSrc.replace(healCut, 'const wakeHeld = false;'));

  const axesSrc = readFileSync(join(REPO_ROOT, 'src', 'kit', 'director-catch', 'axes.ts'), 'utf8');
  const axesCut = 'const held = triageHold !== undefined && triageHold.until > 0 && now < triageHold.until && !progressed;';
  if (!axesSrc.includes(axesCut) && !axesSrc.includes('const held = false;')) throw new Error('E1 unrepaired anchor missing in axes.ts');
  writeFileSync(join(scratchRoot, 'src', 'kit', 'director-catch', 'axes.ts'), axesSrc.replace(axesCut, 'const held = false;'));
  return join(scratchRoot, 'src', 'kit', 'director-catch', 'live.ts');
}

function setupReplayRoot(subRoot: string) {
  mkdirSync(join(subRoot, 'loop-agents/fleet-conductor'), { recursive: true });
  mkdirSync(join(subRoot, 'land-graph'), { recursive: true });
  const db = openTriggerRegistry(subRoot);
  try {
    for (const graph of ['pr-triage', 'landing-repair', 'land-graph', 'fleet-conductor']) {
      registerTrigger(db, readTriggerDecl(`graphs/triggers/${graph}.yaml`, REPO_ROOT), { now: new Date(NOW - 60_000) });
    }
  } finally {
    db.close();
  }
  const staleGoals: Record<string, GoalRow> = {};
  for (let i = 1; i <= 434; i++) {
    staleGoals[`s${i}`] = {
      id: `s${i}`, version: '0.4.34', kind: 'implement', world: 'ops', priority: 'P0',
      title: `s${i}`, done: '', route: 'goal', why: '', status: 'written', attempts: 0,
      at: new Date(NOW - 3 * 3600_000).toISOString(), triedHosts: [], goal: `stale ${i}`,
    };
  }
  writeJsonAtomic(join(subRoot, 'loop-agents/fleet-conductor/ledger.json'), { goals: staleGoals, batches: {}, pregates: {} });
  for (let i = 971; i < 1066; i++) {
    appendFileSync(join(subRoot, 'land-graph/pr-triage.jsonl'), JSON.stringify({ at: new Date(NOW).toISOString(), pr: i + 1, head: HEAD, state: 'readied' }) + '\n');
  }
}

function touchTicks(subRoot: string, atMs: number) {
  const iso = new Date(atMs).toISOString();
  for (const path of [
    'elan/organs/op/landing-audit.jsonl',
    'elan/organs/op/ceo-ticks.jsonl',
    'elan/organs/pipeline-council/ticks.jsonl',
    'elan/organs/capacity-council/ticks.jsonl',
    'stage-meter/last-tick.json',
    'loop-agents/steward-mail/last-tick.json',
    'loop-agents/heal/last-tick.json',
  ]) {
    writeJsonAtomic(join(subRoot, path), { at: iso });
    utimesSync(join(subRoot, path), new Date(atMs), new Date(atMs));
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEAL-FIX-PR-INVENTORY-BELOW-TARGET-2612301934',
    title: 'Stop «PR inventory below target» from holding the line',
    async run(ctx) {
      const root = ctx.universeRoot;
      const failures: string[] = [];
      const check = (label: string, actual: unknown, expected: unknown) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
        }
      };

      // 1066 open PRs: 873 idle >= 2h, 971 untriaged (95 sorted).
      const prs = Array.from({ length: 1066 }, (_, i) => ({
        number: i + 1,
        headRefOid: HEAD,
        updatedAt: new Date(NOW - (i < 873 ? 3 : 1) * 3600_000).toISOString(),
      }));

      const makeRunner = (subRoot: string, tickFn: CatchTickFn, opts: { finishTriage: boolean }) => {
        const policy = watchHealPolicy();
        const surgeryReal = liveSurgery(subRoot, policy, 'OP', () => 1);
        const wakeCalls: { graph: string; reason: string; at: number; res: true | string }[] = [];
        const runCatch = (atMs: number) => {
          touchTicks(subRoot, atMs);
          writeJsonAtomic(join(subRoot, 'loop-agents/fleet-conductor/candidates.json'), { at: new Date(atMs).toISOString(), capacity: { freeHosts: 2 } });
          writeJsonAtomic(join(subRoot, 'loop-agents/fleet-lead/last-tick.json'), { at: atMs, canary_pass_ratio: 1, canary_decided_open: true });
          writeJsonAtomic(join(subRoot, 'land-rail/main-status.json'), { checkedAt: new Date(atMs).toISOString(), head: HEAD, status: 'green' });
          const res = tickFn(subRoot, atMs, {
            decisions: [],
            hosts: () => ['minih', 'aws2'],
            snapshot: { at: atMs, count: 1066, prs },
            // After the first 2 cycles, Landing rate below target (0 lands/window) exercises whether the rest of the line can still wake land-graph.
            git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? HEAD : atMs < NOW + 2 * 33 * 60_000 ? '25' : '0' }),
            door: () => ({ rc: 0, out: '' }),
            surgery: {
              wake: (graph, reason, at) => {
                const r = surgeryReal.wake(graph, reason, at);
                wakeCalls.push({ graph, reason, at: at.getTime(), res: r });
                return r;
              },
              value: (key, to, until, why) => surgeryReal.value(key, to, until, why),
              repair: cell => cell.id,
            },
          });
          if (opts.finishTriage) {
            const db = openTriggerRegistry(subRoot);
            try {
              db.query("UPDATE graph_trigger_fires SET status = 'done' WHERE graph_id IN ('pr-triage', 'land-graph') AND status IN ('running', 'dispatched', 'retry-wait')").run();
            } finally {
              db.close();
            }
          }
          return res;
        };
        return { runCatch, wakeCalls };
      };

      // Repaired path: replay PR inventory below target connected to LandWorld + fleet-conductor in the same universe.
      const repairedRoot = join(root, 'repaired');
      setupReplayRoot(repairedRoot);
      const world = new LandWorld(ctx.seed, {}, 2, 'live');
      rmSync(world.stateRoot, { recursive: true, force: true });
      world.stateRoot = repairedRoot;
      world.orgPath = join(repairedRoot, 'federation.yaml');
      world.setOrg(ORG_SPLIT);
      world.clock = NOW;
      const failedPr = world.add({ number: BAD, head: HEAD_BAD, receiptHead: HEAD_BAD, focused: { pass: 8, fail: 2 } });
      world.add({ number: REST[0] });
      world.add({ number: REST[1] });

      const repaired = makeRunner(repairedRoot, catchTick, { finishTriage: true });
      const first = repaired.runCatch(NOW);
      // U1: Replay the observed readings of «PR inventory below target».
      check('U1 observed inventory readings', { open_prs: first.result.numbers.open_prs, idle_2h_prs: first.result.numbers.idle_2h_prs, new_untriaged_prs: first.result.numbers.new_untriaged_prs, active: first.result.active.includes('PR inventory below target:open-prs') }, { open_prs: 1066, idle_2h_prs: 873, new_untriaged_prs: 971, active: true });

      let lastTick = first;
      for (let cycle = 0; cycle < 31; cycle++) {
        const base = NOW + cycle * 33 * 60_000;
        if (cycle > 0) lastTick = repaired.runCatch(base);
        repaired.runCatch(base + 6 * 60_000);
        lastTick = repaired.runCatch(base + 12 * 60_000);
      }

      // Run LandWorld in the same repairedRoot while PR inventory below target is held without manual release.
      setHold(repairedRoot, BAD, 'pregate job failed on this head', 'JUD', new Date(NOW), [{ kind: 'until', at: new Date(NOW + 10 * 60_000).toISOString() }]);
      const landBeforeRecovery = await tickLand(world.deps());
      const badHeldOnly = Boolean(readHolds(repairedRoot)[String(BAD)]) && !readHolds(repairedRoot)[String(REST[0])] && !readHolds(repairedRoot)[String(REST[1])];
      world.clock = NOW + 10 * 60_000;
      await tickLand(world.deps());
      failedPr.focused = { pass: 10, fail: 0 };
      await tickLand(world.deps());
      await tickLand(world.deps());

      // Run fleet-conductor placement in the same repairedRoot with one failing host.
      const fcDir = join(repairedRoot, 'loop-agents/fleet-conductor');
      const goal: GoalRow = { id: 'B', version: '0.4.34', kind: 'implement', world: 'ops', priority: 'P0', title: 'B', done: '', route: 'goal', why: '', status: 'verified', attempts: 0, at: new Date(NOW).toISOString(), triedHosts: [], goal: 'unrelated work' };
      writeJsonAtomic(join(fcDir, 'ledger.json'), { goals: { B: goal }, batches: {}, pregates: {} });
      const launched: string[] = [];
      const fcDeps: ConductorDeps = {
        now: new Date(NOW),
        dir: fcDir,
        runId: 'sim-2612301934',
        policy: loadFleetConductorPolicy(),
        ports: {
          hosts: () => ['minih', 'aws2'],
          batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 7 }),
          accountPin: () => ({ account: null, why: 'test' }),
          launch: (host: string) => { launched.push(host); return host === 'minih' ? { ok: false, detail: 'mkdir: No space left on device' } : { ok: true, detail: 'ok' }; },
        } as unknown as ConductorPorts,
      };
      const place = nodePlace(fcDeps);
      const ledgerAfter = readLedger(fcDeps);
      const heldNow = [...heldHosts(fcDeps, ledgerAfter)];
      const heldLater = [...heldHosts({ now: new Date(NOW + 25 * 60_000) }, ledgerAfter)];

      const watchWakes = repaired.wakeCalls.filter(w => w.res === true && w.reason.includes('WATCH frees «PR inventory below target»')).map(w => w.graph);
      const landWakes = repaired.wakeCalls.filter(w => w.res === true && w.reason.includes('WATCH frees «Landing rate below target»')).map(w => w.graph);
      const repDb = openTriggerRegistry(repairedRoot);
      let axisWakes: string[] = [];
      let conductorWakes = 0;
      try {
        axisWakes = (repDb.query("SELECT graph_id FROM graph_trigger_fires WHERE reason = 'RECOVERY inventory breach' ORDER BY window").all() as { graph_id: string }[]).map(r => r.graph_id);
        conductorWakes = (repDb.query("SELECT COUNT(*) AS n FROM graph_trigger_fires WHERE graph_id = 'fleet-conductor' AND reason = 'DISPATCH stale cells'").get() as { n: number }).n;
      } finally {
        repDb.close();
      }
      const healAfter31 = readJson<{ episodes: Record<string, { line: string; status: string }>; cuts?: { cause: string; step: string }[] }>(join(repairedRoot, 'loop-agents/fed-auditor/catch/heal.json'));
      const cutsCount = (healAfter31?.cuts ?? []).filter(c => c.cause === 'PR inventory below target' && c.step === 'wake:pr-triage').length;

      // C1: After cause_window_h (24h), the wake hold expires automatically without manual release.
      repaired.runCatch(NOW + 25 * 3600_000);
      const watchWakesAfterExpiry = repaired.wakeCalls.filter(w => w.res === true && w.reason.includes('WATCH frees «PR inventory below target»')).map(w => w.graph);

      check('C1 rest of line continues while inventory below target is held without manual release', [watchWakes, axisWakes, cutsCount, lastTick.result.active.includes('PR inventory below target:open-prs'), Object.values(healAfter31?.episodes ?? {}).some(e => e.line === 'PR inventory below target' && (e.status === 'open' || e.status === 'escalated')), landWakes.length > 0, conductorWakes > 0, badHeldOnly, world.merges.get(REST[0]) === 1 && world.merges.get(REST[1]) === 1 && world.merges.get(BAD) === 1, world.violations.length, place.outcome, launched, heldNow, heldLater, watchWakesAfterExpiry.length, Boolean(landBeforeRecovery)], [['pr-triage', 'pr-triage'], ['pr-triage', 'pr-triage'], 2, true, true, true, true, true, true, 0, 'placed', ['minih', 'aws2'], ['minih'], [], 3, true]);

      // E1: Without the repair, repeated pr-triage wakes saturate wakes_at_once and stop the rest of the line.
      const scratchModRoot = join(root, 'unrepaired-mod');
      const unrepairedLivePath = buildUnrepairedModuleRoot(scratchModRoot);
      const unrepairedMod = (await import(unrepairedLivePath)) as { catchTick: CatchTickFn };
      const unrepairedRoot = join(root, 'unrepaired');
      setupReplayRoot(unrepairedRoot);
      const unrepaired = makeRunner(unrepairedRoot, unrepairedMod.catchTick, { finishTriage: false });
      for (let cycle = 0; cycle < 31; cycle++) {
        const base = NOW + cycle * 33 * 60_000;
        unrepaired.runCatch(base);
        unrepaired.runCatch(base + 6 * 60_000);
        unrepaired.runCatch(base + 12 * 60_000);
      }
      const repairedLandBlocked = repaired.wakeCalls.some(w => typeof w.res === 'string' && w.reason.includes('WATCH frees «Landing rate below target»'));
      const unrepairedAcceptedTriageWakes = unrepaired.wakeCalls.filter(w => w.res === true && w.reason.includes('WATCH frees «PR inventory below target»')).length;
      const unrepairedBlockedTriageWakes = unrepaired.wakeCalls.filter(w => typeof w.res === 'string' && w.reason.includes('WATCH frees «PR inventory below target»')).length;
      const unrepairedLandBlocked = unrepaired.wakeCalls.some(w => typeof w.res === 'string' && w.res.includes('woken loops have not finished') && w.reason.includes('WATCH frees «Landing rate below target»'));
      check('E1 without the repair pr-triage wakes saturate wakes_at_once and stop the rest of the line', [repairedLandBlocked, unrepairedAcceptedTriageWakes >= 2, unrepairedBlockedTriageWakes > 0, unrepairedLandBlocked], [false, true, true, true]);

      ctx.recorder.event('pr-inventory-below-target.2612301934', {
        watchWakes: watchWakes.length,
        axisWakes: axisWakes.length,
        landWakes: landWakes.length,
        conductorWakes,
        watchWakesAfterExpiry: watchWakesAfterExpiry.length,
        merges: [...world.merges],
        unrepairedBlockedTriageWakes,
        repairedLandBlocked,
        unrepairedLandBlocked,
      });

      if (failures.length) return simWorldFailure(failures.join(' · '));
      return { ok: true };
    },
  },
];
