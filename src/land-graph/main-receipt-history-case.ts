import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GitRun } from '../git-fs/smart-run.js';
import { readMainReceiptProof } from './main-receipt-proof.js';
import { mainReceiptForLanded } from './receipt-rules.js';

/** The full-tree transport times out; every scoped read still executes real git. */
export function mainReceiptHistoryCase(root: string): string[] {
  const failures: string[] = [];
  const check = (name: string, expected: unknown, actual: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(actual)) failures.push(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  };
  const git: GitRun = (args, opts) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: opts?.timeoutMs ?? 10_000 });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
  };
  const run = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const commit = (name: string) => { run('add', '.'); run('commit', '-qm', name); return run('rev-parse', 'HEAD'); };
  run('init', '-q'); run('config', 'user.name', 'scene'); run('config', 'user.email', 'scene@invalid');
  run('commit', '--allow-empty', '-qm', 'base'); mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/first.ts'), 'export const first = 1;\n');
  writeFileSync(join(root, 'src/second.ts'), 'export const second = 2;\n');
  const landing = commit('landing');
  writeFileSync(join(root, 'unrelated'), 'a later PR outside the pathspec\n'); const measuredOn = commit('unrelated');
  const measure = (at: string, damage?: 'rename' | 'cut' | 'timeout' | 'deadline') => {
    let now = 0, reason = ''; const calls: string[][] = [], timeouts: number[] = [];
    const proof = readMainReceiptProof((args, opts) => {
      calls.push([...args]); timeouts.push(opts?.timeoutMs ?? -1);
      if (args[0] === 'log' && !args.includes('--')) {
        now += opts?.timeoutMs ?? 0;
        return { status: null, stdout: 'discard this partial history', stderr: 'whole-tree timeout', timedOut: true };
      }
      if (args[0] === 'log' && damage === 'timeout') {
        now = 90_001; return { status: null, stdout: '', stderr: 'scoped timeout', timedOut: true };
      }
      if (args[0] === 'log' && damage === 'deadline') now = 90_001;
      const result = git(args, opts);
      if (args[0] === 'log' && damage === 'cut') return { ...result, stdout: result.stdout.slice(0, -1) };
      // Simulate a path-limited history that cannot establish the rename. The endpoint diff is still real.
      if (args[0] === 'log' && damage === 'rename') return { ...result, stdout: '' };
      return result;
    }, 1527, landing, landing, at, () => undefined, { clock: () => now, onFailure: why => { reason = why; } });
    check(`${damage ?? 'complete'}/one whole-tree attempt`, 1, calls.filter(args => args[0] === 'log' && !args.includes('--')).length);
    check(`${damage ?? 'complete'}/bounded calls`, true, calls.length <= 200); // SC-1527 policy per-PR call ceiling.
    check(`${damage ?? 'complete'}/bounded time`, true, now <= 90_001); // SC-1527 policy per-PR deadline; fake transport may finish 1 ms late.
    const scoped = calls.filter(args => args[0] === 'log' && args.includes('--'));
    check(`${damage ?? 'complete'}/pathspec fallback`, true, scoped.length > 0);
    check(`${damage ?? 'complete'}/known PR paths`, true, scoped[0]?.slice(scoped[0].indexOf('--') + 1).includes('src/first.ts') && scoped[0]?.includes('src/second.ts'));
    check(`${damage ?? 'complete'}/no multi-file follow`, false, scoped.some(args => args.includes('--follow')));
    check(`${damage ?? 'complete'}/whole-tree leaves time for fallback`, true, timeouts[calls.findIndex(args => args[0] === 'log')]! < 90_000);
    return { proof, reason };
  };
  const direct = measure(measuredOn);
  check('unrelated endpoint needs no path log record', 2, direct.proof?.files.length);
  run('mv', 'src/first.ts', 'src/middle.ts'); commit('first rename');
  run('mv', 'src/middle.ts', 'src/final.ts'); commit('second rename');
  writeFileSync(join(root, 'src/final.ts'), 'export const first = 1;\nexport const later = 3;\n'); const renamed = commit('later edit');
  const followed = measure(renamed);
  check('rename chain reaches current path', 'src/final.ts', followed.proof?.files.find(f => f.path === 'src/first.ts')?.currentPath);
  check('rename chain keeps product', [], followed.proof?.files.find(f => f.path === 'src/first.ts')?.lostLines);
  check('unfollowable rename refuses', null, measure(renamed, 'rename').proof);
  check('cut scoped read refuses', null, measure(renamed, 'cut').proof);
  check('timed out scoped read refuses', null, measure(renamed, 'timeout').proof);
  check('late scoped result refuses', null, measure(renamed, 'deadline').proof);
  writeFileSync(join(root, 'src/second.ts'), '// product lost\n'); const lost = commit('OTHER-CELL removes product');
  const removed = measure(lost).proof;
  const verdict = mainReceiptForLanded({ pr: 1527, head: landing, cell: 'MAIN-RECEIPT-REQUIRED-SCENES', proof: removed,
    receipt: { pr: 1527, head: landing, measuredOn: lost, servers: ['a', 'b'], tests: [], scenes: [] } });
  check('narrow history still refuses product loss', { accepted: false, reason: 'main-receipt-part-lost', detail: 'src/second.ts:1: export const second = 2;' }, verdict);
  return failures;
}
