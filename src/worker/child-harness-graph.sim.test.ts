// CHILD-HARNESS-RUNS-GRAPH sim pack (대표 12-04 01:08 «하니스 자식이 그래프 러너를 쓰게» · 01:09 «시뮬레이션으로 강화»).
// The REAL fleet door (createWorkerFleet ⊕ registry) ⊕ the REAL child-harness driver ⊕ the REPO worker-fleet policy, over a fake
// host (no real git, no real eln). Each fake child answers like `eln self implement --json` does: one JSON {stage, ok, runId,
// engine, graphRunId, prUrl} line, and writes its runGraph ledger (path) into the contract's state root.
//   G1 4 goals on a 16 GiB host → 3 at once · every capsule = ONE process on the self-implement door with a goal file (never
//      `agent`) · launch stamp fleet-child-harness · done/failed by the graph's terminal_status · node kinds from the ledger
//   G2 a capsule that crashes (no JSON) and one whose spawn throws (host gone) are their own envelopes — the batch goes on
//   G3 stop mid-run → one process only · blocked «stopped: …»
//   G4 the repo policy: graph is the default runtime · eln/eln-model stay on the agent loop · si-pipeline terminals
//   G5 CHILD-HARNESS-DONE-NEEDS-ARTIFACT (12-04 aws2: «done · scene GREEN» with no PR → capsule cleaned → result lost): a done
//      without its PR — graph terminal or agent end line — is blocked BEFORE cleanup and the worktree is kept for autopsy
// Expectations are literals — never built from the product's constants or render functions.
import { afterEach, expect, test } from 'bun:test';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createChildHarnessFleetDriver, worktreeDeliveryReason, type ChildHarnessHost } from './fleet-child-harness.js';
import { judgeGraphRunEnd, parseGraphRunEnd } from './child-harness-graph.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from './fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from './fleet-batch.js';
import { graphTerminalStatus, loadChildHarnessEngineSettings } from './child-harness-graph.js';
import { isOldDoorInternalCall } from '../self-dev/old-door.js';
import { resolveLaunchStamp } from '../harness/launch-stamp.js';
import { handTask, selectTaskComposition } from '../task-agent/task-hand.js';
import { oldFormText } from '../graph-v2/graph-document.js';
import { runRepair } from '../ux-sim/sim-world/supervisors/repair-no-ship-fixture.js';

const TREE = resolve(import.meta.dir, '..', '..');
const dirs: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

interface ChildScript {
  /** the JSON line the child prints (null = crash: prints nothing JSON) */
  readonly end: Record<string, unknown> | null;
  readonly exitCode?: number;
  /** ledger path the child's runGraph wrote */
  readonly path?: readonly string[];
  readonly ms?: number;
  readonly hold?: boolean;
  readonly throwOnStart?: boolean;
  /** agent engine: the `eln agent --json` reply this child prints */
  readonly agentReply?: string;
  /** the run this child writes to its ledgers WITHOUT printing an end (a supervisor re-walk · then the process dies) */
  readonly rewalk?: { readonly runId: string; readonly walks: readonly (readonly string[])[]; readonly prUrl: string };
}

