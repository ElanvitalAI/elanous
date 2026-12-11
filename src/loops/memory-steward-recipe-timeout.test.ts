// LOOP-AGENT-TICK-STALL-AUTOHEAL (12-11): memory-steward stalled 8 h (12-10 11:08Z → 19:02Z) because its hourly trigger tick
// (measured 121–125 s at load 66–80) was killed at the 180 s recipe timeout every window. Pin the recipe to the peer agent-tick budget.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = resolve(import.meta.dir, '../..');
type Recipe = { command?: string; timeout_ms?: number };
const recipes = parseYaml(readFileSync(join(REPO_ROOT, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, Recipe>;

describe('memory-steward agent tick recipe budget', () => {
  test('memory-steward-agent-tick runs with the peer v2 agent-tick budget (600 s), not 180 s', () => {
    const ms = recipes['memory-steward-agent-tick'];
    expect(ms?.command).toContain('loop agent memory-steward tick');
    expect(ms?.timeout_ms).toBe(600000);
    for (const peer of ['dsp-agent-tick', 'release-rocket-agent-tick', 'train-manager-agent-tick']) {
      expect(ms!.timeout_ms!).toBeGreaterThanOrEqual(recipes[peer]!.timeout_ms!);
    }
  });
});
