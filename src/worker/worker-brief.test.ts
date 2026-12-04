import { expect, test } from 'bun:test';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createHandFleetDriver } from './fleet-hand.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from './fleet-child-harness.js';
import { createSubagentFleetDriver } from './fleet-subagent.js';
import { createTaFleetDriver } from './fleet-ta.js';
import { createElanFleetDriver } from './fleet-elan.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from './fleet.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { loadFleetBatchPolicy, runFleetBatch } from './fleet-batch.js';
import { buildWorkerBrief } from './worker-brief.js';

test('TA briefs the final merged goal when the top-level goal is empty', async () => {
  const policy = { ...loadWorkerFleetPolicy(), brief: { verifyHow: 'custom TA verify' } };
  let received = '';
  const ta = createTaFleetDriver({ onLifecycle: () => () => {}, runTa: (async (request: { input?: { goal?: string } }) => {
    received = request.input?.goal ?? ''; throw new Error('fake end');
  }) as unknown as typeof import('../orchestrate/ta-worker.js').runTaWorker });
  await ta.spawn({ goal: '', owner: 'test', cellId: 'C1', params: { graph: 'fake.yaml', input: { goal: 'actual goal' } } }, policy.drivers.ta!, () => {}, policy);
  expect(received).toContain('actual goal');
  expect(received).toContain(policy.brief!.verifyHow);
});

test('a goal without cause lines is preserved verbatim', () => {
  const policy = loadWorkerFleetPolicy();
  const goal = 'Goal: fix\nDone when: the scene passes\nKeep the existing behavior.';
  expect(buildWorkerBrief({ owner: 'test', goal }, policy)).toBe(`${goal}\n\n<!-- verify_how -->\n${policy.brief!.verifyHow}\n<!-- /verify_how -->`);
});

test('fenced YAML stays byte-for-byte intact while outside cause lines move', () => {
  const policy = loadWorkerFleetPolicy();
  const fenced = '```yaml\n## unverified hypothesis\nexample:\n  cause: value\n```';
  const result = buildWorkerBrief({ owner: 'test', goal: `Goal\n${fenced}\ncause: guess\n원인: 추측` }, policy);
  expect(result).toContain(`Goal\n${fenced}\n\n## unverified hypothesis\ncause: guess\n원인: 추측`);
});

test('fake child and hand deliver the same YAML verify_how, with guessed causes quarantined', async () => {
  const policy = loadWorkerFleetPolicy();
  const yaml = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8')) as { brief: { verify_how: string } };
  const repo = mkdtempSync(join(tmpdir(), 'brief-scene-'));
  const goal = 'Goal: fix\nDone when: green\ncause: guessed\n원인: 추측\nConstraint: preserve\n\n## unverified hypothesis\ncause: earlier guess';
  let childGoal = ''; let handGoal = ''; let subGoal = '';
  const host: ChildHarnessHost = {
    git: (_cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
      return args[0] === 'rev-parse' ? 'base0\n' : '';
    },
    start(argv) {
      childGoal = readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8');
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
      setTimeout(() => { child.stdout.emit('data', Buffer.from('{"stage":"gate-failed","ok":false}\n')); child.emit('close', 0); }, 1);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
  };
  try {
    const child = createChildHarnessFleetDriver(host, { salvagePushPolicy: null, afterDone: null });
    await child.spawn({ goal, owner: 'test', params: { repo } }, policy.drivers['child-harness']!, () => {});
    const hand = createHandFleetDriver(async (request) => {
      if (request.op === 'do') handGoal = request.text;
      return { exitCode: 0, message: request.op === 'new' ? '{"pane":"p1"}' : 'ok' };
    });
    await hand.spawn({ goal, owner: 'test', params: { ws: 'w', cwd: repo } }, policy.drivers.hand!, () => {});
    const sub = createSubagentFleetDriver({ spawn: (input) => { subGoal = input.goal; return { id: 's', done: Promise.resolve({ ok: true, text: 'done' }) }; }, steer: () => '', abort: () => true });
    await sub.spawn({ goal, owner: 'test' }, policy.drivers.subagent!, () => {});
    let taGoal = ''; let elanGoal = '';
    const ta = createTaFleetDriver({ onLifecycle: () => () => {}, runTa: (async (request: { input?: { goal?: string } }) => {
      taGoal = request.input?.goal ?? ''; throw new Error('fake end');
    }) as unknown as typeof import('../orchestrate/ta-worker.js').runTaWorker });
    await ta.spawn({ goal, owner: 'test', cellId: 'C1', params: { graph: 'fake.yaml' } }, policy.drivers.ta!, () => {});
    const elan = createElanFleetDriver(async (request) => { elanGoal = request.goal ?? ''; return { refused: 'fake end' }; });
    await expect(elan.spawn({ goal, owner: 'test' }, policy.drivers.elan!, () => {})).rejects.toThrow('fake end');
    const extract = (text: string) => /<!-- verify_how -->\n([\s\S]*?)\n<!-- \/verify_how -->/.exec(text)?.[1];
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    for (const text of [childGoal, handGoal, subGoal, taGoal, elanGoal]) {
      expect(text.match(/<!-- verify_how -->/g)?.length).toBe(1);
      expect(text.match(/^## unverified hypothesis$/gm)?.length).toBe(1);
      expect(text).toContain('cause: earlier guess');
      expect(extract(text)).toBe(yaml.brief.verify_how);
      expect(hash(extract(text)!)).toBe(hash(yaml.brief.verify_how));
      expect(text).toContain('Goal: fix\nDone when: green\nConstraint: preserve');
      expect(text).toContain('## unverified hypothesis\ncause: guessed\n원인: 추측');
    }
    expect(yaml.brief.verify_how).toMatch(/1 reproduce:[\s\S]*2 fix:[\s\S]*3 evidence:[\s\S]*same HEAD/);
    expect(yaml.brief.verify_how).toContain('raw output');
    expect(yaml.brief.verify_how).toContain('Do not state a cause you have not reproduced');
    expect(buildWorkerBrief({ goal: handGoal, owner: 'test' }, policy)).toBe(handGoal);
    const store = new WorkerRegistryStore(':memory:');
    try {
      const fleet = createWorkerFleet({ store, drivers: [child] });
      childGoal = '';
      const batch = await runFleetBatch({ goals: [{ goal }], kind: 'child-harness', params: { repo }, fleet,
        host: { hostname: 'worker', totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 },
        policy: { ...loadFleetBatchPolicy(), pollMs: 1 }, sleep: () => new Promise((resolve) => setTimeout(resolve, 2)) });
      expect(batch.envelopes[0]?.state).toBe('failed');
      expect(extract(childGoal)).toBe(yaml.brief.verify_how);
      expect(childGoal).toContain('## unverified hypothesis\ncause: guessed\n원인: 추측');
    } finally { store.close(); }
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
