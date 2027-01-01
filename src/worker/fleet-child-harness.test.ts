import { fleetKeepalivePrelude } from '../../scripts/__fixtures__/fleet-node-keepalive.js';
import { processTreeRssBytes } from '../platform/process-tree-probe.js';
// The capsule's salvage lists only its own commits — even when the repo's remote-tracking refs are stale (22:20 measure:
// `rev-list HEAD --not --remotes` patched 6~7 default-branch commits as the capsule's). Real git in a temp repo.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { createWorkerFleet, loadWorkerFleetPolicy, workerFleetPolicyPath, type FleetDriverPolicy } from './fleet.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { loadFleetBatchPolicy, runFleetBatch } from './fleet-batch.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildHarnessFleetDriver, realChildHarnessHost } from './fleet-child-harness.js';
import { loadSalvagePushPolicy } from './capsule-salvage-push.js';
import { sceneModule } from '../kit/requirement-judge/sim-evidence-scenes.js';
import { simWorldScenarios as receiptScenarios } from '../ux-sim/sim-world/supervisors/CHILD-HARNESS-UNION-MEMBER-RECEIPTS.js';

test('both union member receipt scenes retain distinct registrations', () => {
  expect(sceneModule('supervisors', 'ELAN-ASK-RUN-1296E32D-CD2B-47FA-A074-6DAD39BD6424-REST-REMAINING')).toBe('src/ux-sim/sim-world/supervisors/elan-ask-run-1296e32d-cd2b-47fa-a074-6dad39bd6424-rest-remaining.ts');
  expect(sceneModule('supervisors', 'CHILD-HARNESS-UNION-MEMBER-RECEIPTS')).toBe('src/ux-sim/sim-world/supervisors/CHILD-HARNESS-UNION-MEMBER-RECEIPTS.ts');
});


test('both receipt scenes have exactly one pack registration each', () => {
  const packs = join(import.meta.dir, '../ux-sim/worlds/packs/supervisors');
  const ids = ['ELAN-ASK-RUN-1296E32D-CD2B-47FA-A074-6DAD39BD6424-REST-REMAINING', 'CHILD-HARNESS-UNION-MEMBER-RECEIPTS'];
  const files = readdirSync(packs).filter(file => file.endsWith('.yaml'));
  for (const id of ids) {
    const owners = files.filter(file => readFileSync(join(packs, file), 'utf8').includes(`id: ${id}`));
    expect(owners).toHaveLength(1);
  }
});

test('receipt scene stays distinct from the main scene and exports its registered id', () => {
  const main = sceneModule('supervisors', 'ELAN-ASK-RUN-1296E32D-CD2B-47FA-A074-6DAD39BD6424-REST-REMAINING');
  const receipt = sceneModule('supervisors', 'CHILD-HARNESS-UNION-MEMBER-RECEIPTS');
  expect(main).not.toBe(receipt);
  expect(receiptScenarios.map(scene => scene.id)).toEqual(['CHILD-HARNESS-UNION-MEMBER-RECEIPTS']);
});

test('process tree RSS includes descendants, excludes siblings and preserves missing root', () => {
  const snapshot = '  30 20 300\n 10 1 100\n 20 10 200\n 40 1 400\n';
  expect(processTreeRssBytes(10, snapshot)).toBe(600 * 1024);
  expect(processTreeRssBytes(99, snapshot)).toBeNull();
});

test('graph result exposes its verified output PR, not a reference in detail', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-output-pr-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'graph',
      runtimes: { graph: ['sh', '-c', `echo '{"stage":"pr-opened","ok":true,"prNumber":42,"prUrl":"https://github.com/o/r/pull/42","detail":"reference https://github.com/o/r/pull/99"}'`, '{goal_file}'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const d = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: (ref) => ref === '42' }, {
      engineSettings: { engines: { graph: 'graph' }, graph: 'test.yaml', entrance: 'self-implement', goalFile: 'goal.md', doneArtifact: { graph: { 'pr-opened': 'pr' }, agent: null, runtime: {} }, deliverableRuntime: {} },
      graphTerminals: { 'pr-opened': 'done' }, graphNodeKinds: {}, salvagePushPolicy: null,
    });
    const s = await d.spawn({ goal: 'change', owner: 'test', params: { repo } }, policy, () => {});
    await d.cleanup!(s.ref, policy);
    expect((await d.collect(s.ref, policy, 'done')).result).toMatchObject({ ok: true, outputPr: `${repo}#42` });
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });

