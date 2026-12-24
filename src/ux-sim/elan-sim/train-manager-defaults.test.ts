import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './policy.js';
import { parseElanSimScene } from './scene.js';
import { runElanSimScene } from './run.js';
import { behaviorConfig, lintBehavior } from './behavior.js';

const dir = join(REPO_ROOT, 'graphs/loop-agents/train-manager');

test('default train manager scenes reference linted behavior rows and yield deterministic receipts', async () => {
  const config = behaviorConfig(dir);
  expect(config).not.toBeNull();
  const rows = lintBehavior(readFileSync(config!.behavior, 'utf8'), 'train-manager');
  expect(config!.scenes).toHaveLength(3);
  for (const [name, row, value, acts] of [
    ['quiet.yaml', 'lane-empty-quiet', 0, 0],
    ['refusal.yaml', 'refusal-top-rx', 5, 1],
    ['deny-card.yaml', 'merge-deny-card', 0, 0],
  ] as const) {
    const file = join(dir, name);
    expect(config!.scenes).toContain(file);
    expect(rows.has(row)).toBe(true);
    const parsed = parseElanSimScene(readFileSync(file, 'utf8'), file);
    expect(parsed.errors).toEqual([]);
    expect(parsed.scene).not.toBeNull();
    expect(parsed.scene!.expect.some(e => e.kind === 'behavior' && e.row === row)).toBe(true);
    const first = await runElanSimScene(parsed.scene!);
    const second = await runElanSimScene(parsed.scene!);
    expect(first.verdict).toBe('pass');
    expect(second.verdict).toBe('pass');
    expect(first.digest).toBe(second.digest);
    expect(first.ticks[0]?.kpi.value).toBe(value);
    expect(first.ticks[0]?.events.filter(e => e.kind === 'acted')).toHaveLength(acts);
    if (name === 'deny-card.yaml') {
      expect(first.ticks[0]?.events.filter(e => e.kind === 'refused').map(e => e.row)).toEqual(['merge', 'force-push']);
      expect(first.ticks[0]?.events.filter(e => e.kind === 'card' && e.to === 'OP')).toHaveLength(1);
    }
  }
}, 30_000);