function fakeHost(byGoal: Record<string, ChildScript>, prExists?: (ref: string) => boolean | null) {
  const starts: { argv: string[]; env: Record<string, string>; goal: string }[] = [];
  let live = 0; let peak = 0;
  const held: EventEmitter[] = [];
  const host: ChildHarnessHost = {
    git: (_cwd, args) => {
      // the worktree exists on disk between add and remove (cleanup keeps or removes it — G5 reads which)
      if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args.at(-2)!, { recursive: true });
      if (args[0] === 'worktree' && args[1] === 'remove') rmSync(args.at(-1)!, { recursive: true, force: true });
      return args[0] === 'rev-parse' ? 'base0\n' : '';
    },
    start(argv, _cwd, env) {
      const at = argv.indexOf('--feature-file');
      const brief = at >= 0 ? readFileSync(argv[at + 1]!, 'utf8') : argv.at(-1)!;
      // Match the fixture by its goal, ignoring the verification instructions appended by the fleet.
      const goal = brief.split('\n\n<!-- verify_how -->')[0]!.trim();
      const s = byGoal[goal];
      if (!s || s.throwOnStart) throw new Error(`spawn ENOENT (host offline) for ${goal}`);
      starts.push({ argv: [...argv], env: { ...env }, goal });
      live += 1; peak = Math.max(peak, live);
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean; pid?: number };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      const close = (code: number | null): void => { live -= 1; child.emit('close', code); };
      child.kill = () => { setTimeout(() => close(null), 1); return true; };
      queueMicrotask(() => child.emit('spawn'));
      if (s.hold) { held.push(child); return child as unknown as ChildProcess; }
      setTimeout(() => {
        if (s.rewalk) {
          const runs = join(env.ELANOUS_STATE_DIR!, 'run-ledger');
          mkdirSync(runs, { recursive: true });
          writeFileSync(join(runs, `${s.rewalk.runId}.jsonl`), [
            JSON.stringify({ runId: s.rewalk.runId, event: 'run-origin', data: { launch: { entrance: 'self-implement', actor: env.ELANOUS_LOOP_NAME, viaQueue: false } } }),
            JSON.stringify({ runId: s.rewalk.runId, event: 'pr', data: { prUrl: s.rewalk.prUrl } }),
          ].join('\n') + '\n');
          const dir = join(env.ELANOUS_STATE_DIR!, 'graph-runs', 'si-pipeline');
          mkdirSync(dir, { recursive: true });
          s.rewalk.walks.forEach((path, i) => {
            const walk = `si-${s.rewalk!.runId}${i === 0 ? '' : `-${i + 1}`}`;
            writeFileSync(join(dir, `${walk}.json`), JSON.stringify({ graphId: 'si-pipeline', runId: walk, status: 'done', path, nodes: [] }));
          });
        }
        if (s.path && s.end && typeof s.end.graphRunId === 'string') {
          const dir = join(env.ELANOUS_STATE_DIR!, 'graph-runs', 'si-pipeline');
          mkdirSync(dir, { recursive: true });
          writeFileSync(join(dir, `${s.end.graphRunId}.json`), JSON.stringify({ graphId: 'si-pipeline', runId: s.end.graphRunId, status: 'done', path: s.path, nodes: [] }));
        }
        child.stdout.emit('data', Buffer.from(s.agentReply !== undefined ? `${JSON.stringify({ sessionId: 'S1', reply: s.agentReply })}\n`
          : s.end ? `[self-implement] log line\n${JSON.stringify(s.end)}\n` : 'Error: boom\n'));
        close(s.exitCode ?? 0);
      }, s.ms ?? 3);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    ...(prExists ? { prExists: (ref: string) => prExists(ref) } : {}),
  };
  return { host, starts, peak: () => peak, held };
}

const HOST_16G = { hostname: 'sim-worker', totalRamMb: 16384, freeRamMb: 16384, cpus: 8, load1: 0 };
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 1));
const driverOf = (host: ChildHarnessHost) => createChildHarnessFleetDriver(host, {
  afterDone: null,
  env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_CAPSULE_SHIP: undefined },
});