test('stop escalates when a child harness ignores SIGTERM', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-stubborn-'));
  const marker = join(repo, 'pid');
  let pid = 0;
  const policy: FleetDriverPolicy = {
    id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
    collectTailLines: 5, defaultRuntime: 'sh',
    runtimes: { sh: [process.execPath, '-e', `process.on('SIGTERM',()=>{});require('fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},1000)`, '{goal}'] },
    cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
  };
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const driver = createChildHarnessFleetDriver(realChildHarnessHost, { salvagePushPolicy: null, afterDone: null, stopGraceMs: 200 });
    const capsule = await driver.spawn({ goal: marker, owner: 'test', params: { repo } }, policy, () => {});
    const deadline = Date.now() + 5000;
    while (!existsSync(marker) && Date.now() < deadline) await Bun.sleep(10);
    expect(existsSync(marker)).toBe(true);
    pid = Number(readFileSync(marker, 'utf8'));
    const result = await Promise.race([driver.stop(capsule.ref, 'SIGINT test'), Bun.sleep(8000).then(() => 'stop timed out')]);
    expect(result).not.toBe('stop timed out');
    const alive = (p: number): boolean => { try { process.kill(p, 0); return true; } catch { return false; } };
    const goneBy = Date.now() + 5000;
    while (alive(pid) && Date.now() < goneBy) await Bun.sleep(20);
    expect(alive(pid)).toBe(false);
    await driver.cleanup!(capsule.ref, policy);
  } finally {
    if (pid > 1) { try { process.kill(-pid, 'SIGKILL'); } catch { /* already stopped */ } }
    rmSync(repo, { recursive: true, force: true });
  }
}, 10000);

test('stop terminates the child process group and cleanup removes its capsule worktree', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-stop-tree-'));
  const marker = join(repo, 'pids.json');
  let pids: number[] = [];
  const policy: FleetDriverPolicy = {
    id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
    collectTailLines: 5, defaultRuntime: 'sh',
    runtimes: { sh: ['node', '-e', `${fleetKeepalivePrelude}const file=${JSON.stringify(marker)};const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify([process.pid,c.pid]));fs.renameSync(tmp,file);`, String(process.pid), '{goal}'] },
    cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
  };
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const driver = createChildHarnessFleetDriver(realChildHarnessHost, { salvagePushPolicy: null, afterDone: null });
    const capsule = await driver.spawn({ goal: marker, owner: 'test', params: { repo } }, policy, () => {});
    const deadline = Date.now() + 5_000;
    while (!existsSync(marker) && Date.now() < deadline) await Bun.sleep(10);
    expect(existsSync(marker)).toBe(true);
    pids = JSON.parse(readFileSync(marker, 'utf8')) as number[];
    expect(pids).toHaveLength(2);

    await driver.stop(capsule.ref, 'SIGINT test');
    const stoppedBy = Date.now() + 5_000;
    let groupGone = false;
    while (Date.now() < stoppedBy) {
      try { process.kill(-pids[0]!, 0); } catch { groupGone = true; break; }
      await Bun.sleep(20);
    }
    expect(groupGone).toBe(true);

    const cleanup = await driver.cleanup!(capsule.ref, policy);
    expect(cleanup.removed.length).toBe(1);
    expect(existsSync(join(repo, '.worktrees', 'capsule', capsule.ref))).toBe(false);
  } finally {
    if (pids[0]) { try { process.kill(-pids[0], 'SIGKILL'); } catch { /* already stopped */ } }
    rmSync(repo, { recursive: true, force: true });
  }
});

