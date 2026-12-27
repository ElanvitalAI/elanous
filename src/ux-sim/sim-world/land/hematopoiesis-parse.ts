// HEMATOPOIESIS-PARSE — Incomplete policy fails validation (ELAN-HSC-POOL-2).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { parseAndValidateHematopoiesisPolicy } from '../../../kit/elan-stem/policy.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const POLICY_SOURCE = oldFormText(readFileSync(new URL('../../../../graphs/elans/hematopoiesis.yaml', import.meta.url), 'utf8'), fileURLToPath(new URL('../../../../graphs/elans/hematopoiesis.yaml', import.meta.url)));

function tryValidate(filePath: string): { ok: boolean; error: string | null } {
  try {
    parseAndValidateHematopoiesisPolicy(filePath);
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HEMATOPOIESIS-PARSE',
    title: 'Incomplete policy fails validation',
    async run(ctx) {
      const root = join(ctx.universeRoot, `hematopoiesis-parse-${ctx.engine}-${ctx.seed}`);
      mkdirSync(root, { recursive: true });

      const cases: Array<{ id: string; mutate: (doc: Record<string, any>) => void; expected: { ok: boolean; error: string | null } }> = [
        {
          id: 'valid-declaration',
          mutate: () => {},
          expected: { ok: true, error: null },
        },
        {
          id: 'missing-owner',
          mutate: (doc) => { delete doc.owner; },
          expected: { ok: false, error: 'Invalid policy.owner: expected non-empty string' },
        },
        {
          id: 'missing-pool-runaway-max',
          mutate: (doc) => { delete doc.pool.runaway_max; },
          expected: { ok: false, error: 'Invalid hematopoiesis pool.runaway_max: expected number >= 1' },
        },
        {
          id: 'missing-recipe-lineage',
          mutate: (doc) => { delete doc.recipes[0].lineage; },
          expected: { ok: false, error: 'Invalid recipes[0].lineage: expected non-empty string' },
        },
        {
          id: 'missing-progenitor-max',
          mutate: (doc) => { delete doc.progenitors.browser.max; },
          expected: { ok: false, error: 'Invalid progenitors.browser.max: expected number >= 0' },
        },
      ];

      const actual: Record<string, { ok: boolean; error: string | null }> = {};
      const expected: Record<string, { ok: boolean; error: string | null }> = {};

      for (const entry of cases) {
        const doc = parse(POLICY_SOURCE) as Record<string, any>;
        entry.mutate(doc);
        const filePath = join(root, `${entry.id}.yaml`);
        writeFileSync(filePath, stringify(doc));
        actual[entry.id] = tryValidate(filePath);
        expected[entry.id] = entry.expected;
      }

      ctx.recorder.event('land.hematopoiesis-parse', actual);
      ctx.recorder.event(SIMKIT_METRIC_EVENT, {
        calls: cases.length,
        completed: cases.length,
        hints: 0,
        tasks: cases.length,
        timeMs: 25,
      });

      const ok = isDeepStrictEqual(actual, expected);
      return ok
        ? { ok: true, reason: `validated ${cases.length} hematopoiesis policy cases` }
        : {
            ok: false,
            diff: JSON.stringify({ expected, actual }),
            reason: 'hematopoiesis-parse validation mismatch',
          };
    },
  },
];