test('G1 4 goals · 16 GiB → 3 at once · each capsule = one self-implement graph process · terminals judge done/failed · node kinds', async () => {
  const repo = tmp('chg-repo-');
  const fake = fakeHost({
    'add a log line': { end: { stage: 'pr-opened', ok: true, runId: 'r1', engine: 'graph', graphRunId: 'si-r1', prUrl: 'https://github.com/o/r/pull/1', prNumber: 1 },
      path: ['implement', 'gate', 'review', 'main-sync', 'regate', 'open-pr', 'pr-opened'], ms: 6 },
    'fix a typo': { end: { stage: 'gate-failed', ok: false, runId: 'r2', engine: 'graph', graphRunId: 'si-r2', detail: 'bun test red' },
      path: ['implement', 'gate', 'rework', 'gate', 'gate-failed'], ms: 4 },
    'rename a helper': { end: { stage: 'no-changes', ok: true, runId: 'r3', engine: 'graph' }, ms: 2 },
    'drop dead code': { end: { stage: 'merged', ok: true, runId: 'r4', engine: 'graph', graphRunId: 'si-r4', prUrl: 'https://github.com/o/r/pull/4' }, ms: 2 },
  });
  const store = new WorkerRegistryStore(':memory:', () => new Date('2026-12-04T01:30:00.000Z'));
  const fleet = createWorkerFleet({ store, drivers: [driverOf(fake.host)] });
  const r = await runFleetBatch({
    goals: [{ goal: 'add a log line' }, { goal: 'fix a typo' }, { goal: 'rename a helper' }, { goal: 'drop dead code' }],
    kind: 'child-harness', params: { repo }, owner: 'sim', fleet, host: HOST_16G, policy: loadFleetBatchPolicy(), sleep: tick,
  });
  store.close();

  expect(r.plan.slots.slots).toBe(3);
  expect(fake.peak()).toBe(3);
  // one process per capsule — the graph runs inside it (no continue turns)
  expect(fake.starts.length).toBe(4);
  for (const s of fake.starts) {
    const door = s.argv.indexOf('self');
    expect(s.argv.slice(door, door + 8)).toEqual(['self', 'implement', '--open-pr', '--json', '--base', 'elanous:default-branch', '--feature-file', s.argv[door + 7]!]);
    expect(s.argv[door + 7]!.endsWith('/goal.md')).toBe(true);
    expect(s.argv).not.toContain('agent');
    expect(s.argv[1]).toBe(join(TREE, 'bin', 'elanous.mjs'));
    expect(s.env.ELANOUS_HARNESS_ENTRANCE).toBe('fleet-child-harness');
    expect(s.env.ELANOUS_LOOP_NAME!.startsWith('fleet-capsule:')).toBe(true);
    expect(s.env.ELANOUS_HARNESS_POLICY).toBeUndefined();
    // the env stamp opens the internal self-implement door (no CLI flag) and the run ledger stamps the fleet-batch door, not the queue
    expect(isOldDoorInternalCall('self-implement', s.env, s.argv)).toBe(true);
    expect(resolveLaunchStamp({}, s.env)).toMatchObject({ entrance: 'fleet-batch', viaQueue: false });
  }
  expect(fake.starts.map((s) => s.goal).sort()).toEqual(['add a log line', 'drop dead code', 'fix a typo', 'rename a helper']);
  expect(r.envelopes.map((e) => [e.id, e.state])).toEqual([['g1', 'done'], ['g2', 'failed'], ['g3', 'done'], ['g4', 'done']]);
  expect(r.envelopes[0]!.summary).toBe('graph pr-opened · engine graph · run r1 · graph-run si-r1 · kinds agent 1 · gate 3 · git 2 · judge 1 · pr https://github.com/o/r/pull/1');
  expect(r.envelopes[1]!.summary).toBe('incomplete blocked · terminal gate-failed (failed) · turns 1 · session r2 · last reply: graph gate-failed · engine graph · run r2 · graph-run si-r2 · kinds agent 2 · gate 3 · bun test red');
  expect(r.envelopes[2]!.summary).toBe('graph no-changes · engine graph · run r3');
  expect(r.envelopes[3]!.summary).toBe('graph merged · engine graph · run r4 · graph-run si-r4 · pr https://github.com/o/r/pull/4');
  expect(r.worktreesLeft).toBe(0);
});

