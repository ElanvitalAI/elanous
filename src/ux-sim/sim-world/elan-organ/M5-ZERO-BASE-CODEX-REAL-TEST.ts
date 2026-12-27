import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { loadCanaryPolicy, readDailyCanary, runDailyCanary } from '../../../kit/elan-canary/daily.js';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { runUnionImplementation, unionImplPolicy } from '../../../kit/elan-organ/union-impl.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { resetElanWorldCache, startElan } from '../../../loop-agent/v5/elan-life.js';
import type { openTemplateElan } from '../../../loop-agent/v5/elan-template-run.js';
import { minimalWorld } from '../../../loop-agent/v5/world.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { validateRealRunReceipt } from '../../../self-implement/zero-base-codex-real-test.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../../worker/fleet.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');

function verifyRealRunReceipt(ctx: SimWorldScenarioContext) {
  const policy = parse(readFileSync(join(REPO_ROOT, 'policies/zero-base-codex-real-test.yaml'), 'utf8')) as {
    windowsMachine: string;
    stages: string[];
  };
  const version = '0.4.24';
  const sha = 'a'.repeat(40);
  const target = { releaseId: version, mac: { version, sha }, windows: { version, sha } };
  const makeRun = (os: 'mac' | 'windows', machine: string) => ({
    os,
    machine,
    cleanProvenance: 'freshly reset environment',
    account: { purpose: 'test', membership: 'ordinary' },
    installation: { version, sha },
    recording: `evidence/${os}-zerobase.mp4`,
    stages: policy.stages.map(name => ({
      name,
      completed: true,
      minutes: 1,
      clicks: 1,
      commands: [{ command: 'elanous --version', exitCode: 0 }],
    })),
    defects: [{ id: 'BUG-0', link: 'evidence/none', blocking: false, resolved: false }],
  });
  const valid = { source: 'real', runs: [makeRun('mac', 'fixture-mac'), makeRun('windows', policy.windowsMachine)] };
  assert.deepEqual(validateRealRunReceipt(valid, target), []);
  const recordingPaths = valid.runs.map(run => join(REPO_ROOT, run.recording));
  assert.deepEqual(recordingPaths.map(path => existsSync(path)), [false, false],
    `validator fixture must not masquerade as checked-in machine recordings: ${recordingPaths.join(', ')}`);

  const synthetic = { ...valid, source: 'synthetic' };
  assert.ok(validateRealRunReceipt(synthetic, target).length > 0);

  const incomplete = structuredClone(valid);
  incomplete.runs[0]!.stages[0]!.completed = false;
  assert.ok(validateRealRunReceipt(incomplete, target).length > 0);

  const nonTestAccount = structuredClone(valid);
  nonTestAccount.runs[0]!.account.purpose = 'representative';
  assert.ok(validateRealRunReceipt(nonTestAccount, target).length > 0);

  const unresolvedBlocker = structuredClone(valid);
  unresolvedBlocker.runs[1]!.defects[0]!.blocking = true;
  assert.ok(validateRealRunReceipt(unresolvedBlocker, target).length > 0);

  // This scene validates the receipt contract only. The fixture is deliberately not evidence of a
  // real-machine run: a real receipt must be supplied by the required machines and recordings.
  const evidencePath = join(REPO_ROOT, 'evidence/zero-base-codex-real-test.json');
  assert.equal(existsSync(evidencePath), false, `real-machine evidence must not be checked in: ${evidencePath}`);
  ctx.recorder.event('m5.zero-base.receipt', {
    ok: true,
    stages: policy.stages.length,
    contract: 'synthetic receipt validator; real-machine evidence required outside the scene',
  });
}

