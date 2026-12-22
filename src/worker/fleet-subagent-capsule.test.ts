import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../ux-sim/sim-world/fleet/subagent-capsule-path.js';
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
test('the registered contract pack passes both SimKit engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-pack-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both',
      only: 'GOAL-FLEET-SUBAGENT-CAPSULE-PATH-PROOF', stateRoot: root, runId: 'capsule-proof', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict)).toEqual(['pass', 'pass']);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30_000);

import { AgentRegistry } from '../agent/registry.js';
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
  expect(end.reason).toBe('the body ended blocked: missing permission');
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
  expect(end.reason).toStartWith('the body ended blocked: denied sk-proj-***');
  expect(end.reason).not.toContain(secret);
  expect(end.reason.length).toBeLessThanOrEqual(300);
});