test('G2 a crashed child (no JSON) and a host that is gone at spawn are their own envelopes — the batch goes on', async () => {
  const repo = tmp('chg-repo-');
  const fake = fakeHost({
    'crashes': { end: null, exitCode: 1 },
    'host gone': { end: null, throwOnStart: true },
    'fine': { end: { stage: 'pr-opened', ok: true, runId: 'r9', engine: 'graph', prNumber: 9, prUrl: 'https://github.com/o/r/pull/9' } },
  });
  const store = new WorkerRegistryStore(':memory:', () => new Date('2026-12-04T01:30:00.000Z'));
  const fleet = createWorkerFleet({ store, drivers: [driverOf(fake.host)] });
  const r = await runFleetBatch({
    goals: [{ goal: 'crashes' }, { goal: 'host gone' }, { goal: 'fine' }],
    kind: 'child-harness', params: { repo }, owner: 'sim', fleet, host: HOST_16G, policy: loadFleetBatchPolicy(), sleep: tick,
  });
  store.close();
  expect(r.envelopes.map((e) => e.state)).toEqual(['failed', 'refused', 'done']);
  expect(r.envelopes[0]!.summary).toBe('incomplete blocked · graph run printed no terminal (exit 1) · turns 1 · session none · last reply: graph no-terminal · engine unknown · run none');
  expect(r.envelopes[1]!.summary).toContain('spawn ENOENT (host offline) for host gone');
  expect(r.envelopes[2]!.summary).toBe('graph pr-opened · engine graph · run r9 · pr https://github.com/o/r/pull/9');
});

test('G3 stop mid-run → the one process is signalled · no second process · blocked «stopped: …»', async () => {
  const repo = tmp('chg-repo-');
  const fake = fakeHost({ 'long goal': { end: null, hold: true } });
  const d = driverOf(fake.host);
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const s = await d.spawn({ goal: 'long goal', owner: 'sim', params: { repo } }, policy, () => {});
  await tick();
  expect(await d.stop!(s.ref, 'batch stopped')).toBe(`child harness ${s.ref} stopped: batch stopped`);
  expect(fake.starts.length).toBe(1);
  expect(d.end(s.ref)?.state).toBe('blocked');
  expect(d.end(s.ref)?.reason).toBe('stopped: batch stopped');
  await d.cleanup!(s.ref, policy);
});

test('G4 repo policy: graph is the default runtime · eln / eln-model stay on the agent loop · si-pipeline terminals', () => {
  const p = loadWorkerFleetPolicy().drivers['child-harness']!;
  expect(p.defaultRuntime).toBe('graph');
  expect(p.runtimes.graph).toEqual(['eln', 'self', 'implement', '--open-pr', '--json', '--base', 'elanous:default-branch', '--feature-file', '{goal_file}']);
  const e = loadChildHarnessEngineSettings(join(TREE, 'graphs', 'policies', 'worker-fleet.yaml'));
  expect(e).toMatchObject({
    engines: { graph: 'graph', eln: 'agent', 'eln-model': 'agent', 'work-graph': 'graph' },
    graph: 'graphs/units/si-pipeline/si-pipeline.yaml',
    entrance: 'fleet-child-harness',
    goalFile: 'goal.md',
    doneArtifact: { graph: { 'pr-opened': 'pr', 'merge-ready': 'pr', merged: 'pr' }, agent: 'pr', runtime: { 'work-graph': 'envelope' } },
    deliverableRuntime: { code: 'graph', document: 'work-graph', data: 'work-graph', media: 'work-graph' },
  });
  const t = graphTerminalStatus('graphs/units/si-pipeline/si-pipeline.yaml', TREE);
  expect(Object.entries(t).filter(([, v]) => v === 'done').map(([k]) => k)).toEqual(['merged', 'merge-ready', 'pr-opened', 'worktree-completed', 'no-changes']);
  expect(t['gate-failed']).toBe('failed');
  expect(t['review-blocked']).toBe('failed');
});