async function verifyHintFreeCanary(ctx: SimWorldScenarioContext) {
  const compiled = lintAgentDir(join(REPO_ROOT, 'graphs/loop-agents/_templates/mission'), {
    triggersDir: join(REPO_ROOT, 'graphs/triggers'),
  }).compiled;
  if (!compiled) throw new Error('Mission template did not compile');
  const policy = loadCanaryPolicy();
  const root = join(ctx.universeRoot, 'canary');
  const repo = join(ctx.universeRoot, 'canary-repo');
  mkdirSync(repo, { recursive: true });
  for (const args of [['init', '-q'], ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'fixture']]) {
    const r = Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });
    if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr));
  }
  let day = 1;
  const open: typeof openTemplateElan = async (template, req) => {
    if (template !== policy.template || Object.keys(req).sort().join(',') !== 'doneWhen,goal,owner') {
      throw new Error('Unexpected mission request shape');
    }
    resetElanWorldCache();
    const dir = join(ctx.universeRoot, `canary-organ-${day}`);
    mkdirSync(dir, { recursive: true });
    let clock = Date.parse('2026-12-23T00:00:00Z');
    const now = () => new Date(clock);
    const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'), now);
    const driver = (id: string): FleetDriver => ({
      id,
      async spawn(_input, _params, emit) {
        setTimeout(() => emit({ kind: 'result', ok: true, summary: 'evidence: done' }), 0);
        return { ref: `${id}-1`, registryId: `organ:${id}-1`, adopt: false };
      },
      async steer() { return 'steered'; },
      async collect() { return {}; },
      async stop() { return 'stopped'; },
    });
    const fleet = createWorkerFleet({
      store,
      policy: loadWorkerFleetPolicy(),
      drivers: ['subagent', 'hand', 'child-harness', 'ta'].map(driver),
    });
    const world = () => ({
      ...minimalWorld({
        stateRoot: join(dir, 'state'),
        localOrgan: 'subagent',
        cwd: join(dir, 'repo'),
        universe: 'test',
        envKeep: [],
      }),
      name: 'fixture-world',
      minimal: false,
      host: { hostname: 'fixture-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
      locations: { shell: 'fixture-shell', window: 'fixture-window' },
      area: { repo: 'world-repo', host: 'world-host' },
    });
    const handle = await startElan(req, {
      template: compiled,
      fleet,
      worldGuide: async () => world(),
      minimalWorld: world,
      memoryPort: () => null,
      secrets: () => null,
      skills: () => null,
      env: {},
      now,
      sleep: async ms => { clock += ms; await new Promise(r => setTimeout(r, 1)); },
      log: () => {},
      holder: `sample-${day}`,
    });
    if ('refused' in handle) { store.close(); return handle; }
    if (day === 2) await handle.note('injected external hint');
    return { handle, close: () => store.close() };
  };
  const now = () => new Date(`2026-12-${String(day).padStart(2, '0')}T23:59:59Z`);
  const clean = await runDailyCanary({ stateRoot: root, open, now, repo: () => repo });
  assert.equal(clean.status, 'done');
  assert.equal(clean.mode, 'live', 'expected live canary mode, observed shadow or missing mode');
  assert.equal(clean.completionRate, 1);
  assert.equal(clean.hints, 0);
  assert.equal(clean.hintFreeCompletionRate, 1);

  day = 2;
  const hinted = await runDailyCanary({ stateRoot: root, open, now, repo: () => repo });
  assert.equal(hinted.status, 'done');
  assert.equal(hinted.completionRate, 1);
  assert.ok((hinted.hints ?? 0) > 0);
  assert.equal(hinted.hintFreeCompletionRate, 0);

  day = 3;
  const missingHints = await runDailyCanary({
    stateRoot: root,
    now,
    repo: () => repo,
    open: async (...args) => {
      const opened = await open(...args);
      if ('refused' in opened) return opened;
      return { ...opened, handle: { ...opened.handle, done: opened.handle.done.then(r => ({ ...r, hints: undefined })) } };
    },
  });
  assert.equal(missingHints.completionRate, 1);
  assert.equal(missingHints.hints, null);
  assert.equal(missingHints.hintFreeCompletionRate, 0);

  const saved = readDailyCanary(root);
  assert.equal(saved.length, 3);
  ctx.recorder.event('m5.zero-base.canary', { rows: saved.map(r => ({ day: r.day, hints: r.hints, hintFree: r.hintFreeCompletionRate })) });
}

