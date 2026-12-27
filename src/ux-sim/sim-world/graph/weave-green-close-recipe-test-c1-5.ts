// ELAN-ASK-RUN-3ACC56E2-E75B-4FDB-88EF-D7286A8176EC-5 — green-close-recipe test passes on both old-form and Weave graphs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, linkSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

function shareFiles(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) shareFiles(src, dst);
    else linkSync(src, dst);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-GREEN-CLOSE-RECIPE-TEST-C1-5',
    title: 'green-close-recipe test passes on both old-form and Weave graphs',
    async run(ctx) {
      const checkout = join(ctx.universeRoot, 'checkout');
      try {
        mkdirSync(checkout, { recursive: true });
        shareFiles(join(REPO, 'src'), join(checkout, 'src'));
        cpSync(join(REPO, 'graphs'), join(checkout, 'graphs'), { recursive: true });
        for (const file of ['package.json', 'tsconfig.json']) {
          cpSync(join(REPO, file), join(checkout, file));
        }
        for (const dir of ['node_modules', 'apps', 'bin', 'scripts', 'plugins']) {
          const target = join(REPO, dir);
          if (existsSync(target)) symlinkSync(target, join(checkout, dir));
        }

        const graphFile = join(checkout, 'graphs/work/green-close.yaml');
        const current = readFileSync(graphFile, 'utf8');
        const oldText = oldFormText(current, graphFile);
        const converted = weaveFromOldForm(oldText);
        assert.deepEqual(converted.notCarried, []);

        const forms: readonly { readonly form: 'old-form' | 'weave'; readonly text: string }[] =
          (ctx.seed ?? 1) % 2 === 0
            ? [{ form: 'weave', text: converted.text }, { form: 'old-form', text: oldText }]
            : [{ form: 'old-form', text: oldText }, { form: 'weave', text: converted.text }];

        for (const { form, text } of forms) {
          writeFileSync(graphFile, text, 'utf8');
          const res = spawnSync(process.execPath, ['test', 'src/task-agent/green-close-recipe.test.ts'], {
            cwd: checkout,
            encoding: 'utf8',
            timeout: 120_000,
            maxBuffer: 1e7,
          });
          const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
          ctx.recorder.event('green-close-recipe.test', { form, status: res.status, pass: /\b8 pass\b/.test(combined), fail: /\b0 fail\b/.test(combined) });
          if (res.status !== 0 || !/\b8 pass\b/.test(combined) || !/\b0 fail\b/.test(combined)) {
            return simWorldFailure(`${form} failed (status=${res.status}): ${combined.slice(0, 600)}`, `green-close-recipe.test failed on ${form}`);
          }
          ctx.recorder.step(`passed-${form}`);
        }
        return { ok: true };
      } finally {
        rmSync(checkout, { recursive: true, force: true });
      }
    },
  },
];