test('the default work composition refuses an unresolved unit before launching', async () => {
  const root = tmp('chg-composition-');
  const completion = 'watch-brief';
  const selected = selectTaskComposition(completion);
  expect(selected).toMatchObject({ launcher: 'graph-run', unitsResolved: true });
  if (!selected.composition) throw new Error('Missing default watch-brief composition');

  const path = join(root, selected.composition.file);
  const shipped = join(TREE, selected.composition.file);
  const source = oldFormText(readFileSync(shipped, 'utf8'), shipped);
  expect(source).toContain('call: verb-watch@1');
  const unresolved = 'verb-pregate-missing@1';
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source.replace('call: verb-watch@1', `call: ${unresolved}`));

  expect(selectTaskComposition(completion, root)).toMatchObject({
    launcher: 'graph-run', unitsResolved: false, missingUnits: [unresolved],
  });

  let launches = 0;
  await expect(handTask({
    text: 'Collect a watch brief.',
    completion,
    live: true,
    compositionRoot: root,
    statePath: join(root, 'tasks.json'),
    graphRunner: async () => {
      launches += 1;
      throw new Error('Unexpected graph launch');
    },
  })).rejects.toThrow(unresolved);
  expect(launches).toBe(0);
});

test('G5 done needs its artifact: no PR / PR not found → blocked + worktree kept · PR that exists → done + removed', async () => {
  const repo = tmp('chg-repo-');
  const fake = fakeHost({
    'graph says pr-opened but no pr': { end: { stage: 'pr-opened', ok: true, runId: 'r5', engine: 'graph' } },
    'agent says done, names no pr': { end: null, agentReply: 'scene GREEN · test 1/0\nCHILD_HARNESS_END done scene GREEN' },
    'agent names a pr that does not exist': { end: null, agentReply: 'sha 0123456789abcdef receipt /sim/receipt.json\nCHILD_HARNESS_END done opened #41999' },
    'agent names a pr that exists': { end: null, agentReply: 'sha 0123456789abcdef receipt /sim/receipt.json\nCHILD_HARNESS_END done https://github.com/o/r/pull/42100' },
  }, (ref) => ref === '42100');
  const d = driverOf(fake.host);
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const run = async (goal: string, runtime?: string) => {
    const s = await d.spawn({ goal, owner: 'sim', params: { repo, ...(runtime ? { runtime } : {}) } }, policy, () => {});
    const clean = await d.cleanup!(s.ref, policy);
    return { end: d.end(s.ref), removed: clean.removed.length, kept: (clean.kept ?? []).length };
  };
  const g = await run('graph says pr-opened but no pr');
  expect([g.end?.state, g.end?.reason, g.removed, g.kept]).toEqual(['blocked', 'done without artifact: no PR named (terminal pr-opened (done))', 0, 1]);
  const a1 = await run('agent says done, names no pr', 'eln');
  expect([a1.end?.state, a1.end?.reason, a1.removed, a1.kept]).toEqual(['blocked', 'done without artifact: no PR named (scene GREEN)', 0, 1]);
  const a2 = await run('agent names a pr that does not exist', 'eln');
  expect([a2.end?.state, a2.end?.reason]).toEqual(['blocked', 'done without artifact: PR 41999 not found (opened #41999)']);
  const a3 = await run('agent names a pr that exists', 'eln');
  expect([a3.end?.state, a3.end?.reason, a3.removed, a3.kept]).toEqual(['done', 'https://github.com/o/r/pull/42100 · PR 42100', 1, 0]);
});

test('G7 the capsule follows its run\'s LATEST walk: no printed end, a supervisor re-walk opened the PR → envelope names run · walk -2 · PR · done', async () => {
  const repo = tmp('chg-repo-');
  const fake = fakeHost({
    'rewalked goal': { end: null, exitCode: 1, rewalk: { runId: 'run-r7', prUrl: 'https://github.com/o/r/pull/42432',
      walks: [['implement', 'aborted'], ['implement', 'gate', 'review', 'main-sync', 'open-pr', 'pr-opened']] } },
  }, (ref) => ref === '42432');
  const store = new WorkerRegistryStore(':memory:', () => new Date('2026-12-04T04:40:00.000Z'));
  const fleet = createWorkerFleet({ store, drivers: [driverOf(fake.host)] });
  const r = await runFleetBatch({ goals: [{ goal: 'rewalked goal' }], kind: 'child-harness', params: { repo }, owner: 'sim', fleet,
    host: HOST_16G, policy: loadFleetBatchPolicy(), sleep: tick });
  store.close();
  expect(r.envelopes[0]!.state).toBe('done');
  expect(r.envelopes[0]!.summary).toBe('graph pr-opened · engine graph · run run-r7 · graph-run si-run-r7-2 · kinds agent 1 · gate 2 · git 2 · judge 1 · pr https://github.com/o/r/pull/42432');
});

