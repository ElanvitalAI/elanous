// WEAVE-LAND-UNIT-TEST-READS-BOTH — land.test.ts passes for both old and Weave graph files
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const LAND_YAML = join(REPO, 'graphs', 'units', 'land', 'land.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-LAND-UNIT-TEST-READS-BOTH',
    title: 'land.test.ts passes for both old and Weave graph files',
    async run(ctx) {
      const before = readFileSync(LAND_YAML, 'utf8');
      const weave = weaveFromOldForm(before);
      assert.equal(weave.notCarried.length, 0);
      assert.equal(weave.text.includes('apiVersion: elanous.dev/graph/v2'), true);

      const doc = readGraphFile(LAND_YAML) as {
        graph_id: string;
        unit: { exits: string[] };
        policy: { batch: { min: number; max: number; maxWaitMin: number } };
      };
      assert.equal(doc.graph_id, 'land');
      assert.deepEqual(doc.unit.exits, ['done', 'rework', 'needs-human', 'failed']);
      assert.deepEqual(
        { min: doc.policy.batch.min, max: doc.policy.batch.max, maxWaitMin: doc.policy.batch.maxWaitMin },
        { min: 2, max: 4, maxWaitMin: 30 },
      );

      const run = spawnSync('bun', ['test', 'graphs/units/land.test.ts'], {
        cwd: REPO,
        encoding: 'utf8',
      });
      assert.equal(run.status, 0, run.stderr || run.stdout);
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      assert.equal(output.includes('7 pass'), true, output);
      assert.equal(output.includes('0 fail'), true, output);
      const enqueueStarts = output.match(/\[graph\] enqueue start/g)?.length ?? 0;
      assert.equal(enqueueStarts, 2, output);

      const after = readFileSync(LAND_YAML, 'utf8');
      assert.equal(after, before);

      ctx.recorder.event('land.unit_test_both_forms_passed', {
        enqueueStarts,
        notCarried: weave.notCarried.length,
        restored: after === before,
      });
      return { ok: true };
    },
  },
];
