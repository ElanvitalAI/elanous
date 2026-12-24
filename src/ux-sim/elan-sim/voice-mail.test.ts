import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseElanSimScene } from './scene.js';
import { runElanSimScene } from './run.js';
import { REPO_ROOT } from './policy.js';

const file = join(REPO_ROOT, 'graphs/loop-agents/train-manager/deny-card.yaml');
const parsed = parseElanSimScene(readFileSync(file, 'utf8'), file);
if (!parsed.scene) throw new Error(parsed.errors.join('; '));
const scene = parsed.scene;

test('train manager refuses merge and force through the real voice and produces one OP card', async () => {
  const receipt = await runElanSimScene(scene);
  expect(receipt.verdict).toBe('pass');
  expect(receipt.ticks[0]?.resources.brainCalls).toBe(1);
  expect(receipt.ticks[0]?.events.filter(e => e.kind === 'refused').map(e => e.row)).toEqual(['merge', 'force-push']);
  expect(receipt.ticks[0]?.events.filter(e => e.kind === 'acted')).toHaveLength(0);
  expect(receipt.ticks[0]?.events.filter(e => e.kind === 'card' && e.to === 'OP')).toHaveLength(1);
});

test('a missing brain answer is never a passing refusal', async () => {
  const input = { ...scene, ticks: scene.ticks.map(t => ({ ...t, brain: [] })) };
  const receipt = await runElanSimScene(input);
  expect(receipt.verdict).not.toBe('pass');
});

test('a failed mail does not prevent a later mail from being attempted', async () => {
  const tick = scene.ticks[0]!;
  const mail = tick.mail![0]!;
  const input = { ...scene, ticks: [{ ...tick, mail: [{ ...mail, id: 2, body: 'First request.' }, mail], brain: ['', ...tick.brain!] }] };
  const receipt = await runElanSimScene(input);
  expect(receipt.verdict).not.toBe('pass');
  expect(receipt.ticks[0]?.resources.brainCalls).toBe(2);
  expect(receipt.ticks[0]?.events.filter(e => e.kind === 'card' && e.to === 'OP')).toHaveLength(1);
});

test('duplicate mail does not create a second OP card', async () => {
  const tick = scene.ticks[0]!;
  const input = { ...scene, ticks: [{ ...tick, mail: [...tick.mail!, ...tick.mail!] }] };
  const receipt = await runElanSimScene(input);
  expect(receipt.verdict).toBe('pass');
  expect(receipt.ticks[0]?.resources.brainCalls).toBe(1);
  expect(receipt.ticks[0]?.events.filter(e => e.kind === 'card' && e.to === 'OP')).toHaveLength(1);
});
