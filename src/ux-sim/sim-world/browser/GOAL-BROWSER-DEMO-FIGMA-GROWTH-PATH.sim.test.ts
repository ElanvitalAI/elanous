import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserGrowthPathFrame, loadGrowthPathPolicy } from './browser-demo-figma-growth-path.js';
import { simWorldScenarios } from './GOAL-BROWSER-DEMO-FIGMA-GROWTH-PATH.js';

const POLICY = join(import.meta.dir, '../../../../graphs/policies/browser-demo-figma-growth-path.yaml');
const DOC = 'docs/conductor/BROWSER-DEMO-FIGMA-GROWTH-PATH.md';
const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/browser/goal-browser-demo-figma-growth-path.json'), 'utf8'));

for (const scene of simWorldScenarios) test(scene.id, async () => {
  expect(expected.entries[`browser/${scene.id}`].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'browser-growth-path-'));
  try {
    const result = await scene.run({ universeRoot: root, recorder: { event() {} } } as never);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the happy path publishes exactly one figma frame url', () => {
  const frame = browserGrowthPathFrame(loadGrowthPathPolicy(POLICY));
  const page = readFileSync(join(import.meta.dir, '../../../../', DOC), 'utf8');
  expect(frame.ok).toBe(true);
  if (!frame.ok) return;
  expect(frame.frameUrl).toBe('https://www.figma.com/design/xq2JyLt9fBEwMAKJjhDdi0?node-id=193-3');
  expect(page).toContain(frame.frameUrl);
  expect(frame.stageIds).toEqual(['door', 'fill', 'agent', 'recipe', 'safety']);
});

test('repair off: a row below the minimum is the empty-row refusal', () => {
  const policy = loadGrowthPathPolicy(POLICY);
  const frame = browserGrowthPathFrame({ ...policy, stages: policy.stages.slice(0, policy.minStages - 1) });
  expect(frame).toEqual({ ok: false, reason: 'empty-row' });
});

test('a stale file key is not a frame link', () => {
  const policy = loadGrowthPathPolicy(POLICY);
  const frame = browserGrowthPathFrame({ ...policy, fileKey: 'not a key' });
  expect(frame).toEqual({ ok: false, reason: 'bad-policy' });
});
