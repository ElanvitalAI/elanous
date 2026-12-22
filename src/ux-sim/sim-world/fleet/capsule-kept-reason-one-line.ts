import { join } from 'node:path';
import { salvageAndRemoveCapsuleWorktree } from '../../../worker/fleet-child-harness-worktree.js';
import { loadElanWorkdirPolicy, resolveCurrentElanWorkdir } from '../../../worker/workdir-contract.js';
import type { SimWorldScenario } from '../types.js';

export function keptReasonScene(root: string) {
  const repo = '/synthetic/repo';
  const workdir = resolveCurrentElanWorkdir({ run: 'kept-reason', repo, base: { ref: 'HEAD', sha: 'base' } }, loadElanWorkdirPolicy());
  const cleanup = (endReason: string) => salvageAndRemoveCapsuleWorktree({ repo, worktree: '/synthetic/worktree',
    salvageDir: join(root, 'salvage'), baseSha: 'base', workdir: { ...workdir, cleanup: { ...workdir.cleanup, onFailed: 'keep', autopsyMaxAgeH: 24 } },
    ended: 'failed', endState: 'failed', endReason }, () => '', () => new Date(0)).kept?.[0]?.reason;
  const actual = [cleanup('short reason'), cleanup('compiler\n  error\t here'), cleanup(`${'alpha '.repeat(20)}longword`),
    cleanup(`${'alpha '.repeat(19)}extraordinarylongword`), cleanup('x'.repeat(120)), cleanup('x'.repeat(121))];
  const expected = [
    'kept for autopsy (failed: short reason) · swept after 24h',
    'kept for autopsy (failed: compiler error here) · swept after 24h',
    'kept for autopsy (failed: alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha…) · swept after 24h',
    'kept for autopsy (failed: alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha alpha…) · swept after 24h',
    'kept for autopsy (failed: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx) · swept after 24h',
    'kept for autopsy (failed: xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx…) · swept after 24h',
  ];
  return { ok: JSON.stringify(actual) === JSON.stringify(expected), actual, expected };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-KEPT-REASON-ONE-LINE', title: 'Kept worktree reasons stay on one line',
  async run(ctx) {
    const result = keptReasonScene(ctx.universeRoot);
    ctx.recorder.event('kept-reason', result);
    return result.ok ? { ok: true as const } : { ok: false as const, reason: 'kept reason mismatch', diff: JSON.stringify(result) };
  },
}];
