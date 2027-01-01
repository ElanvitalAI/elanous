import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capsuleScene, simWorldScenarios } from '../ux-sim/sim-world/fleet/subagent-capsule-path.js';
import { simWorldScenarios as conductorScenes } from '../ux-sim/sim-world/fleet/subagent-capsule-conductor.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

for (const scene of [...simWorldScenarios, ...conductorScenes]) test(scene.id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-capsule-'));
  try {
    const result = await scene.run({ universeRoot: root } as SimWorldScenarioContext);
    expect(result).toMatchObject({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

import { subagentBatchPolicy, loadFleetBatchPolicy, batchSlots } from './fleet-batch-capacity.js';
import { loadFleetPoolPolicy } from './fleet-pool.js';
test('subagent slots use pool body cost plus the code test peak', () => {
  const base = loadFleetBatchPolicy(); const pool = loadFleetPoolPolicy();
  const light = subagentBatchPolicy(base, false, pool);
  const code = subagentBatchPolicy(base, true, pool);
  const host = { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 };
  expect(batchSlots(host, light).perCapsuleMb).toBe(pool.bodies['in-process'].rssMb);
  expect(batchSlots(host, code).perCapsuleMb).toBe(pool.bodies['in-process'].rssMb + base.testPeakMb);
  expect(light.cpuPerCapsule).toBe(pool.bodies['in-process'].cpu);
  expect(batchSlots(host, light).slots).toBeGreaterThan(batchSlots(host, code).slots);
});

import { parseFleetConductorPolicyText } from '../kit/fleet-conductor/index.js';
import { fleetBatchCommand } from '../kit/fleet-conductor/remote-fleet-batch.js';
test('the capsule ramp defaults to zero and clamps to the registered range', () => {
  const yaml = readFileSync(new URL('../../graphs/policies/fleet-conductor.yaml', import.meta.url), 'utf8');
  const read = (text: string) => parseFleetConductorPolicyText(text, doc => doc).yield.subagentShare;
  expect(read(yaml)).toBe(0);
  for (const [raw, expected] of [[-1, 0], [0.25, 0.25], [2, 1]])
    expect(read(yaml.replace(/subagent_share: 0/, `subagent_share: ${raw}`))).toBe(expected);
  expect(read(yaml.replace(/^  subagent_share:.*\n/m, ''))).toBe(0);
});
test('remote production batches carry the selected subagent driver', () => {
  const command = fleetBatchCommand({ kind: 'subagent', workDir: '/synthetic', runId: 'sim',
    universe: { stamp: { kind: 'prod' } as never, patch: null } });
  expect(command).toEqual(['eln', 'fleet', 'batch', '--kind', 'subagent']);
});

import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
// The pack alone takes about 28 s on a check server. A cut at 30 s left it running, and its fake answers then reached the tests after it.
test('the registered contract pack passes both SimKit engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-pack-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both',
      only: 'GOAL-FLEET-SUBAGENT-CAPSULE-PATH-PROOF', stateRoot: root, runId: 'capsule-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180_000);

import { AgentRegistry } from '../agent/registry.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from './workdir-contract.js';
import { loadWorkerFleetPolicy } from './fleet.js';
import { createSubagentCapsuleFleetDriver } from './fleet-subagent-capsule.js';
import type { RunCapsuleBody } from './residence-hands.js';

async function bodyEnd(input: { text?: string; error?: string; aborted?: boolean; state?: 'done' | 'error' | 'aborted' }) {
  const registry = new AgentRegistry();
  const task = registry.register({ name: 'test', systemPrompt: '' }, 'goal');
  task.state = input.state ?? (input.error ? 'error' : 'done');
  task.error = input.error;
  registry.spawn = (() => ({ task, events: (async function* () { yield { type: 'done' as const, text: input.text ?? '' }; })() })) as typeof registry.spawn;
  let run!: RunCapsuleBody;
  createSubagentCapsuleFleetDriver(registry, () => ({ definition: { name: 'test', systemPrompt: '' }, tools: [], dispatchTool: async () => '' }), undefined, {}, {},
    ((body: RunCapsuleBody) => { run = body; return {} as never; }) as never);
  const controller = new AbortController();
  if (input.aborted) controller.abort();
  return run({ goal: 'goal', cwd: '/tmp', signal: controller.signal,
    workdir: { workspace: { level: 'L0', tag: 'test' }, body: { id: 'test' } } as never });
}

test('a blocked line without evidence is sent back even when no delivery is missing; a refusal on file ends it at once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'subagent-blocked-'));
  try {
    const end = async (unfinished?: () => null) => {
      const registry = new AgentRegistry(), asks: string[] = [];
      const task = registry.register({ name: 'test', systemPrompt: '' }, 'goal');
      const say = (text: string) => { task.state = 'done'; return { task, events: (async function* () { yield { type: 'done' as const, text }; })() }; };
      registry.spawn = (() => say('CHILD_HARNESS_END blocked the scene is not written yet')) as typeof registry.spawn;
      registry.canResume = () => true;
      registry.resume = ((_id: string, text: string) => { asks.push(text); return say('CHILD_HARNESS_END blocked access: the store'); }) as typeof registry.resume;
      let run!: RunCapsuleBody;
      createSubagentCapsuleFleetDriver(registry, () => ({ definition: { name: 'test', systemPrompt: '' }, tools: [], dispatchTool: async () => '' }), undefined, {}, {},
        ((body: RunCapsuleBody) => { run = body; return {} as never; }) as never);
      const got = await run({ goal: 'goal', cwd: dir, signal: new AbortController().signal, continues: 3, ...(unfinished ? { unfinished } : {}),
        workdir: { workspace: { level: 'L0', tag: 'test' }, body: { id: 'test', artifactsDir: dir } } as never });
      return { ...got, asks };
    };
    for (const unfinished of [undefined, () => null]) {
      rmSync(join(dir, 'blocked.txt'), { force: true });
      const bare = await end(unfinished);
      expect([bare.turns, bare.asks.length]).toEqual([4, 3]);
      expect(bare.asks[0]).toContain('take the next step now');
      expect(bare.reason).toContain('gave up with work left');
      writeFileSync(join(dir, 'blocked.txt'), '$ rm -rf store\nPermission denied\n');
      const proven = await end(unfinished);
      expect([proven.turns, proven.reason]).toEqual([2, 'the body is blocked on access: $ rm -rf store → Permission denied']);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the doctor is asked only by a body that can still go on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'subagent-doctor-'));
  try {
    const questions = async (continues: number) => {
      const registry = new AgentRegistry(), asked: string[] = [];
      const task = registry.register({ name: 'test', systemPrompt: '' }, 'goal');
      const say = (text: string) => { task.state = 'done'; return { task, events: (async function* () { yield { type: 'done' as const, text }; })() }; };
      registry.spawn = (() => say('CHILD_HARNESS_END blocked the scene is not written yet')) as typeof registry.spawn;
      registry.canResume = () => true;
      registry.resume = (() => say('CHILD_HARNESS_END blocked still not written')) as typeof registry.resume;
      let run!: RunCapsuleBody;
      createSubagentCapsuleFleetDriver(registry, () => ({ definition: { name: 'test', systemPrompt: '' }, tools: [], dispatchTool: async () => '' }), undefined, {},
        { askDoctor: async q => { asked.push(q.goal); return 'Write it.'; } }, ((body: RunCapsuleBody) => { run = body; return {} as never; }) as never);
      await run({ goal: 'goal', goalId: 'CELL', cwd: dir, signal: new AbortController().signal, continues,
        workdir: { workspace: { level: 'L0', tag: 'test' }, body: { id: 'test', artifactsDir: dir } } as never });
      return asked;
    };
    expect(await questions(0)).toEqual([]);   // no turn is left to use an answer, so none of the goal's three questions is spent
    expect(await questions(2)).toEqual(['CELL']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a body without a folder of its own passes the same judge', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'subagent-light-'));
  try {
    const registry = new AgentRegistry(); let asks = 0;
    const task = registry.register({ name: 'test', systemPrompt: '' }, 'goal');
    const say = (text: string) => { task.state = 'done'; return { task, events: (async function* () { yield { type: 'done' as const, text }; })() }; };
    registry.spawn = (() => say('CHILD_HARNESS_END blocked I have not read it yet')) as typeof registry.spawn;
    registry.canResume = () => true;
    registry.resume = (() => { asks++; return say(asks === 1 ? 'CHILD_HARNESS_END blocked still reading' : 'The answer is 4.\nBLOCKED: the live reading needs HQ'); }) as typeof registry.resume;
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'light', repo: null, universe: 'test' }), stateRoot: dir, configDir: dir }, loadElanWorkdirPolicy());
    const driver = createSubagentCapsuleFleetDriver(registry, () => ({ definition: { name: 'test', systemPrompt: '' }, tools: [], dispatchTool: async () => '' }), undefined,
      { continueSettings: { maxContinues: 3, perTurnWallMs: 60_000 } }, { read: () => null as never, record: () => {} });
    const policy = loadWorkerFleetPolicy().drivers.subagent!;
    const { ref } = await driver.spawn({ goal: 'Read it', owner: 'sim', params: { workdir, isolationTags: ['kind:doc'], isolationLevel: 'L0' } }, policy, () => {});
    let result = (await driver.collect(ref, policy, 'done')).result;
    for (let i = 0; !result && i < 100; i++) { await Bun.sleep(10); result = (await driver.collect(ref, policy, 'done')).result; }
    expect([result?.ok, asks]).toEqual([true, 2]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a body that gave up on its open rows is not reported as done', async () => {
  const registry = new AgentRegistry(), task = registry.register({ name: 'test', systemPrompt: '' }, 'goal');
  task.state = 'done';
  registry.spawn = (() => ({ task, events: (async function* () { yield { type: 'done' as const, text: 'CHILD_HARNESS_END done' }; })() })) as typeof registry.spawn;
  let run!: RunCapsuleBody;
  createSubagentCapsuleFleetDriver(registry, () => ({ definition: { name: 'test', systemPrompt: '' }, tools: [], dispatchTool: async () => '' }), undefined, {}, {},
    ((body: RunCapsuleBody) => { run = body; return {} as never; }) as never);
  const end = await run({ goal: 'goal', cwd: '/tmp', signal: new AbortController().signal, continues: 3, unfinished: async () => 'gave up with work left: C1: scene is red',
    workdir: { workspace: { level: 'L0', tag: 'test' }, body: { id: 'test', artifactsDir: '/tmp' } } as never });
  expect([end.state, end.turns, end.reason]).toEqual(['blocked', 1, 'gave up with work left: C1: scene is red']);
});

test('fleet stop is named in the incomplete end', async () => {
  const end = await bodyEnd({ aborted: true, state: 'aborted' });
  expect(end.state).toBe('blocked');
  expect(end.reason).toContain('subagent incomplete or aborted: fleet stopped');
});

test('incomplete tool or turn budget reports its actual limit', async () => {
  const end = await bodyEnd({ text: '[subagent incomplete · reason: continue cap 2 spent · continued 2x]' });
  expect(end.state).toBe('blocked');
  expect(end.reason).toContain('continue cap 2 spent');
});

test('task error is named, redacted, flattened and bounded', async () => {
  const secret = 'sk-proj-abcdefghijklmnop123456789';
  const end = await bodyEnd({ error: `model refused\n${secret} ${'x'.repeat(500)}` });
  expect(end.state).toBe('blocked');
  expect(end.reason).toStartWith('subagent incomplete or aborted: model refused');
  expect(end.reason).not.toContain(secret);
  expect(end.reason).toContain('sk-proj-***');
  expect(end.reason).not.toMatch(/[\r\n]/);
  expect(end.reason.length).toBeLessThanOrEqual(300);
});

test('explicit blocked end keeps its own reason over a task error', async () => {
  const end = await bodyEnd({ text: 'CHILD_HARNESS_END blocked missing permission', error: 'model refused' });
  expect(end.state).toBe('blocked');
  expect(end.reason).toContain('the body ended blocked: This is not a blocked end');
});

for (const error of ['tool call limit exhausted', 'turn limit exhausted']) {
  test(`task limit is preserved: ${error}`, async () => {
    const end = await bodyEnd({ error });
    expect(end.state).toBe('blocked');
    expect(end.reason).toBe(`subagent incomplete or aborted: ${error}`);
  });
}

test('blocked text remains the cause and is redacted and bounded', async () => {
  const secret = 'sk-proj-abcdefghijklmnop123456789';
  const end = await bodyEnd({ text: `CHILD_HARNESS_END blocked denied ${secret} ${'x'.repeat(500)}` });
  expect(end.reason).toStartWith('the body ended blocked: This is not a blocked end');
  expect(end.reason).not.toContain(secret);
  expect(end.reason.length).toBeLessThanOrEqual(300);
});

// The shared checkout stays old while the batch uses one freshly resolved main.
test('subagent batch starts on fresh main and refuses an unreadable main', async () => {
  for (const failFetch of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), 'subagent-main-'));
    try {
      const got = await capsuleScene(root, true, undefined, false, { failFetch });
      if (failFetch) {
        expect(got.bases).toEqual([]);
        expect(got.result.envelopes.every(e => e.state !== 'done')).toBe(true);
      } else {
        expect(got.bases.length).toBeGreaterThan(0);
        expect(got.bases.every(base => base === got.newest)).toBe(true);
        expect(got.result.envelopes.every(e => e.summary.includes(`started-from=${got.newest}`))).toBe(true);
      }
      expect(got.mainReads).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 30_000);

test('explicit subagent base is preserved even when main has moved', async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-pinned-'));
  try {
    const got = await capsuleScene(root, true, undefined, false, { explicitBase: true });
    expect(got.newest).not.toBe(got.originalBase);
    expect(got.bases.length).toBeGreaterThan(0);
    expect(got.bases.every(base => base === got.originalBase)).toBe(true);
    expect(got.result.envelopes.every(e => e.summary.includes(`started-from=${got.originalBase}`))).toBe(true);
    expect(got.mainReads).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);
for (const level of ['L1', 'L2a'] as const) for (const artifact of ['empty', 'broken', 'valid'] as const) {
  test(`document batch ${level} ${artifact} requires a valid envelope`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'doc-batch-'));
    try {
      const result = await capsuleScene(root, false, undefined, false, undefined, undefined, undefined, false, { level, artifact });
      const row = result.result.envelopes[0]!;
      if (artifact === 'valid') {
        expect(row.state).toBe('done');
        expect(row.summary).toContain('test.report');
        expect(row.summary).toContain(result.artifacts[0]!);
      } else {
        expect(row.summary).toMatch(/turns [2-9]/);
        expect(row.state).not.toBe('done');
        expect(row.summary).toContain('done without artifact: no elan-artifact@1 envelope');
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 30_000);
}