test('fleet batch SIGINT stops two live harness process trees and removes both capsule worktrees', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'fleet-batch-sigint-tree-'));
  const markers = [join(repo, 'one.json'), join(repo, 'two.json')];
  const pids: number[] = [];
  const base = loadWorkerFleetPolicy();
  const driverPolicy: FleetDriverPolicy = {
    ...base.drivers['child-harness']!, defaultRuntime: 'sh',
    runtimes: { sh: ['node', '-e', `${fleetKeepalivePrelude}const prompt=process.argv.slice(2).join(' ');const marker=${JSON.stringify(markers)}.find(x=>prompt.includes(x));if(!marker)throw new Error('marker goal missing from prompt');fs.writeSync(1,JSON.stringify({reply:'working',sessionId:'test-session'})+'\\n');const tmp=marker+'.tmp';fs.writeFileSync(tmp,JSON.stringify([process.pid,c.pid]));fs.renameSync(tmp,marker);`, String(process.pid), '{goal}'] },
    workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
  };
  const driver = createChildHarnessFleetDriver(realChildHarnessHost, { salvagePushPolicy: null, afterDone: null });
  const fleetPolicy = { ...base, drivers: { ...base.drivers, 'child-harness': driverPolicy } };
  const fleet = createWorkerFleet({ store: new WorkerRegistryStore(':memory:'), drivers: [driver], policy: fleetPolicy });
  const controller = new AbortController();
  let abortScheduled = false;
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const startedAt = Date.now();
    const result = await runFleetBatch({
      goals: markers.map((goal, i) => ({ id: `h${i + 1}`, goal })), kind: 'child-harness', owner: 'test', params: { repo },
      fleet, host: { hostname: 'test', totalRamMb: 32_768, freeRamMb: 32_768, cpus: 32 },
      policy: loadFleetBatchPolicy(), signal: controller.signal,
      sleep: async (ms) => {
        if (markers.every(existsSync) && !abortScheduled) {
          abortScheduled = true;
          await Bun.sleep(10); // let the parent consume both JSON session lines before stopping the live children
          controller.abort(new Error('SIGINT test'));
        }
        await Bun.sleep(Math.min(ms, 10));
      },
    });
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(result.envelopes).toHaveLength(2);
    expect(result.envelopes.map((e) => ({ state: e.state, summary: e.summary.split(' · ')[0] }))).toEqual([{ state: 'stopped', summary: 'batch stopped' }, { state: 'stopped', summary: 'batch stopped' }]);
    expect(result.worktreesLeft).toBe(0);
    for (const marker of markers) {
      const tree = JSON.parse(readFileSync(marker, 'utf8')) as number[];
      expect(tree).toHaveLength(2);
      pids.push(...tree);
      const until = Date.now() + 3_000;
      let gone = false;
      while (Date.now() < until) {
        try { process.kill(-tree[0]!, 0); } catch { gone = true; break; }
        await Bun.sleep(20);
      }
      expect(gone).toBe(true);
      expect(existsSync(join(repo, '.worktrees', 'capsule', `h${markers.indexOf(marker) + 1}`))).toBe(false);
    }
  } finally {
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* already stopped */ } }
    rmSync(repo, { recursive: true, force: true });
  }
}, 20_000);

