import { execFileSync, spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { capsuleBranchProbeAnswer, capsuleBranchProbeScript } from '../../../kit/fleet-conductor/capsule-branch-probe.js';
import { shellQuote } from '../../../kit/fleet-conductor/index.js';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { gitIn } from '../fleet/GOAL-CHILD-BLOCKED-ASKED-ONCE-PROOF.js';
import { CODE_RECEIPT } from '../../../worker/code-deliverable.js';
import { resolveBatchGoalBody, runFleetBatch } from '../../../worker/fleet-batch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, nodePlace, readLedger, type ConductorDeps, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { submitFailure, recordFailure, sweepFailures } from '../../../kit/failure-inbox/index.js';
import { preflightBatchPlacement } from '../../../worker/fleet-batch-preflight.js';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch-capacity.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Execute the conductor's actual goal with the real child-harness driver; only its external brain is synthetic.
async function executeBody(root: string, id: string, goal: string) {
  const repo = join(root, 'repo'), origin = join(root, 'origin.git');
  mkdirSync(repo, { recursive: true }); mkdirSync(origin);
  gitIn(origin)('init', '--bare');
  const git = gitIn(repo);
  git('init', '-b', 'main');
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src/sum.js'), 'export const sum = (a, b) => a - b;\n');
  writeFileSync(join(repo, 'src/sum.test.ts'), "import { test, expect } from 'bun:test'; import { sum } from './sum.js'; test('adds', () => expect(sum(3, 2)).toBe(5));\n");
  git('add', '-A'); git('commit', '-m', 'base'); git('remote', 'add', 'origin', origin); git('push', 'origin', 'main');
  const before = Bun.spawnSync([process.execPath, 'test', 'src/sum.test.ts'], { cwd: repo });
  const body = resolveBatchGoalBody({ verb: 'make', deliverable: 'code' }, { verbs: ['make'], completions: [], codeCompletions: [], deliverableCompletion: {}, deliverables: { code: false } });
  if (!body.ok) throw Error('no code body');
  const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'one', repo, universe: 'test' }), stateRoot: join(root, 'state'), configDir: join(root, 'state') }, loadElanWorkdirPolicy());
  let turns = 0, sawGoal = false, after: number | null = null;
  const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, start(argv, cwd, env) {
    const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
    setTimeout(() => {
      try {
        turns++; sawGoal ||= argv.join(' ').includes('Synthetic check failed');
        const g = gitIn(cwd), base = g('rev-parse', 'HEAD');
        writeFileSync(join(cwd, 'src/sum.js'), 'export const sum = (a, b) => a + b;\n');
        g('add', 'src/sum.js'); g('commit', '-m', 'repair sum');
        const head = g('rev-parse', 'HEAD');
        after = Bun.spawnSync([process.execPath, 'test', 'src/sum.test.ts'], { cwd }).exitCode;
        writeFileSync(join(env.ELANOUS_ELAN_ARTIFACTS!, CODE_RECEIPT), JSON.stringify({ kind: 'CODE', branch: 'sim/repair', base, head, files: ['src/sum.js'], tests: { head, command: 'bun test src/sum.test.ts', exitCode: 0, receipt: 'synthetic brain report' } }));
        child.stdout.emit('data', Buffer.from(JSON.stringify({ sessionId: 'sim', reply: 'CHILD_HARNESS_END done repair' }) + '\n'));
        child.emit('close', 0);
      } catch (error) { child.stderr.emit('data', Buffer.from(String(error))); child.emit('close', 1); }
    }, 0);
    return child as unknown as ChildProcess;
  } }, { afterDone: null, salvagePushPolicy: null, shipToHqPolicy: null, continueSettings: { maxContinues: 0, perTurnWallMs: 900_000 } });
  const store = new WorkerRegistryStore(':memory:');
  try {
    const fleet = createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] });
    const batch = await runFleetBatch({ goals: [{ id, goal }], kind: 'child-harness', owner: 'sim', fleet,
      params: { repo, base: git('rev-parse', 'HEAD'), workdir, ...body.params },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, spotHost: () => false,
      host: { hostname: 'sim-host', cpus: 16, load1: 0, totalRamMb: 65536, freeRamMb: 65536 }, sleep: () => Bun.sleep(10) });
    return { before: before.exitCode, after, turns, sawGoal, ok: batch.envelopes[0]?.state === 'done', batch };
  } finally { store.close(); }
}

