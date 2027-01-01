import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64647-PROOF',
  title: 'Style-guide image work stays lazy and reports native Sharp failures on the merged head',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'land-repair-64647-'));
    try {
      const build = await Bun.build({
        entrypoints: [join(import.meta.dir, '../../../design/style-guide-from-works.ts')],
        outdir: root,
        target: 'node',
        external: ['sharp'],
      });
      if (!build.success) return simWorldFailure('style-guide entrypoint did not build');

      mkdirSync(join(root, 'node_modules/sharp'), { recursive: true });
      writeFileSync(join(root, 'node_modules/sharp/package.json'), '{"main":"index.cjs"}');
      writeFileSync(join(root, 'node_modules/sharp/index.cjs'), 'throw new Error("native binary missing\\nextra diagnostics");');
      writeFileSync(join(root, 'package.json'), '{"type":"module"}');
      writeFileSync(join(root, 'probe.mjs'), `
        const { styleGuideFromWorks } = await import('./style-guide-from-works.js');
        try { await styleGuideFromWorks([], async () => ''); }
        catch (error) { console.log('empty:' + error.message); }
        try { await styleGuideFromWorks([{name:'image', imageBase64:'AA=='}], async () => ''); }
        catch (error) { console.log('image:' + error.message); }
      `);
      const child = spawnSync(process.execPath, ['probe.mjs'], { cwd: root, encoding: 'utf8' });
      const observed = (child.stdout ?? '').trim().split('\n').filter(Boolean);
      const expected = [
        'empty:No readable works.',
        'image:Pictures cannot be worked on: the library sharp does not load on this computer (native binary missing)',
      ];
      ctx.recorder.event('land-repair-64647-style-guide', { status: child.status, observed });
      if (child.status !== 0 || JSON.stringify(observed) !== JSON.stringify(expected)) {
        return simWorldFailure(`lazy Sharp proof mismatch: ${JSON.stringify({ status: child.status, observed, expected, stderr: child.stderr })}`);
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
