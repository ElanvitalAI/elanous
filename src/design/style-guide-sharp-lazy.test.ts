import { test, expect } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('style guide loads without sharp and reports the missing library on image work', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'style-sharp-'));
  try {
    const result = await Bun.build({ entrypoints: [join(import.meta.dir, 'style-guide-from-works.ts')], outdir: dir, target: 'node', external: ['sharp'] });
    expect(result.success).toBe(true);
    mkdirSync(join(dir, 'node_modules/sharp'), { recursive: true });
    writeFileSync(join(dir, 'node_modules/sharp/package.json'), '{"main":"index.cjs"}');
    writeFileSync(join(dir, 'node_modules/sharp/index.cjs'), 'throw new Error("native binary missing\\nextra diagnostics");');
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'probe.mjs'), `
      const { styleGuideFromWorks } = await import('./style-guide-from-works.js');
      console.log('loaded');
      try { await styleGuideFromWorks([{name:'image', imageBase64:'AA=='}], async () => ''); }
      catch (error) { console.log(error.message); }
      console.log('still running');
    `);
    const run = spawnSync('node', ['probe.mjs'], { cwd: dir, encoding: 'utf8' });
    expect(run.status).toBe(0);
    expect(run.stdout.trim().split('\n')).toEqual(['loaded', 'Pictures cannot be worked on: the library sharp does not load on this computer (native binary missing)', 'still running']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
