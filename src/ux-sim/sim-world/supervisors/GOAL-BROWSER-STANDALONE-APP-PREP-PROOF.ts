import { deepStrictEqual, equal, ok, rejects } from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildBrowserSpike } from '../../../../apps/desktop/scripts/build-browser-spike.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-BROWSER-STANDALONE-APP-PREP-PROOF',
    title: 'Real BrowserPane builds as an independent Node bundle',
    async run(ctx) {
      const output = join(ctx.universeRoot, 'browser-core');
      const receipt = await buildBrowserSpike(output);
      const bundle = readFileSync(join(output, 'browser-core.js'), 'utf8');
      ok(new Bun.Transpiler({ loader: 'js' }).scan(bundle).exports.includes('BrowserPane'));
      equal(receipt.bytes, statSync(join(output, 'browser-core.js')).size);
      equal(receipt.runnable, false);
      deepStrictEqual(JSON.parse(readFileSync(join(output, 'receipt.json'), 'utf8')), receipt);
      ctx.recorder.event('browser.spike.built', receipt);
      return { ok: true };
    },
  },
  {
    id: 'BROWSER-STANDALONE-APP-PREP-OCCUPIED',
    title: 'An existing output owner is preserved and the second build is refused',
    async run(ctx) {
      const output = join(ctx.universeRoot, 'occupied');
      mkdirSync(output);
      writeFileSync(join(output, 'owner'), 'first build');
      await rejects(buildBrowserSpike(output), { code: 'EEXIST' });
      equal(readFileSync(join(output, 'owner'), 'utf8'), 'first build');
      equal(existsSync(join(output, 'receipt.json')), false);
      ctx.recorder.event('browser.spike.refused', { reason: 'occupied-output' });
      return { ok: true };
    },
  },
  {
    id: 'BROWSER-STANDALONE-APP-PREP-MISSING-SOURCE',
    title: 'A missing checkout entry leaves no partial artifact or success receipt',
    async run(ctx) {
      const output = join(ctx.universeRoot, 'failed-build');
      await rejects(buildBrowserSpike(output, join(ctx.universeRoot, 'missing-desktop')));
      equal(existsSync(output), false);
      ctx.recorder.event('browser.spike.cleaned', { reason: 'missing-entry' });
      return { ok: true };
    },
  },
];
