import { describe, expect, test } from 'bun:test';
import { oldFormText } from '../../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { parseAndValidateHematopoiesisPolicy } from './policy.js';

const POLICY_SOURCE = oldFormText(readFileSync(new URL('../../../graphs/elans/hematopoiesis.yaml', import.meta.url), 'utf8'), fileURLToPath(new URL('../../../graphs/elans/hematopoiesis.yaml', import.meta.url)));

function withTempPolicy<T>(mutate: (doc: Record<string, any>) => void, fn: (path: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'elan-stem-policy-'));
  try {
    const doc = parse(POLICY_SOURCE) as Record<string, any>;
    mutate(doc);
    const file = join(dir, 'hematopoiesis.yaml');
    writeFileSync(file, stringify(doc));
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('ELAN-HSC-POOL-2: parseAndValidateHematopoiesisPolicy', () => {
  test('parses and validates the repository hematopoiesis.yaml declaration', () => {
    const raw = parse(POLICY_SOURCE) as Record<string, any>;
    const { policy, stem } = parseAndValidateHematopoiesisPolicy();
    expect(policy.schema).toBe('hematopoiesis/1');
    expect(Object.keys(stem.lineages)).toEqual(['stem', 'pwa-build', 'browser', 'sim']);
    expect(stem.runawayMax).toBe(raw.pool.runaway_max);
    expect(stem.runawayWindowMin).toBe(raw.pool.runaway_window_min);
  });

  test('rejects YAML missing any required top-level, pool, stem, progenitor, cytokine, or recipe key', () => {
    for (const key of ['schema', 'owner', 'pool', 'stem', 'progenitors', 'cytokines', 'recipes']) {
      expect(() => withTempPolicy((doc) => { delete doc[key]; }, parseAndValidateHematopoiesisPolicy)).toThrow();
    }

    const nestedRequired: Record<string, readonly string[]> = {
      pool: ['hosts', 'refuse_hosts', 'max_jobs_per_cell', 'reset_on_release', 'reset_failure', 'runaway_max', 'runaway_window_min'],
      stem: ['min', 'max', 'needs', 'excludes'],
      cytokines: ['writer', 'formula', 'upper_bounds', 'idle_zero_minutes', 'signals'],
    };
    for (const [section, keys] of Object.entries(nestedRequired)) {
      for (const key of keys) {
        expect(() =>
          withTempPolicy((doc) => { delete doc[section][key]; }, parseAndValidateHematopoiesisPolicy),
        ).toThrow();
      }
    }

    for (const key of ['parent', 'min', 'max', 'needs']) {
      expect(() =>
        withTempPolicy((doc) => { delete doc.progenitors.browser[key]; }, parseAndValidateHematopoiesisPolicy),
      ).toThrow();
    }

    for (const key of ['id', 'lineage', 'needs', 'tools', 'brain', 'rights', 'supervisor', 'input_schema', 'output', 'max_wall_min']) {
      expect(() =>
        withTempPolicy((doc) => { delete doc.recipes[0][key]; }, parseAndValidateHematopoiesisPolicy),
      ).toThrow();
    }
  });
});