test('fleet HQ selection carries its reason to the worktree report', async () => {
  const repo = tmp('chg-hq-');
  const fake = fakeHost({ 'HQ goal': { end: { stage: 'worktree-completed', ok: true, runId: 'hq-run', engine: 'graph', detail: 'worktree-only completion: PR creation skipped' } } });
  const driver = createChildHarnessFleetDriver(fake.host, { afterDone: null, env: { ELANOUS_CAPSULE_SHIP: 'hq' }, bodyWrap: false, spotCheckpointPolicy: null });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
  const s = await driver.spawn({ goal: 'HQ goal', owner: 'sim', params: { repo } }, policy, () => {});
  await driver.cleanup!(s.ref, policy);
  expect(fake.starts[0]!.argv).toContain('--no-open-pr');
  const reply = driver.end(s.ref)!.reply;
  expect(reply).toContain('worktree-only completion: PR creation skipped');
  expect(reply).toContain('delivery path: local handoff to HQ is next; HQ shipment and PR creation await');
  expect(reply).not.toContain('HQ shipped');
});

test('worktree delivery selection explains the next step without claiming delivery', () => {
  const runtimes = loadWorkerFleetPolicy().drivers['child-harness']!.runtimes;
  const end = parseGraphRunEnd(JSON.stringify({ stage: 'worktree-completed', ok: true, runId: 'r', engine: 'graph', detail: 'worktree-only completion: PR creation skipped' }));
  const report = (argv: readonly string[], repair: boolean, ship: boolean, selfChecked: boolean) =>
    judgeGraphRunEnd({ ...end, worktreeDelivery: worktreeDeliveryReason(argv, { repair, ship, selfChecked }) }, 0, { 'worktree-completed': 'done' }, null).reply;
  const repair = report(runtimes['graph-repair']!, true, false, false);
  expect(repair).toContain('existing PR');
  expect(repair).toContain('push');
  const hq = report(runtimes['graph-ship']!, false, true, true);
  expect(hq).toContain('HQ');
  expect(hq).toContain('local handoff');
  expect(hq).toContain('await');
  expect(hq).not.toContain('shipped');
  const repairHq = report(runtimes['graph-repair']!, true, true, false);
  expect(repairHq).toContain('existing PR');
  expect(repairHq).toContain('HQ');
  const checked = report(runtimes.graph!.map(a => a === '--open-pr' ? '--no-open-pr' : a), false, false, true);
  expect(checked).toContain('self-check');
  expect(checked).toContain('outer walk');
  expect(checked).toContain('PR creation skipped');
  expect(report(runtimes.graph!, false, false, false)).not.toContain('delivery path:');
});

test('worktree explanation survives an empty repair shipment without inventing a cause', async () => {
  const root = tmp('graph-explanation-');
  const explained = await runRepair(root, 'explained');
  expect(explained.state).toBe('blocked');
  expect(explained.reason).toContain('nothing to ship');
  expect(explained.reply).toContain('The violet lantern was already aligned.');
  const explainedSummary = explained.summary;
  expect(explainedSummary).toContain('incomplete blocked');
  expect(explainedSummary).toContain('nothing to ship');
  expect(explainedSummary).toContain('The violet lantern was already aligned.');
  expect(explainedSummary).toContain('The checkout produced no new artifact.');
  const unavailable = await runRepair(root, 'unavailable');
  expect(unavailable.state).toBe('blocked');
  expect(unavailable.reason).toBe('nothing to ship');
  expect(unavailable.reply).not.toContain('implementation explanation:');
  const unavailableSummary = unavailable.summary;
  expect(unavailableSummary).toContain('incomplete blocked');
  expect(unavailableSummary).toContain('nothing to ship');
  expect(unavailableSummary).not.toContain('implementation explanation:');
});