async function verifyQuotaResetResume(ctx: SimWorldScenarioContext) {
  const world = parse(readFileSync(join(import.meta.dir, '../supervisors/capsule-spot-union.facts.yaml'), 'utf8')) as {
    startedAt: string; hosts: string[]; captain: string; bodies: string[]; brain: string; base: string; branch: string; prUrl: string;
  };
  const policy = unionImplPolicy();
  const cases = ctx.seed % 2 ? (['recoverable', 'missing-reset'] as const) : (['missing-reset', 'recoverable'] as const);
  for (const mode of cases) {
    let now = Date.parse(world.startedAt);
    let head = world.base;
    let serial = 0;
    let faults = 0;
    let waits = 0;
    const reset = now + Math.min(10_000, policy.quota_wait_ms);
    const leases = new Set<string>();
    const seenLeases = new Set<string>();
    const calls: { role: string; at: number; base: string; brain: string }[] = [];
    const deliveries = new Map<string, string>();
    const root = join(ctx.universeRoot, `quota-${mode}`);
    const git = (args: readonly string[]) => {
      if (args[0] === 'rev-parse') return head;
      if (args[0] === 'ls-remote') return `${deliveries.get(args.at(-1)!)}\t${args.at(-1)}`;
      if (args[0] === 'rev-list') return '1';
      if (args[0] === 'diff') return 'change.ts\0';
      if (args[0] === 'merge') head = args.at(-1)!;
      return '';
    };
    const start = captainCodeStart(async () => { throw Error('Local fallback forbidden'); }, {
      code: () => true,
      source: () => ({ branch: world.branch, base: world.base }),
      localHost: world.captain,
      git,
      room: () => ({ slots: Object.fromEntries(world.hosts.map(h => [h, 1])), skipped: [] }),
      sleep: async () => {},
      remote: {
        leaseMs: 1,
        ready: async () => true,
        async run(_host, unit) {
          const role = /Union fixture-cell: (\w+)\./.exec(unit.goal)![1]!;
          calls.push({ role, at: now, base: unit.base!, brain: unit.brain! });
          if (role === 'review' && faults === 0) {
            faults++;
            const message = mode === 'missing-reset'
              ? 'Subscription quota exhausted'
              : `Subscription quota exhausted; resets at ${new Date(reset).toISOString()}`;
            return { state: 'finished', envelope: { state: 'failed', summary: message, id: 'quota', goal: unit.goal, lane: '', workerId: '', left: [] } };
          }
          const sha = (++serial).toString(16).padStart(40, '0');
          deliveries.set(`refs/heads/${unit.branch}`, sha);
          return {
            state: 'finished',
            envelope: {
              id: String(serial), goal: unit.goal, lane: '', workerId: String(serial), left: [],
              state: 'done', summary: 'done', pid: serial,
              measurement: { driver: 'child-harness', rss_mb: 1024, minutes: 60, source: 'synthetic' },
              answeredBy: [{ provider: world.bodies[role === 'review' ? 1 : 0]!, model: unit.brain! }],
              selectedBrain: { name: unit.brain!, model: unit.brain!, provider: world.bodies[role === 'review' ? 1 : 0]!, billing: 'subscription' },
              code: {
                kind: 'CODE', branch: unit.branch!, base: unit.base!, head: sha, files: ['change.ts'],
                tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' },
              },
            },
          };
        },
      },
    });
    const result = await runUnionImplementation(root, 'fixture-cell', 'Union change', {
      git,
      start,
      clock: {
        now: () => now,
        async wait(ms) {
          assert.equal(leases.size, 0, 'No writer lease may be retained during quota wait');
          waits++;
          now += ms;
        },
      },
      decompose: async () => ['research', 'make', 'make', 'verify', 'review'].map((role, i) => ({ id: `u${i}`, role, goal: role })),
      brain: (_role, _i, level = 0) => ({ family: world.bodies[level], model: `${world.brain}-${level}`, route: world.brain } as ElanBrain),
      door: {
        async open(need, _brain, launch) {
          assert.ok(!seenLeases.has(need.lease), 'A resumed member requires a fresh lease');
          seenLeases.add(need.lease);
          leases.add(need.lease);
          const handle = await launch();
          return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle };
        },
        release(_organ, lease) { assert.ok(leases.delete(lease)); },
      },
      pr: async () => 42,
      autopsy: async () => 'needs-human',
      accept: async (pr, pin) => ({ pr, head: pin, url: world.prUrl, mergeSha: pin, checks: 'green', landed: true }),
    }, `m5-zb-${mode}`);
    const receipts = readFileSync(join(root, 'union-receipts.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
    const quotaStates = receipts.filter(r => r.kind === 'union-quota').map(r => r.state);
    if (mode === 'recoverable') {
      assert.equal(result.ok, true);
      assert.equal(result.status, 'PASS');
      assert.deepEqual(quotaStates, ['waiting', 'resumed']);
      const reviews = calls.filter(c => c.role === 'review');
      assert.equal(reviews.length, 2);
      assert.equal(reviews[1]!.at, reset);
      assert.ok(waits > 0);
    } else {
      assert.equal(result.ok, false);
      assert.equal(result.status, 'PARTIAL');
      assert.equal(result.next, 'needs-human');
      assert.match(result.failure!, /Subscription quota cannot resume/);
      assert.deepEqual(quotaStates, []);
      assert.equal(waits, 0);
    }
  }
  ctx.recorder.event('m5.zero-base.quota-reset', { ok: true });
}

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const steps = ctx.seed % 2
    ? [() => verifyRealRunReceipt(ctx), () => verifyHintFreeCanary(ctx), () => verifyQuotaResetResume(ctx)]
    : [() => verifyQuotaResetResume(ctx), () => verifyHintFreeCanary(ctx), () => verifyRealRunReceipt(ctx)];
  for (const step of steps) await step();
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-ZERO-BASE-CODEX-REAL-TEST',
  title: 'Zero-base codex real-run receipt, hint-free daily canary, and quota reset resume',
  run,
}];
