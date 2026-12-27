import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const baseline = '6ab4ea04ad1f86880145299e096e29909a34da22';
const file = 'src/judge-butler/judge-not-overstrict.test.ts';

function run(cwd: string) {
  const result = spawnSync('bun', ['test', file, '--test-name-pattern', 'JB-SCENE-FROM-PR-DIFF'], { cwd, encoding: 'utf8', timeout: 120_000 });
  return { status: result.status, output: result.stdout + result.stderr, error: result.error?.message };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-518AFCB8851CDC224118-PROOF',
  title: 'Compare the actual PR-diff scene on the repaired checkout and the recorded clean main',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'fu-518-proof-'));
    try {
      const archive = join(dir, 'main.tar');
      const save = spawnSync('git', ['archive', '--format=tar', `--output=${archive}`, baseline], { cwd: root, encoding: 'utf8', timeout: 120_000 });
      if (save.status !== 0) return { ok: false, reason: 'baseline-archive', diff: save.stderr || save.error?.message || 'git archive failed' };
      const unpack = spawnSync('tar', ['-xf', archive, '-C', dir], { encoding: 'utf8', timeout: 120_000 });
      if (unpack.status !== 0) return { ok: false, reason: 'baseline-unpack', diff: unpack.stderr || unpack.error?.message || 'tar failed' };
      symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), 'dir');
      const before = run(dir);
      const after = run(root);
      const named = (out: string, verdict: string, engine: string) => out.includes(`(${verdict}) sim world — supervisors/JB-SCENE-* fail-closed (5 seeds · legacy + graph) > JB-SCENE-FROM-PR-DIFF · ${engine}`);
      if (before.status !== 1 || !/\b0 pass\b/.test(before.output) || !/\b2 fail\b/.test(before.output) || !['legacy', 'graph'].every(e => named(before.output, 'fail', e)))
        return { ok: false, reason: 'baseline-not-reproduced', diff: before.error ?? before.output };
      if (after.status !== 0 || !/\b2 pass\b/.test(after.output) || !/\b0 fail\b/.test(after.output) || !['legacy', 'graph'].every(e => named(after.output, 'pass', e)))
        return { ok: false, reason: 'repaired-scene-not-green', diff: after.error ?? after.output };
      ctx.recorder.event('recovery:comparison', { baseline, before: '0 pass / 2 fail', after: '2 pass / 0 fail' });
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