test('graph child receives the policy verify_how in its goal file', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'child-brief-'));
  let goal = '';
  let parentRunId: string | undefined;
  let childSeat: string | undefined;
  let childBase: string | undefined;
  const base = loadWorkerFleetPolicy();
  const policy = { ...base, brief: { verifyHow: 'custom child verify' } };
  try {
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
      start: (argv, _cwd, env) => {
        parentRunId = env.ELANOUS_PARENT_RUN_ID;
        childSeat = env.ELANOUS_HARNESS_SEAT;
        childBase = argv[argv.indexOf('--base') + 1];
        goal = readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8');
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    const original = 'fix it\ncause: preserve this exact line\nbody\n';
    await driver.spawn({ goal: original, owner: 'test', params: { repo, askRunId: 'ask-parent-123', base: 'feature/base', seat: 'OP' } }, policy.drivers['child-harness']!, () => {}, policy);
    expect(goal.startsWith(original)).toBe(true);
    expect(goal).toContain(policy.brief.verifyHow);
    expect(parentRunId).toBe('ask-parent-123');
    expect(childSeat).toBe('OP');
    expect(childBase).toBe('feature/base');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

async function launchFleetAsk(original: string) {
  const repo = mkdtempSync(join(tmpdir(), 'child-brief-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'requested base');
    git(repo, 'branch', 'feature/base');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'default HEAD');
    const expectedBaseSha = git(repo, 'rev-parse', 'feature/base').trim();
    const base = loadWorkerFleetPolicy();
    const policy = { ...base, brief: { verifyHow: 'custom child verify' } };
    let launch: { goal: string; parentRunId?: string; childSeat?: string; childBase?: string; baseSha: string } | undefined;
    let verificationRange: string | undefined;
    const driver = createChildHarnessFleetDriver({
      ...realChildHarnessHost,
      git: (cwd, args) => {
        if (args[0] === 'rev-list' && args[1] === '--parents') verificationRange = args[2];
        return git(cwd, ...args);
      },
      start: (argv, cwd, env) => {
        launch = {
          parentRunId: env.ELANOUS_PARENT_RUN_ID,
          childSeat: env.ELANOUS_HARNESS_SEAT,
          childBase: argv[argv.indexOf('--base') + 1],
          goal: readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8'),
          baseSha: git(cwd, 'rev-parse', 'HEAD').trim(),
        };
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    const driverPolicy = policy.drivers['child-harness']!;
    const { ref } = await driver.spawn({ goal: original, owner: 'test', params: { repo, askRunId: 'ask-parent-123', base: 'feature/base', seat: 'OP' } }, driverPolicy, () => {}, policy);
    await driver.cleanup!(ref, driverPolicy);
    return { ...launch!, expectedBaseSha, verifyHow: policy.brief.verifyHow, verificationRange };
  } finally { rmSync(repo, { recursive: true, force: true }); }
}

test('fleet ask uses the explicit base for both graph argv and capsule verification', async () => {
  const ask = await launchFleetAsk('fix it');
  expect(ask.childBase).toBe('feature/base');
  expect(ask.baseSha).toBe(ask.expectedBaseSha);
  expect(ask.verificationRange).toBe(`${ask.expectedBaseSha}..HEAD`);
  expect(ask.parentRunId).toBe('ask-parent-123');
  expect(ask.childSeat).toBe('OP');
});

const verifyBlock = (body: string) => `<!-- verify_how -->\n${body}\n<!-- /verify_how -->`;

test.each([
  ['no markers', 'fix it\ncause: preserve this exact line\nbody\n'],
  ['stray opener', 'fix it\n<!-- verify_how -->'],
  ['blank block', verifyBlock('   ')],
  ['duplicate blocks', `${verifyBlock('first')}\n\n${verifyBlock('second')}`],
  ['nested markers', verifyBlock(verifyBlock('nested'))],
  ['inline marker pair', 'mention <!-- verify_how --> and <!-- /verify_how --> here'],
  ['valid block followed by a lone opener', `${verifyBlock('Run the focused tests.')}\n<!-- verify_how -->\n`],
  ['valid block followed by a lone closer', `${verifyBlock('Run the focused tests.')}\n<!-- /verify_how -->\n`],
  ['valid block followed by an inline marker pair', `${verifyBlock('Run the focused tests.')}\nmention <!-- verify_how --> and <!-- /verify_how --> here\n`],
])('fleet ask appends guidance and preserves the goal with %s', async (_name, original) => {
  const ask = await launchFleetAsk(original);
  expect(ask.goal).toBe(`${original}\n\n${verifyBlock(ask.verifyHow)}\n`);
});

test('fleet ask preserves a goal with one non-empty verify_how block', async () => {
  const original = `fix it\n\n${verifyBlock('Run the focused tests.')}\n`;
  const ask = await launchFleetAsk(original);
  expect(ask.goal).toBe(`${original}\n`);
});

test('stale remotes: salvage patches = capsule commits only; failed salvage push keeps the capsule for autopsy', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'capsule-salvage-'));
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'remote-known');
    git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); // the remote ref stops here (stale)
    for (let i = 1; i <= 6; i++) git(repo, 'commit', '-q', '--allow-empty', '-m', `main-newer-${i}`);
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'sh',
      runtimes: { sh: ['sh', '-c', 'git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m mine-1 && git -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m mine-2 && echo "{goal}" && echo CHILD_HARNESS_END done https://github.com/o/r/pull/42002'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const d = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: () => true }); // done names its PR (CHILD-HARNESS-DONE-NEEDS-ARTIFACT)
    const s = await d.spawn({ goal: 'two-commits https://github.com/o/r/pull/42002', owner: 'test', params: { repo } }, policy, () => {});
    const c = await d.cleanup!(s.ref, policy);
    const patches = c.salvaged.filter((f) => f.endsWith('.patch'));
    expect(patches.length).toBe(2);
    expect(c.kept).toHaveLength(1);
    expect(c.kept![0]!.reason).toContain('salvage push failed');
    expect(existsSync(join(repo, '.worktrees', 'capsule', s.ref))).toBe(true);
    expect(readdirSync(join(repo, '.worktrees', 'capsule-salvage', s.ref)).filter((f) => f.endsWith('.patch')).length).toBe(2);
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

// LAUNCH-ON-LIVE-SUPPLY (CAPSULE-CHILD-BRAIN-LEASE 12-09): the batch's brain receipt rides the capsule child's env — exactly the
// brain that answered the one-tool ping, overriding whatever brain the parent's env carried (12-09: the default/exhausted one).
test('capsule child rides the brain receipt env (model ⊕ provider), not the parent env brain', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'child-brain-'));
  const seen: Array<Record<string, string | undefined>> = [];
  const base = loadWorkerFleetPolicy();
  const prevModel = process.env.ELANOUS_LLM_MODEL;
  process.env.ELANOUS_LLM_MODEL = 'gpt-6.1-sol';
  try {
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
      start: (_argv, _cwd, env) => {
        seen.push({ model: env.ELANOUS_LLM_MODEL, provider: env.ELANOUS_LLM_PROVIDER });
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    const pol = base.drivers['child-harness']!;
    await driver.spawn({ goal: 'fix it', owner: 'test', params: { repo, brainEnv: { ELANOUS_LLM_MODEL: 'agy:claude-opus-5-5' }, brainReceipt: 'brain-x' } }, pol, () => {}, base);
    await driver.spawn({ goal: 'fix it', owner: 'test', params: { repo, brainEnv: { ELANOUS_LLM_MODEL: 'gpt-6.1-terra', ELANOUS_LLM_PROVIDER: 'openai-codex' } } }, pol, () => {}, base);
    expect(seen).toEqual([{ model: 'agy:claude-opus-5-5', provider: undefined }, { model: 'gpt-6.1-terra', provider: 'openai-codex' }]);
  } finally {
    if (prevModel === undefined) delete process.env.ELANOUS_LLM_MODEL; else process.env.ELANOUS_LLM_MODEL = prevModel;
    rmSync(repo, { recursive: true, force: true });
  }
});

