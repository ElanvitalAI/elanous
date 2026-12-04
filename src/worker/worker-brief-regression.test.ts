import { expect, test } from 'bun:test';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createChildHarnessFleetDriver } from './fleet-child-harness.js';
import { createHandFleetDriver } from './fleet-hand.js';
import { createWorkerFleet, loadWorkerFleetPolicy } from './fleet.js';
import { WorkerRegistryStore } from '../nexus/worker-registry/store.js';
import { createSubagentFleetDriver } from './fleet-subagent.js';
import { createTaFleetDriver } from './fleet-ta.js';
import { createElanFleetDriver } from './fleet-elan.js';

test('fleet injects the selected custom policy into every driver', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'brief-policy-'));
  const store = new WorkerRegistryStore(':memory:');
  const source = readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8');
  const custom = 'CUSTOM 1 reproduce → 2 fix → 3 evidence';
  const policyPath = join(repo, 'worker-fleet.yaml');
  writeFileSync(policyPath, source.replace('1 reproduce: Run the done-when scene or failing test and paste the failing or missing output. Read the code on origin/main; do not trust the cell text as fact.', custom));
  const policy = loadWorkerFleetPolicy(policyPath);
  expect(policy.brief!.verifyHow).not.toBe(loadWorkerFleetPolicy().brief!.verifyHow);
  const goals: Record<string, string> = {};
  const child = createChildHarnessFleetDriver({
    git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
    start: (argv) => {
      goals.child = readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8');
      const p = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => true;
      setTimeout(() => p.emit('close', 1), 1);
      return p as unknown as ChildProcess;
    }, rssBytes: () => null,
  }, { salvagePushPolicy: null, afterDone: null });
  const hand = createHandFleetDriver(async (r) => { if (r.op === 'do') goals.hand = r.text; return { exitCode: 0, message: r.op === 'new' ? '{"pane":"p1"}' : 'ok' }; });
  const sub = createSubagentFleetDriver({ spawn: (r) => { goals.sub = r.goal; return { id: 's1', done: Promise.resolve({ ok: true, text: 'ok' }) }; }, steer: () => '', abort: () => true });
  const ta = createTaFleetDriver({ onLifecycle: () => () => {}, runTa: (async (r: { input?: { goal?: string } }) => { goals.ta = r.input?.goal ?? ''; throw new Error('fake'); }) as unknown as typeof import('../orchestrate/ta-worker.js').runTaWorker });
  const elan = createElanFleetDriver(async (r) => { goals.elan = r.goal ?? ''; return { refused: 'fake' }; });
  try {
    const fleet = createWorkerFleet({ store, policy, drivers: [child, hand, sub, ta, elan] });
    const goal = 'Fix gap\ncause: guessed';
    await fleet.spawn({ target: 'child-harness', owner: 'test', goal, params: { repo } });
    await fleet.spawn({ target: 'hand', owner: 'test', goal, params: { ws: 'w', cwd: repo } });
    await fleet.spawn({ target: 'subagent', owner: 'test', goal });
    await fleet.spawn({ target: 'ta', owner: 'test', goal, cellId: 'C1', params: { graph: 'fake' } });
    await fleet.spawn({ target: 'elan', owner: 'test', goal });
    const hash = (s: string) => createHash('sha256').update(s).digest('hex');
    for (const name of ['child', 'hand', 'sub', 'ta', 'elan']) {
      const block = /<!-- verify_how -->\n([\s\S]*?)\n<!-- \/verify_how -->/.exec(goals[name] ?? '')?.[1];
      expect(block).toBe(policy.brief!.verifyHow);
      expect(hash(block!)).toBe(hash(policy.brief!.verifyHow));
      expect(goals[name]).toContain('## unverified hypothesis\ncause: guessed');
    }
  } finally { store.close(); rmSync(repo, { recursive: true, force: true }); }
});

test('child and hand receive identical policy verification and quarantine guessed causes', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'worker-brief-regression-'));
  const policy = loadWorkerFleetPolicy();
  const goal = 'Fix the gap\ncause: guessed\n원인: 추측\nDone when: green';
  let childGoal = '';
  let handGoal = '';
  try {
    const child = createChildHarnessFleetDriver({
      git: (_cwd, args) => args[0] === 'rev-parse' ? 'base0\n' : '',
      start: (argv) => {
        childGoal = readFileSync(argv[argv.indexOf('--feature-file') + 1]!, 'utf8');
        const process = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
        process.stdout = new EventEmitter(); process.stderr = new EventEmitter(); process.kill = () => true;
        setTimeout(() => process.emit('close', 1), 1);
        return process as unknown as ChildProcess;
      },
      rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    const hand = createHandFleetDriver(async (request) => {
      if (request.op === 'do') handGoal = request.text;
      return { exitCode: 0, message: request.op === 'new' ? '{"pane":"p1"}' : 'ok' };
    });
    const { brief: _brief, ...legacyPolicy } = policy;
    const store = new WorkerRegistryStore(':memory:');
    try {
      const fleet = createWorkerFleet({ store, policy: legacyPolicy, drivers: [child, hand] });
      const childResult = await fleet.spawn({ target: 'child-harness', goal, owner: 'test', params: { repo } });
      const handResult = await fleet.spawn({ target: 'hand', goal, owner: 'test', params: { ws: 'test', cwd: repo } });
      expect(childResult.ok).toBe(true);
      expect(handResult.ok).toBe(true);
    } finally { store.close(); }
    const extract = (text: string) => /<!-- verify_how -->\n([\s\S]*?)\n<!-- \/verify_how -->/.exec(text)?.[1];
    const childBlock = extract(childGoal);
    const handBlock = extract(handGoal);
    expect(childBlock).toBeDefined();
    expect(handBlock).toBeDefined();
    const yaml = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/worker-fleet.yaml'), 'utf8')) as { brief: { verify_how: string } };
    expect(childBlock).toBe(yaml.brief.verify_how);
    expect(handBlock).toBe(yaml.brief.verify_how);
    const hash = (text: string) => createHash('sha256').update(text).digest('hex');
    expect(hash(childBlock!)).toBe(hash(handBlock!));
    for (const text of [childGoal, handGoal]) {
      expect(text).toContain('Fix the gap\nDone when: green');
      expect(text).toContain('## unverified hypothesis\ncause: guessed\n원인: 추측');
    }
  } finally { rmSync(repo, { recursive: true, force: true }); }
});