const id = 'FU-MAIN-LIGHT-BODY';
const repairKey = '0123456789abcdef01234567';

// Real placement, harvest, ship round, Git and repair publisher. Only the worker and PR API are faked.
async function shipRepair(root: string, body: 'capsule' | 'mission' | 'unknown', spot = false) {
  const work = join(root, `ship-${body}${spot ? '-spot' : ''}`), origin = join(work, 'origin.git'), worker = join(work, 'worker'), hq = join(work, 'hq'), dir = join(work, 'loop-agents', 'fleet-conductor'), ssh = join(work, 'ssh');
  for (const path of [origin, worker, dir]) mkdirSync(path, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(origin, 'init', '-q', '--bare', '-b', 'main'); git(worker, 'init', '-q', '-b', 'main');
  writeFileSync(join(worker, 'work.txt'), 'base\n'); git(worker, 'add', '.'); git(worker, 'commit', '-qm', 'base');
  git(worker, 'remote', 'add', 'origin', origin); git(worker, 'push', '-q', 'origin', 'main'); git(work, 'clone', '-q', origin, hq);
  git(worker, 'checkout', '-qb', 'fleet/source'); writeFileSync(join(worker, 'work.txt'), `${body}\n`); git(worker, 'add', '.'); git(worker, 'commit', '-qm', 'repair');
  const head = git(worker, 'rev-parse', 'HEAD');
  if (body === 'mission') writeFileSync(join(worker, '.git/hooks/reference-transaction'), '#!/bin/sh\nif [ "$1" = prepared ]; then while read old new ref; do case "$ref" in refs/heads/fleet/capsule-probe-*) exit 1;; esac; done; fi\nexit 0\n', { mode: 0o700 });
  writeFileSync(ssh, '#!/bin/sh\nfor arg do last=$arg; done\nexec sh -c "$last"\n', { mode: 0o700 });
  const now = new Date('2026-12-24T00:01:00Z'), p = loadFleetConductorPolicy();
  const policy = { ...p, placement: { ...p.placement, remoteRepo: worker, hostBatchesMax: 100, hostCoresPerBatch: 1 }, ship: { ...p.ship, gitSsh: ssh }, yield: { ...p.yield, explorationShare: 0, subagentShare: 0, forcedCapsule: true } };
  const failure = 'src/example.test.ts > broken';
  recordFailure(failure, { kind: 'test', ref: failure, goalId: id, by: 'LAND', repairKey }, work, +now);
  await sweepFailures(work, +now, { brain: async () => 'P0 medium STRUCTURAL', register: () => {}, mainGit: () => ({ status: 1, stdout: '', stderr: 'simulated main unavailable' }) });
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { 'main-red': 'capsule' }, spot: {} }, limited: {} }));
  const launches: string[] = [], prs: { branch: string; body: string; head: string }[] = [];
  let finished = false;
  const summary = `Fixed.\nCAPSULE_SHIP ${id} branch=fleet/source head=${head}`;
  const gh = ((args: readonly string[]) => {
    if (args[0] === 'api') return { ok: true, stdout: Buffer.from(''), stderr: Buffer.from('') };
    if (args[0] === 'pr' && args[1] === 'create') {
      const branch = args[args.indexOf('--head') + 1]!, text = args[args.indexOf('--body') + 1]!;
      prs.push({ branch, body: text, head: git(origin, 'rev-parse', `refs/heads/${branch}`) });
      return { ok: true, stdout: Buffer.from('https://example.invalid/pull/77'), stderr: Buffer.from('') };
    }
    throw Error(`Unexpected PR request: ${args.join(' ')}`);
  }) as unknown as NonNullable<Parameters<typeof liveShipToHq>[3]>;
  const d = { dir, now, runId: 'sim', policy, ports: {
    hosts: () => [body === 'capsule' ? 'capsule-ready-host' : 'mission-only-host'], preemptible: () => spot, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'sim' }), prView: () => null,
    resourceRoom: () => ({ cap: 8, left: 8, slots: 8 }),
    capsuleBranchReady: () => {
      if (body === 'unknown') return null;
      const r = spawnSync('sh', ['-c', capsuleBranchProbeScript(shellQuote(worker))], { encoding: 'utf8', timeout: 10_000 });
      return capsuleBranchProbeAnswer(r.status, r.stdout);
    },
    mail: () => true, boardSet: () => true, openRepairs: () => [], githubLogin: () => false, missionAvailable: () => ({ door: 'native', why: 'sim' }), cellBodies: () => new Map(), crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [],
    readBatch: () => finished ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary }] }) : null,
    readMission: () => finished ? { status: 'done', id: 'm1', summary } : { status: 'running', id: 'm1' },
    launch: () => { launches.push('capsule'); return { ok: true, detail: 'started' }; }, launchMission: () => { launches.push('mission'); return { ok: true, id: 'm1' }; },
    shipToHq: (input: Parameters<typeof liveShipToHq>[0]) => liveShipToHq(input, policy, hq, gh),
  } } as unknown as ConductorDeps;
  nodePlace(d); finished = true; nodeHarvest(d); const shipment = await nodeShipRound(d);
  return { launches, prs, shipment, goal: readLedger(d).goals[id], head };
}
const branchScenario: readonly SimWorldScenario[] = [{
  id: 'MAIN-REPAIR-LIGHT-BODY', title: 'Main repair starts in the lightest ready body',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'fleet', 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-24T00:01:00Z'), policy = loadFleetConductorPolicy();
    const root = join(ctx.universeRoot, 'fleet');
    const failure = 'src/example.test.ts > broken';
    recordFailure(failure, { kind: 'test', ref: failure, goalId: id, by: 'LAND', repairKey }, root, +now);
    await sweepFailures(root, +now, { brain: async () => 'P0 medium STRUCTURAL', register: () => {}, mainGit: () => ({ status: 1, stdout: '', stderr: 'simulated main unavailable' }) });
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { 'main-red': 'capsule' }, spot: {} }, limited: {} }));
    const launches: string[] = [];
    let output: string | null = null;
    const d = { dir, now, runId: 'sim', policy: { ...policy, placement: { ...policy.placement, hostBatchesMax: 100, hostCoresPerBatch: 1 }, yield: { ...policy.yield, explorationShare: 0, subagentShare: 0, forcedCapsule: true } }, ports: {
      hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), accountPin: () => ({ account: null, why: 'sim' }), prView: () => null,
      mail: () => true, openRepairs: () => [], missionAvailable: () => ({ door: 'native', why: 'sim' }), cellBodies: () => new Map(), crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [],
      readBatch: () => output, readMission: () => ({ status: 'running', id: 'm1' }),
      launch: () => { launches.push('capsule'); return { ok: true, detail: 'started' }; }, launchMission: () => { launches.push('mission'); return { ok: true, id: 'm1' }; },
    } } as unknown as ConductorDeps;
    const result = nodePlace(d); const state = readLedger(d);
    ctx.recorder.event('main-repair-first-body', { result, launches, goal: state.goals[id] });
    if (JSON.stringify({ launches, kind: state.goals[id]?.kind, repairKey: state.goals[id]?.repairKey, body: state.batches[state.goals[id]?.batch ?? '']?.executionPath, state: state.batches[state.goals[id]?.batch ?? '']?.state }) !== '{"launches":["capsule"],"kind":"main-red","repairKey":"0123456789abcdef01234567","body":"capsule","state":"placed"}') return simWorldFailure('failure inbox must launch and persist a real capsule repair, not a shadow decision', JSON.stringify({ result, launches, goal: state.goals[id], batches: state.batches }));
    output = JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'test failure — capsule boundary: no envelope written — terminal aborted' }] });
    nodeHarvest(d); nodeAutopsy(d); output = null;
    const next = { ...d, now: new Date(+now + 60_000) };
    const second = nodePlace(next);
    const after = readLedger(next).goals[id];
    if (JSON.stringify(launches) !== '["capsule","mission"]') return simWorldFailure('failed main repair should move to mission', JSON.stringify({ second, launches, after }));
    const shippedEvidence: { launches: string[]; branch: string | undefined; marker: boolean; key: string | undefined }[] = [];
    for (const body of ['capsule', 'mission'] as const) {
      const shipped = await shipRepair(ctx.universeRoot, body);
      shippedEvidence.push({ launches: shipped.launches, branch: shipped.prs[0]?.branch, marker: shipped.prs[0]?.body.split('\n').includes('<!-- main-repair:0123456789abcdef01234567 -->') ?? false, key: shipped.goal?.repairKey });
      ctx.recorder.event('main-repair-shipped', { body, shipped });
      if (JSON.stringify(shipped.launches) !== JSON.stringify([body])) return simWorldFailure('repair did not launch in expected body', JSON.stringify(shipped));
      if (shipped.prs.length !== 1 || shipped.prs[0]!.branch !== 'fleet/main-red-0123456789abcdef01234567-1' || !shipped.prs[0]!.body.split('\n').includes('<!-- main-repair:0123456789abcdef01234567 -->') || shipped.prs[0]!.head !== shipped.head || shipped.goal?.repairKey !== '0123456789abcdef01234567') return simWorldFailure('repair PR is missing its key or branch marker', JSON.stringify(shipped));
    }
    if (JSON.stringify({ promotion: launches, shipped: shippedEvidence }) !== '{"promotion":["capsule","mission"],"shipped":[{"launches":["capsule"],"branch":"fleet/main-red-0123456789abcdef01234567-1","marker":true,"key":"0123456789abcdef01234567"},{"launches":["mission"],"branch":"fleet/main-red-0123456789abcdef01234567-1","marker":true,"key":"0123456789abcdef01234567"}]}') return simWorldFailure('main repair body, promotion, and markers must agree', JSON.stringify({ launches, shippedEvidence }));
    const spot = await shipRepair(ctx.universeRoot, 'capsule', true);
    if (JSON.stringify(spot.launches) !== '["capsule"]' || spot.prs[0]?.branch !== 'fleet/main-red-0123456789abcdef01234567-1' || !spot.prs[0]?.body.split('\n').includes('<!-- main-repair:0123456789abcdef01234567 -->')) return simWorldFailure('capsule-ready spot must launch and mark a main repair', JSON.stringify(spot));
    const unknown = await shipRepair(ctx.universeRoot, 'unknown');
    if (JSON.stringify(unknown.launches) !== '[]' || unknown.prs.length !== 0) return simWorldFailure('unread capsule branch capability must not become a mission', JSON.stringify(unknown));
    return { ok: true };
  },
}];

