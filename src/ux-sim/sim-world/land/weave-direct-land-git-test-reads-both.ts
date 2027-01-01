// Exercise the real direct-land test in an isolated checkout in both graph representations.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { oldFormText } from '../../../graph-v2/graph-document.js';
import { weaveFromOldForm } from '../../../graph-v2/from-old-form.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const graph = 'graphs/ops/direct-land.yaml';
const test = 'src/land-guard/direct-land-git.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-DIRECT-LAND-GIT-TEST-READS-BOTH',
  title: 'direct-land-git test passes on both old-form and Weave graphs',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', 'src/land-guard/direct-land-git.test.ts'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, TMPDIR: ctx.universeRoot },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const ok = result.status === 0 && /\b14 pass\b/.test(output) && /\b0 fail\b/.test(output) && /\b217 expect\(\) calls/.test(output);
    ctx.recorder.event('direct-land.both-formats', { exit: result.status, ok });
    if (!ok) return { ok: false, reason: 'direct landing test did not pass both graph forms', diff: `${result.error ?? ''}\n${output}`.slice(-4000) };
    const root = mkdtempSync(join(tmpdir(), 'direct-land-both-'));
    try {
      const archive = join(root, 'source.tar');
      const exported = spawnSync('git', ['archive', '--format=tar', `--output=${archive}`, 'HEAD'], { cwd: repo, encoding: 'utf8', timeout: 120_000 });
      assert.equal(exported.status, 0, exported.stderr || String(exported.error));
      const extracted = spawnSync('tar', ['-xf', archive, '-C', root], { encoding: 'utf8', timeout: 120_000 });
      assert.equal(extracted.status, 0, extracted.stderr || String(extracted.error));
      symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
      // Also exercise the current working test before it has been committed.
      copyFileSync(join(repo, test), join(root, test));
      const source = readFileSync(join(repo, graph), 'utf8');
      const old = oldFormText(source, join(repo, graph));
      const weave = weaveFromOldForm(old, { trusted: true });
      assert.deepEqual(weave.notCarried, []);
      assert.equal(old.includes('apiVersion: elanous.dev/graph/v2'), false);
      assert.equal(weave.text.includes('apiVersion: elanous.dev/graph/v2'), true);
      for (const [form, text] of [['old', old], ['weave', weave.text]] as const) {
        writeFileSync(join(root, graph), text);
        const result = spawnSync('bun', ['test', test], { cwd: root, encoding: 'utf8', timeout: 120_000 });
        const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
        assert.equal(result.status, 0, `${form}: ${output}\n${String(result.error ?? '')}`);
        assert.match(output, /\b14 pass\b/u);
        assert.match(output, /\b0 fail\b/u);
        ctx.recorder.event('direct_land_test_passed', { form, passed: 14, failed: 0 });
      }
      assert.equal(readFileSync(join(repo, graph), 'utf8'), source);
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
