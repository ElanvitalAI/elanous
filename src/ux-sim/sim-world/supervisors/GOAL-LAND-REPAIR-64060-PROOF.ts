import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { countSource, emptyCounts, growth } from '../../../../scripts/ratchets/policy-constants.js';
import { decompressMailRtf } from '../../../extractors-mail-rtf.js';
import { buildImporterTestIndex } from '../../../self-implement/importer-test-index.js';
import { resolveGateScope } from '../../../self-implement/gate-scope.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64060-PROOF',
  title: 'Mail expansion stays bounded while scene assets select their tests',
  async run(ctx) {
    const source = ctx.readProduct('src/extractors-mail-rtf.ts');
    assert.deepEqual(growth(countSource('src/extractors-mail-rtf.ts', source), emptyCounts()), []);
    const header = Buffer.alloc(16);
    header.writeUInt32LE(12, 0);
    header.writeUInt32LE(10 * 1024 * 1024 + 1, 4);
    header.writeUInt32LE(0x414c454d, 8);
    assert.throws(() => decompressMailRtf(header), /Invalid compressed rich text size/);
    const testPath = 'test/scene.test.ts';
    const json = 'src/ux-sim/worlds/expect/desktop/scene.json';
    const yaml = 'src/ux-sim/worlds/packs/desktop/scene.yaml';
    const untouched = 'src/ux-sim/worlds/expect/desktop/other.json';
    for (const [path, data] of [[testPath, `import { readFileSync, writeFileSync } from 'node:fs';\nreadFileSync('${json}', 'utf8');\nreadFileSync('${yaml}', 'utf8');\nwriteFileSync('${untouched}', 'x');\n`], [json, '{}'], [yaml, 'schema: 1'], [untouched, '{}']]) {
      const target = join(ctx.universeRoot, path!);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data!);
    }
    const index = buildImporterTestIndex(ctx.universeRoot, [testPath], [json, yaml, untouched]);
    assert.ok(index);
    assert.deepEqual(index.testsBySource.get(json), [testPath]);
    assert.deepEqual(index.testsBySource.get(yaml), [testPath]);
    assert.equal(index.testsBySource.has(untouched), false);
    const scope = resolveGateScope([json, yaml, untouched, testPath], path => existsSync(join(ctx.universeRoot, path)), index);
    assert.deepEqual(scope.testArgs, [testPath]);
    assert.deepEqual(scope.unverified, [untouched]);
    assert.equal(scope.skipTestStep, false);
    const missing = resolveGateScope([json, yaml, untouched, testPath], () => false, index);
    assert.notEqual(missing.unverified.length, 0);
    assert.equal(missing.skipTestStep, true);
    assert.equal(buildImporterTestIndex(ctx.universeRoot, ['test/missing.test.ts'], [json]), null);
    return { ok: true };
  },
}];
