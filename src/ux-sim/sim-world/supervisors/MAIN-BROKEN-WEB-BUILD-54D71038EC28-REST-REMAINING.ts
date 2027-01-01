import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { join } from 'node:path';
import { runStaticBuild } from '../../../../apps/pwa/scripts/static-generation.js';
import { simWorldScenarios as previous } from './GOAL-MAIN-BROKEN-WEB-BUILD-54D71038EC28-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-BROKEN-WEB-BUILD-54D71038EC28-REST-REMAINING',
  title: 'Web build stages repository data imports and preserves the previous repair',
  async run(ctx) {
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    const regression = spawnSync(process.execPath, ['test', 'apps/pwa/package-dependencies.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
    });
    if (regression.status !== 0) return simWorldFailure(`app-only dependency regression failed: ${regression.stderr || regression.error || 'unknown'}`);
    mkdirSync(ctx.universeRoot, { recursive: true });
    const root = mkdtempSync(join(ctx.universeRoot, 'remaining-web-'));
    const app = join(root, 'apps/pwa');
    try {
      for (const dir of ['src', 'scripts', 'skills/omni-crawl', 'policies', 'graphs/_schema', 'node_modules', 'apps/pwa']) {
        mkdirSync(join(root, dir), { recursive: true });
      }
      writeFileSync(join(root, 'src/screen-input.ts'), "import limits from '../policies/excel-read.json';\nexport default limits;\n");
      writeFileSync(join(root, 'policies/excel-read.json'), '{"maxRows":17}\n');
      writeFileSync(join(root, 'graphs/_schema/union.yaml'), 'kind: synthetic\n');
      let calls = 0;
      await runStaticBuild(app, { runBuild(_app, repo, stagedApp, timeout) {
        calls++;
        if (timeout !== 300_000 || !readFileSync(join(repo, 'src/screen-input.ts'), 'utf8').includes('../policies/excel-read.json') ||
            JSON.parse(readFileSync(join(repo, 'policies/excel-read.json'), 'utf8')).maxRows !== 17 ||
            readFileSync(join(repo, 'graphs/_schema/union.yaml'), 'utf8') !== 'kind: synthetic\n') throw new Error('staged screen inputs differ');
        for (const dir of ['out/_next', 'out/term']) mkdirSync(join(stagedApp, dir), { recursive: true });
        writeFileSync(join(stagedApp, 'out/index.html'), '<html>screen</html>');
        writeFileSync(join(stagedApp, 'out/term/index.html'), '<html>terminal</html>');
        writeFileSync(join(stagedApp, 'out/_next/asset.js'), 'asset');
        return 0;
      } });
      if (calls !== 1 || !existsSync(join(app, 'out/term/index.html'))) return simWorldFailure('synthetic screen was not published once');
      ctx.recorder.event('main-web-build.remaining', { stagedInputs: true, priorProof: true });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`remaining web build proof failed: ${String(error)}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
