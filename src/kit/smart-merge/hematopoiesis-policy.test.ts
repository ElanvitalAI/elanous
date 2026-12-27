import { describe, expect, test } from 'bun:test';
import { oldFormText } from '../../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadHematopoiesisPolicy } from './index.js';

const source = oldFormText(readFileSync(new URL('../../../graphs/elans/hematopoiesis.yaml', import.meta.url), 'utf8'), fileURLToPath(new URL('../../../graphs/elans/hematopoiesis.yaml', import.meta.url)));

const loadText = (text: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'hematopoiesis-policy-'));
  try {
    const path = join(dir, 'policy.yaml');
    writeFileSync(path, text);
    return loadHematopoiesisPolicy(path);
  } finally { rmSync(dir, { recursive: true, force: true }); }
};

describe('hematopoiesis policy', () => {
  test('loads the actual declaration', () => {
    expect(loadHematopoiesisPolicy().recipes.map(r => r.push_to_pr)).toEqual([false, false, false, false]);
  });

  test('rejects every missing required policy and recipe key', () => {
    const original = parse(source);
    for (const key of ['schema', 'owner', 'pool', 'stem', 'progenitors', 'cytokines', 'recipes']) {
      const policy = structuredClone(original);
      delete policy[key];
      expect(() => loadText(stringify(policy))).toThrow();
    }
    for (const [section, keys] of Object.entries({ pool: ['hosts', 'refuse_hosts', 'max_jobs_per_cell', 'reset_on_release', 'reset_failure'], stem: ['min', 'max', 'needs', 'excludes'], cytokines: ['writer', 'formula', 'upper_bounds', 'idle_zero_minutes', 'signals'] })) {
      for (const key of keys) {
        const policy = structuredClone(original);
        delete policy[section][key];
        expect(() => loadText(stringify(policy))).toThrow();
      }
    }
    for (const key of ['id', 'lineage', 'needs', 'tools', 'brain', 'rights', 'supervisor', 'input_schema', 'output', 'max_wall_min']) {
      const policy = structuredClone(original);
      delete policy.recipes[0][key];
      expect(() => loadText(stringify(policy))).toThrow();
    }
  });

  test('defaults only omitted push_to_pr to false and preserves explicit values', () => {
    const policy = parse(source);
    policy.recipes[0].push_to_pr = true;
    const result = loadText(stringify(policy));
    expect(result.recipes.map((r) => r.push_to_pr)).toEqual([true, false, false, false]);
    policy.recipes[0].push_to_pr = 'false';
    expect(() => loadText(stringify(policy))).toThrow();
  });
});
