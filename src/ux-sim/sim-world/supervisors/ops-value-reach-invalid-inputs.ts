import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseOpsRegistry,
  requireBodyReach,
  requireLaunchReach,
  requireOpsReach,
  requireReachCheck,
} from '../../../kit/ops-values/index.js';
import { checkOpsValueReach } from '../../../kit/ops-values/reach-check.js';
import { withOpsValues } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OPS-VALUE-REACH-INVALID-INPUTS',
    title: 'Invalid reach inputs fail with their value names',
    async run(ctx) {
      const complete = parseOpsRegistry({
        version: 1,
        writers: ['OP'],
        keys: {
          'hq.yaml#secret': { type: 'int', reach: 'headquarters' },
          'bundled.yaml#sent': { type: 'int', reach: 'launch' },
          'body.yaml#local': { type: 'int', reach: 'body' },
        },
      });
      const baseline = ['hq.yaml#secret', 'bundled.yaml#sent', 'body.yaml#local'];

      // Valid launch + body reads pass without throwing.
      assert.doesNotThrow(() => requireReachCheck(complete, complete, ['bundled.yaml#sent'], ['bundled.yaml#sent', 'body.yaml#local']));
      assert.doesNotThrow(() => checkOpsValueReach(complete, baseline, ['bundled.yaml#sent'], ['bundled.yaml#sent', 'body.yaml#local']));

      // 1. Synthetic unregistered values read by remote body are rejected with their name.
      assert.throws(() => requireReachCheck(complete, complete, ['bundled.yaml#sent'], ['synthetic.yaml#unregistered']), /synthetic\.yaml#unregistered/);
      assert.throws(() => checkOpsValueReach(complete, baseline, ['bundled.yaml#sent'], ['synthetic.yaml#unregistered']), /synthetic\.yaml#unregistered/);

      // 2. Unlisted bundled (launch) values are rejected with their name.
      assert.throws(() => requireReachCheck(complete, complete, [], []), /bundled\.yaml#sent/);
      assert.throws(() => requireLaunchReach(complete, []), /bundled\.yaml#sent/);
      assert.throws(() => checkOpsValueReach(complete, baseline, [], []), /bundled\.yaml#sent/);

      // 3. Headquarters-only values read by the server runtime are rejected with their name.
      assert.throws(() => requireReachCheck(complete, complete, ['bundled.yaml#sent'], ['hq.yaml#secret']), /hq\.yaml#secret/);
      assert.throws(() => checkOpsValueReach(complete, baseline, ['bundled.yaml#sent'], ['hq.yaml#secret']), /hq\.yaml#secret/);
      assert.throws(() => requireBodyReach(complete, 'hq.yaml#secret'), /hq\.yaml#secret/);

      const dir = mkdtempSync(join(ctx.universeRoot, 'reach-invalid-'));
      mkdirSync(dir, { recursive: true });
      const registryPath = join(dir, 'ops-values.yaml');
      writeFileSync(
        registryPath,
        [
          'version: 1',
          'writers: [OP]',
          'keys:',
          '  hq.yaml#secret: { type: int, reach: headquarters }',
          '  bundled.yaml#sent: { type: int, reach: launch }',
          '  body.yaml#local: { type: int, reach: body }',
          '',
        ].join('\n'),
      );
      assert.throws(
        () => withOpsValues('hq.yaml', { secret: 1 }, { stateRoot: dir, registryPath, requiredKey: 'hq.yaml#secret', body: true }),
        /hq\.yaml#secret/,
      );
      assert.doesNotThrow(
        () => withOpsValues('body.yaml', { local: 2 }, { stateRoot: dir, registryPath, requiredKey: 'body.yaml#local', body: true }),
      );

      // 4. Unclassified synthetic values are also rejected with their name.
      const unclassified = parseOpsRegistry({ version: 1, writers: ['OP'], keys: { 'missing.yaml#reach': { type: 'int' } } });
      assert.throws(() => requireOpsReach(unclassified), /missing\.yaml#reach/);
      assert.throws(() => requireReachCheck(unclassified, unclassified, [], []), /missing\.yaml#reach/);

      ctx.recorder.event('invalid-reach-inputs-rejected', {
        rejected: ['synthetic.yaml#unregistered', 'bundled.yaml#sent', 'hq.yaml#secret', 'missing.yaml#reach'],
      });
      return { ok: true };
    },
  },
];