test('child harness passes the batch ending id and its state root to the real child environment', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'child-ending-env-'));
  let seen: Readonly<Record<string, string>> | undefined;
  const base = loadWorkerFleetPolicy();
  try {
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
      start: (_argv, _cwd, env) => {
        seen = env;
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    await driver.spawn({ goal: 'one', owner: 'test', params: { repo, endingReportId: 'batch-1/goal-1#1' } }, base.drivers['child-harness']!, () => {}, base);
    expect(seen?.ELANOUS_ENDING_REPORT_ID).toBe('batch-1/goal-1#1');
    expect(typeof seen?.ELANOUS_ENDING_REPORT_ROOT).toBe('string');
    expect(seen?.ELANOUS_ENDING_REPORT_ROOT).not.toBe('');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('CORE-FINDINGS-WORKER-4: salvagePush receives pre-PR pregate result and fails closed on throw or post-pregate mutation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-salvage-pregate-'));
  const policyPath = join(root, 'worker-fleet.yaml');
  writeFileSync(policyPath, readFileSync(workerFleetPolicyPath(), 'utf8').replace('capsule_outer_checks_only: true', 'capsule_outer_checks_only: false'));
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k !== 'ELANOUS_UNIVERSE_HEAD_SHA' && k !== 'ELANOUS_UNIVERSE_PATCH_HASH'),
  );
  const setupRepo = (name: string) => {
    const dir = join(root, name);
    const remote = join(dir, 'remote.git');
    const repo = join(dir, 'repo');
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '--bare', '-q', remote);
    git(dir, 'clone', '-q', remote, repo);
    writeFileSync(join(repo, 'tracked.txt'), 'base\n');
    git(repo, 'add', 'tracked.txt');
    git(repo, 'commit', '-q', '-m', 'base');
    git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    return repo;
  };
  const policy: FleetDriverPolicy = {
    id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
    collectTailLines: 5, defaultRuntime: 'sh',
    runtimes: { sh: ['sh', '-c', 'echo "change" > tracked.txt && printf \'%s\\n\' \'{"sessionId":"S1","reply":"CHILD_HARNESS_END done finished"}\''] },
    cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
  };
  try {
    // 1. Throw in pregate -> fails closed to draft with error reason
    const openedThrow: Array<{ draft?: boolean; body: string }> = [];
    const repoThrow = setupRepo('throw');
    const dThrow = createChildHarnessFleetDriver({
      ...realChildHarnessHost,
      openDraftPr: (_cwd, pr) => { openedThrow.push({ draft: pr.draft, body: pr.body }); return 'https://example.invalid/pull/901'; },
    }, { policyPath, salvagePushPolicy: loadSalvagePushPolicy(workerFleetPolicyPath()), shipToHqPolicy: null, env: cleanEnv, rulesGatePolicy: null, afterDone: async () => { throw new Error('pregate timeout'); } });
    const sThrow = await dThrow.spawn({ goal: 'pregate throw fails closed', owner: 'test', params: { repo: repoThrow } }, policy, () => {});
    await dThrow.cleanup!(sThrow.ref, policy);
    expect(openedThrow).toHaveLength(1);
    expect(openedThrow[0]!.draft).toBe(true);
    expect(openedThrow[0]!.body).toContain('Draft reason: capsule pregate failed: pregate timeout');

    // 2. Worktree mutated after pregate returns ready -> fails closed to draft
    const openedDirty: Array<{ draft?: boolean; body: string }> = [];
    const repoDirty = setupRepo('dirty');
    const dDirty = createChildHarnessFleetDriver({
      ...realChildHarnessHost,
      openDraftPr: (_cwd, pr) => { openedDirty.push({ draft: pr.draft, body: pr.body }); return 'https://example.invalid/pull/902'; },
    }, {
      policyPath,
      salvagePushPolicy: loadSalvagePushPolicy(workerFleetPolicyPath()),
      shipToHqPolicy: null,
      env: cleanEnv,
      rulesGatePolicy: null,
      afterDone: async (checkout) => {
        writeFileSync(join(checkout, 'tracked.txt'), 'mutated-after-pregate\n');
        return { state: 'ready', host: 'gcp4', status: 'LIGHT_PASS_NOT_FULL_GATE', line: 'capsule pregate on gcp4: LIGHT_PASS_NOT_FULL_GATE · ready' };
      },
    });
    const sDirty = await dDirty.spawn({ goal: 'post-pregate mutation fails closed', owner: 'test', params: { repo: repoDirty } }, policy, () => {});
    await dDirty.cleanup!(sDirty.ref, policy);
    expect(openedDirty).toHaveLength(1);
    expect(openedDirty[0]!.draft).toBe(true);
    expect(openedDirty[0]!.body).toContain('Draft reason: capsule pregate invalidated: worktree changed after pregate');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('carries CHILD-HARNESS-UNION-MEMBER slices and preserves receipt association across collect and batch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-union-member-receipt-'));
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 5, defaultRuntime: 'graph',
      runtimes: {
        graph: ['sh', '-c', 'if grep -q "slice-alpha" "$2"; then echo \'{"stage":"pr-opened","ok":true,"prNumber":42,"prUrl":"https://github.com/o/r/pull/42"}\'; else echo "broken-line"; exit 1; fi', '_', '{goal_file}', '{goal_file}'],
      },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: (ref) => ref === '42' }, {
      engineSettings: { engines: { graph: 'graph' }, graph: 'test.yaml', entrance: 'self-implement', goalFile: 'goal.md', doneArtifact: { graph: { 'pr-opened': 'pr' }, agent: null, runtime: {} }, deliverableRuntime: {} },
      graphTerminals: { 'pr-opened': 'done' }, graphNodeKinds: {}, salvagePushPolicy: null, afterDone: null,
    });
    const alpha = { captain: 'captain', lease: 'lease-alpha', unit: 'slice-alpha', verb: 'make', ladderLevel: 3 };
    const gamma = { captain: 'captain', lease: 'lease-gamma', unit: 'slice-gamma', verb: 'make', ladderLevel: 3 };
    const s1 = await driver.spawn({ goal: 'implement slice-alpha', owner: 'test', params: { repo, unionMember: alpha } }, policy, () => {});
    const s2 = await driver.spawn({ goal: 'implement slice-gamma', owner: 'test', params: { repo, unionMember: gamma } }, policy, () => {});
    await driver.cleanup!(s1.ref, policy);
    await driver.cleanup!(s2.ref, policy);
    const c1 = await driver.collect(s1.ref, policy, 'done');
    const c2 = await driver.collect(s2.ref, policy, 'failed');
    expect(c1.result?.member).toEqual(alpha);
    expect(c1.result?.memberReceipt).toEqual({ member: alpha, receipt: `${repo}#42`, kind: 'code', status: 'done' });
    expect(c2.result?.member).toEqual(gamma);
    expect(c2.result?.memberReceipt).toEqual({ member: gamma, receipt: null, kind: 'none', status: 'blocked' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CAPSULE-PUSH-CHECK-ALL-BODIES: child-harness rechecks inner-worktree commits pushed without the gate and blocks refused ones', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-push-check-all-bodies-'));
  const repo = join(root, 'repo');
  const remote = join(root, 'remote.git');
  mkdirSync(repo, { recursive: true });
  try {
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(repo, 'init', '-q', '--bare', remote);
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, '--git-dir=' + remote, 'fetch', '-q', repo, 'refs/heads/main:refs/heads/main');
    git(repo, 'fetch', '-q', 'origin', 'main:refs/remotes/origin/main');
    const hook = join(repo, '.git', 'hooks', 'pre-push');
    writeFileSync(hook, '#!/bin/sh\necho refused >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const script = [
      'set -eu',
      'git worktree add -q -b own inner HEAD',
      'git -C inner -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m bypass',
      `git --git-dir=${JSON.stringify(remote)} fetch -q "$PWD/inner" HEAD:refs/heads/own`,
      `echo '{"stage":"pr-opened","ok":true,"prNumber":42,"prUrl":"https://github.com/o/r/pull/42"}'`,
    ].join('\n');
    const policy: FleetDriverPolicy = {
      id: 'child-harness', label: 'child harness', contractKind: 'cli', receives: [], operations: ['spawn', 'collect', 'stop'],
      collectTailLines: 20, defaultRuntime: 'graph', runtimes: { graph: ['sh', '-c', script, '{goal_file}'] },
      cost: { rssMb: null, minutes: null, source: 'test' }, workspaceDir: '.worktrees/capsule', salvageDir: '.worktrees/capsule-salvage',
    };
    const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, prExists: (ref) => ref === '42' }, {
      engineSettings: { engines: { graph: 'graph' }, graph: 'test.yaml', entrance: 'self-implement', goalFile: 'goal.md', doneArtifact: { graph: { 'pr-opened': 'pr' }, agent: null, runtime: {} }, deliverableRuntime: {} },
      graphTerminals: { 'pr-opened': 'done' }, graphNodeKinds: {}, salvagePushPolicy: null, rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null,
      env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: 'sim' },
    });
    const started = await driver.spawn({ goal: 'change', owner: 'test', params: { repo } }, policy, () => {});
    await driver.cleanup!(started.ref, policy);
    const collected = await driver.collect(started.ref, policy, 'done');
    expect(collected.result?.ok).toBe(false);
    expect(collected.result?.summary).toContain('push check skipped by the body on own');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CASE-REPAIR-5EBA6202-18699-1: repair merge spawn refusal preserves stdout/stderr diagnostics, fallback, and original error on cleanup failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-repair-merge-diag-'));
  const cleanEnv = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k !== 'ELANOUS_UNIVERSE_HEAD_SHA' && k !== 'ELANOUS_UNIVERSE_PATCH_HASH' && k !== 'ELANOUS_CAPSULE_SHIP'),
  );
  const baseFleetPolicy = loadWorkerFleetPolicy();
  const baseDriverPolicy = baseFleetPolicy.drivers['child-harness']!;
  const policy: FleetDriverPolicy = {
    ...baseDriverPolicy,
    runtimes: { ...baseDriverPolicy.runtimes, 'graph-repair': ['sh', '-c', 'true', '{goal_file}'], sh: ['sh', '-c', 'true', '{goal_file}'] },
    workspaceDir: '.worktrees/capsule',
    salvageDir: '.worktrees/capsule-salvage',
  };
  const setupConflictRepo = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'tracked.txt'), 'base\n');
    git(dir, 'add', 'tracked.txt');
    git(dir, 'commit', '-q', '-m', 'base');
    git(dir, 'checkout', '-q', '-b', 'pr-branch');
    writeFileSync(join(dir, 'tracked.txt'), 'pr change\n');
    git(dir, 'commit', '-q', '-am', 'pr change');
    const prSha = git(dir, 'rev-parse', 'HEAD').trim();
    git(dir, 'checkout', '-q', 'main');
    writeFileSync(join(dir, 'tracked.txt'), 'main change\n');
    git(dir, 'commit', '-q', '-am', 'main change');
    const mainSha = git(dir, 'rev-parse', 'HEAD').trim();
    return { repo: dir, mainSha, prSha };
  };
  const makeFleet = (host: typeof realChildHarnessHost, dbName: string) => {
    const store = new WorkerRegistryStore(join(root, dbName));
    const driver = createChildHarnessFleetDriver(host, {
      salvagePushPolicy: null,
      shipToHqPolicy: null,
      rulesGatePolicy: null,
      afterDone: null,
      env: cleanEnv,
    });
    const fleet = createWorkerFleet({
      store,
      drivers: [driver],
      policy: { ...baseFleetPolicy, drivers: { ...baseFleetPolicy.drivers, 'child-harness': policy } },
    });
    return { fleet, store };
  };
  try {
    // 1. Failing repair merge whose conflict diagnostic is on stdout
    const c1 = setupConflictRepo('stdout');
    const f1 = makeFleet({
      ...realChildHarnessHost,
      repairPrHead: () => ({ view: { base: c1.mainSha, branch: 'pr-branch', head: c1.prSha, state: 'OPEN', crossRepository: false } }),
    }, 'stdout.db');
    const r1 = await f1.fleet.spawn({ target: 'child-harness', goal: 'repair stdout', owner: 'test', params: { repo: c1.repo, repairPr: 101 } });
    f1.store.close();
    expect(r1.ok).toBe(false);
    if (r1.ok) throw new Error('repair stdout unexpectedly spawned');
    expect(r1.refused).toContain('CONFLICT (content): Merge conflict in tracked.txt');
    expect(readdirSync(join(c1.repo, '.worktrees/capsule')).filter(n => !n.startsWith('snapshot-'))).toEqual([]);

    // 2. Failing repair merge whose diagnostic is on stderr
    const c2 = setupConflictRepo('stderr');
    expect(() => realChildHarnessHost.git(c2.repo, ['merge', '-q', '--no-edit', 'deadbeef'])).toThrow(/not something we can merge/);
    const f2 = makeFleet({
      ...realChildHarnessHost,
      repairPrHead: () => ({ view: { base: c2.mainSha, branch: 'pr-branch', head: c2.prSha, state: 'OPEN', crossRepository: false } }),
      git(cwd, args, timeoutMs, env) {
        if (args.includes('merge')) {
          throw Object.assign(new Error('Command failed: git merge'), {
            stdout: '',
            stderr: 'fatal: simulated merge stderr diagnostic\n',
            status: 1,
          });
        }
        return realChildHarnessHost.git(cwd, args, timeoutMs, env);
      },
    }, 'stderr.db');
    const r2 = await f2.fleet.spawn({ target: 'child-harness', goal: 'repair stderr', owner: 'test', params: { repo: c2.repo, repairPr: 102 } });
    f2.store.close();
    expect(r2.ok).toBe(false);
    if (r2.ok) throw new Error('repair stderr unexpectedly spawned');
    expect(r2.refused).toContain('fatal: simulated merge stderr diagnostic');

    // 3. Cleanup failure does not replace the original merge failure
    const c3 = setupConflictRepo('cleanup-fail');
    let mergeAttempted = false;
    const f3 = makeFleet({
      ...realChildHarnessHost,
      repairPrHead: () => ({ view: { base: c3.mainSha, branch: 'pr-branch', head: c3.prSha, state: 'OPEN', crossRepository: false } }),
      git(cwd, args, timeoutMs, env) {
        if (args.includes('merge')) mergeAttempted = true;
        if (mergeAttempted && args[0] === 'worktree' && args[1] === 'remove') throw new Error('cleanup worktree remove failed');
        return realChildHarnessHost.git(cwd, args, timeoutMs, env);
      },
    }, 'cleanup.db');
    const r3 = await f3.fleet.spawn({ target: 'child-harness', goal: 'repair cleanup fail', owner: 'test', params: { repo: c3.repo, repairPr: 103 } });
    f3.store.close();
    expect(r3.ok).toBe(false);
    if (r3.ok) throw new Error('repair cleanup unexpectedly spawned');
    expect(r3.refused).toContain('CONFLICT (content): Merge conflict in tracked.txt');
    expect(r3.refused).not.toContain('cleanup worktree remove failed');

    // 4. Meaningful fallback when both stdout and stderr are empty
    const c4 = setupConflictRepo('empty-streams');
    const f4 = makeFleet({
      ...realChildHarnessHost,
      repairPrHead: () => ({ view: { base: c4.mainSha, branch: 'pr-branch', head: c4.prSha, state: 'OPEN', crossRepository: false } }),
      git(cwd, args, timeoutMs, env) {
        if (args.includes('merge')) throw Object.assign(new Error(''), { stdout: '', stderr: '', status: 1 });
        return realChildHarnessHost.git(cwd, args, timeoutMs, env);
      },
    }, 'empty.db');
    const r4 = await f4.fleet.spawn({ target: 'child-harness', goal: 'repair empty streams', owner: 'test', params: { repo: c4.repo, repairPr: 104 } });
    f4.store.close();
    expect(r4.ok).toBe(false);
    if (r4.ok) throw new Error('repair empty streams unexpectedly spawned');
    expect(r4.refused).toContain('git merge');
    expect(r4.refused).toContain('failed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