// Real conductor harvest and publication; only the remote host and GitHub are local fakes.
async function published(root: string, original: ConductorDeps, snapshot: ReturnType<typeof readLedger>, id: string) {
  const worker = join(root, 'host', 'fleet-repo'), origin = join(root, 'origin.git'), hq = join(root, 'hq'), dir = join(root, 'conductor');
  for (const p of [worker, origin, dir]) mkdirSync(p, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' } }).trim();
  git(worker, 'init', '-q', '-b', 'main');
  git(worker, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(origin, 'init', '-q', '--bare', '-b', 'main');
  git(origin, 'fetch', '-q', worker, 'refs/heads/main:refs/heads/main');
  git(root, 'clone', '-q', origin, hq);
  git(worker, 'checkout', '-q', '-b', 'fleet/sim-result');
  writeFileSync(join(worker, 'fix.txt'), 'fixed\n');
  git(worker, 'add', 'fix.txt');
  git(worker, 'commit', '-q', '-m', 'fix');
  const ssh = join(root, 'ssh');
  writeFileSync(ssh, `#!/bin/sh\nwhile [ $# -gt 1 ]; do shift; done\ncd '${join(root, 'host').replace(/'/g, "'\\''")}' && eval "$1"\n`);
  chmodSync(ssh, 0o755);
  const policy = { ...original.policy, placement: { ...original.policy.placement, remoteRepo: '~/fleet-repo' }, ship: { ...original.policy.ship, gitSsh: ssh, labels: [] } };
  const prs: { branch: string; body: string }[] = [];
  const gh = ((args: string[]) => {
    if (args[0] === 'api') return { ok: true, stdout: Buffer.from(''), stderr: Buffer.from('') };
    if (args[0] === 'pr' && args[1] === 'create') {
      prs.push({ branch: args[args.indexOf('--head') + 1]!, body: args[args.indexOf('--body') + 1]! });
      return { ok: true, stdout: Buffer.from('https://example.invalid/pull/71'), stderr: Buffer.from('') };
    }
    return { ok: false, stdout: Buffer.from(''), stderr: Buffer.from('unexpected GitHub request') };
  }) as unknown as NonNullable<Parameters<typeof liveShipToHq>[3]>;
  const head = git(worker, 'rev-parse', 'HEAD');
  const summary = `CHILD_RESULT ${id} pr=none head=${head}\nCAPSULE_SHIP ${id} branch=fleet/sim-result head=${head}`;
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify(snapshot));
  const d = { ...original, dir, policy, ports: { ...original.ports,
    readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'done', summary }] }),
    readMission: () => ({ status: 'done', summary }),
    shipToHq: (input: Parameters<typeof liveShipToHq>[0]) => liveShipToHq(input, policy, hq, gh),
  } } as ConductorDeps;
  nodeHarvest(d);
  const harvested = readLedger(d).goals[id];
  await nodeShipRound(d);
  return { harvested, result: readLedger(d).goals[id], prs, remote: git(origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/fleet') };
}

const mainScenario: readonly SimWorldScenario[] = [{
  id: 'MAIN-REPAIR-LIGHT-BODY', title: 'Main repairs use the lightest ready body',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
    mkdirSync(dir, { recursive: true });
    const now = new Date('2026-12-24T00:00:00Z');
    await submitFailure('Synthetic check failed', { kind: 'test', ref: 'src/sum.test.ts > adds', by: 'SIM', repairKey: '123456789012345678901234' }, ctx.universeRoot, +now);
    await sweepFailures(ctx.universeRoot, +now, { brain: async () => 'P0 surgery STRUCTURAL', register() {} });
    const incoming = Object.values(readLedger({ dir }).goals);
    if (incoming.length !== 1 || incoming[0]?.kind !== 'main-red' || incoming[0]?.status !== 'verified' || incoming[0]?.repairKey !== '123456789012345678901234') return simWorldFailure('failure inbox did not dispatch the main repair', JSON.stringify(incoming));
    const goal = incoming[0]!;
    const id = goal.id;
    writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { 'main-red': 'capsule' }, spot: {} }, limited: {} }));
    let capsule = 0, mission = 0, launchedGoal = '';
    const policy = loadFleetConductorPolicy();
    const d = { dir, runId: 'sim', now, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0.1, subagentShare: 0 } }, ports: {
      hosts: () => ['sim-host'], preemptible: () => false, batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }),
      accountPin: () => ({ account: null, why: 'sim' }), prView: () => null, mail: () => true, openRepairs: () => [],
      missionAvailable: () => ({ door: 'native', why: 'sim' }), cellBodies: () => new Map(), crossStatus: () => new Map(), mainSubjectsRead: () => [], boardList: () => [],
      launch: (_host: string, _batch: string, goals: readonly { goal: string }[]) => { capsule++; launchedGoal = goals[0]?.goal ?? ''; return { ok: true, detail: 'launched' }; }, launchMission: () => { mission++; return { ok: true, id: 'm1' }; },
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id, state: 'failed', summary: 'agent-fail: tests failed' }] }),
    } } as unknown as ConductorDeps;
    const placed = nodePlace(d);
    const ledger = readLedger(d);
    const row = ledger.goals[id];
    const batch = row?.batch ? ledger.batches[row.batch] : undefined;
    ctx.recorder.event('placement', { placed, capsule, mission, row, batch });
    if (capsule !== 1 || mission !== 0) return simWorldFailure('main repair did not start in capsule', JSON.stringify({ placed, capsule, mission, row }));
    if (batch?.ship !== true || row?.repairKey !== '123456789012345678901234') return simWorldFailure('repair was not sent through HQ shipping with its key', JSON.stringify({ batch, row }));
    const execution = await executeBody(join(ctx.universeRoot, 'body'), id, launchedGoal);
    ctx.recorder.event('body-execution', execution);
    if (execution.before !== 1 || execution.after !== 0 || execution.turns !== 1 || !execution.sawGoal || !execution.ok) return simWorldFailure('the launched repair body did not repair the failing fixture: ' + JSON.stringify(execution));
    // The actual batch receipt goes back through harvest, not a scene-authored envelope. A code
    // change without a shipment must not be mistaken for a completed production repair.
    const actualDir = join(ctx.universeRoot, 'actual-harvest');
    mkdirSync(actualDir, { recursive: true });
    writeFileSync(join(actualDir, 'ledger.json'), JSON.stringify(ledger));
    const actualDeps = { ...d, dir: actualDir, ports: { ...d.ports, readBatch: () => JSON.stringify(execution.batch) } } as ConductorDeps;
    nodeHarvest(actualDeps);
    const actual = readLedger(actualDeps);
    ctx.recorder.event('actual-batch-harvest', { batch: actual.batches[batch!.id], goal: actual.goals[id] });
    if (actual.goals[id]?.status !== 'autopsy') return simWorldFailure('unshipped actual batch must not be treated as a finished repair', JSON.stringify(actual.goals[id]));
    nodeHarvest(d);
    nodeAutopsy(d);
    nodePlace(d);
    const after = readLedger(d);
    const next = after.goals[id];
    const nextBatch = next?.batch ? after.batches[next.batch] : undefined;
    ctx.recorder.event('after-failure', { capsule, mission, next, nextBatch });
    // nodePlace can increment mission through launchMission; TypeScript cannot see that callback mutation.
    if (capsule !== 1 || Number(mission) !== 1 || next?.repairKey !== '123456789012345678901234' || nextBatch?.ship !== true) return simWorldFailure('failed capsule did not promote to mission with its key and HQ shipping', JSON.stringify({ capsule, mission, next, nextBatch }));

    // A held capsule gate is real conductor evidence that the capsule body is unavailable.
    const unavailableDir = join(ctx.universeRoot, 'unavailable', 'conductor');
    mkdirSync(unavailableDir, { recursive: true });
    const outcomes = Array.from({ length: policy.environment.burstGoals }, (_, i) => ({ goal: `unavailable-${i}`, class: 'environment', reason: 'capsule environment unavailable', wallMin: null, peakRssMb: null, body: 'child-harness' }));
    writeFileSync(join(unavailableDir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: { unavailable: { id: 'unavailable', host: 'sim-host', goals: [], at: now.toISOString(), finishedAt: now.toISOString(), state: 'harvested', executionPath: 'capsule', outcomes } }, pregates: {} }));
    writeFileSync(join(unavailableDir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { 'main-red': 'capsule' }, spot: {} }, limited: {} }));
    let fallbackCapsule = 0, fallbackMission = 0;
    const unavailable = { ...d, dir: unavailableDir, ports: { ...d.ports, launch: () => { fallbackCapsule++; return { ok: true, detail: 'launched' }; }, launchMission: () => { fallbackMission++; return { ok: true, id: 'm2' }; } } } as ConductorDeps;
    const fallbackPlaced = nodePlace(unavailable);
    ctx.recorder.event('capsule-unavailable', { fallbackCapsule, fallbackMission, fallbackPlaced });
    if (fallbackCapsule !== 0 || fallbackMission !== 1) return simWorldFailure('unavailable capsule did not fall back to mission', JSON.stringify({ fallbackCapsule, fallbackMission, fallbackPlaced }));

    // The real batch placement policy refuses a child capsule on HQ; the native mission is still available there.
    const hostDir = join(ctx.universeRoot, 'hq-host', 'conductor');
    mkdirSync(hostDir, { recursive: true });
    writeFileSync(join(hostDir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(hostDir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { 'main-red': 'capsule' }, spot: {} }, limited: {} }));
    let hostCapsule = 0, hostMission = 0;
    const batchHost = { hostname: 'sim-host', totalRamMb: 65536, freeRamMb: 65536, cpus: 32 };
    const refusal = preflightBatchPlacement(batchHost, { hosts: [{ host: 'sim-host' }] }, ['sim-host'], { ...loadFleetBatchPolicy(), refuseLocalOnHq: true });
    const hq = { ...d, dir: hostDir, ports: { ...d.ports,
      capsulePreflight: (_host: string, _goals: unknown, body: string) => ({ goals: {}, placement: body === 'mission' ? null : refusal }),
      launch: () => { hostCapsule++; return { ok: true, detail: 'launched' }; },
      launchMission: () => { hostMission++; return { ok: true, id: 'm3' }; },
    } } as ConductorDeps;
    const hostPlaced = nodePlace(hq);
    ctx.recorder.event('hq-without-capsule', { refusal, hostCapsule, hostMission, hostPlaced });
    if (refusal !== 'sim-host is the HQ host — heavy child harnesses do not run here and the worker census names no other host' || hostCapsule !== 0 || hostMission !== 1) return simWorldFailure('HQ capsule refusal did not start mission', JSON.stringify({ refusal, hostCapsule, hostMission, hostPlaced }));
    const unknownDir = join(ctx.universeRoot, 'unknown-host', 'conductor');
    mkdirSync(unknownDir, { recursive: true });
    writeFileSync(join(unknownDir, 'ledger.json'), JSON.stringify({ goals: { [id]: goal }, batches: {}, pregates: {} }));
    writeFileSync(join(unknownDir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { 'main-red': 'capsule' }, spot: {} }, limited: {} }));
    let unknownCapsule = 0, unknownMission = 0;
    const unknown = { ...d, dir: unknownDir, ports: { ...d.ports,
      capsulePreflight: () => ({ goals: {}, placement: 'Target host facts unavailable' }),
      launch: () => { unknownCapsule++; return { ok: true, detail: 'launched' }; },
      launchMission: () => { unknownMission++; return { ok: true, id: 'm4' }; },
    } } as ConductorDeps;
    const unknownPlaced = nodePlace(unknown);
    ctx.recorder.event('unknown-host', { unknownCapsule, unknownMission, unknownPlaced });
    if (unknownCapsule !== 0 || unknownMission !== 0) return simWorldFailure('unreadable host facts started a body', JSON.stringify({ unknownCapsule, unknownMission, unknownPlaced }));

    for (const [body, snapshot] of [['capsule', ledger], ['mission', after]] as const) {
      const result = await published(join(ctx.universeRoot, body), d, snapshot, id);
      ctx.recorder.event('published-repair', { body, result });
      if (result.harvested?.status !== 'ship' || result.result?.pr !== 71 || result.result?.repairKey !== '123456789012345678901234' || result.prs.length !== 1 || result.prs[0]?.branch !== 'fleet/main-red-123456789012345678901234-1' || !result.prs[0]?.body.split('\n').includes('<!-- main-repair:123456789012345678901234 -->') || result.remote !== 'fleet/main-red-123456789012345678901234-1') return simWorldFailure(`${body} repair publication lost its key or markers`, JSON.stringify(result));
    }
    return { ok: true };
  },
}];


// Both independent histories use their own state while sharing the simulator recorder.
const combined: SimWorldScenario = {
  id: 'MAIN-REPAIR-LIGHT-BODY', title: 'Main repairs choose and ship the ready body',
  async run(ctx) {
    for (const [name, scenario] of [['branch', branchScenario[0]!], ['main', mainScenario[0]!]] as const) {
      const universeRoot = join(ctx.universeRoot, name);
      mkdirSync(universeRoot, { recursive: true });
      const result = await scenario.run({ ...ctx, universeRoot });
      if (!result.ok) return result;
    }
    return { ok: true };
  },
};
export const simWorldScenarios: readonly SimWorldScenario[] = [
  combined,
  { ...combined, id: 'GOAL-LAND-REPAIR-62682-PROOF' },
  { ...mainScenario[0]!, id: 'MAIN-REPAIR-LIGHT-BODY-REST-U1', title: 'Synthetic main-repair events execute the light-repair body' },
  { ...combined, id: 'GOAL-LAND-REPAIR-62728-PROOF' },
];
