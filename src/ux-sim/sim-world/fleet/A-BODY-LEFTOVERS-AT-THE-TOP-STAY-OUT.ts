// The shipped commit step (self-implement seams commitWorktree) on a real git folder. A body did its work and also left a text for the
// pull request, a scratch folder and a note at the top; the goal names one new file at the top. Nothing here is played: only the
// repository is made up.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitWorktree } from '../../../self-implement/seams.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-BODY-LEFTOVERS-AT-THE-TOP-STAY-OUT',
  title: 'What a body leaves at the top of the repository ships only when the goal names it; the rest stays in the folder and is named',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo');
    const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const write = (path: string, body: string): void => { mkdirSync(join(repo, path, '..'), { recursive: true }); writeFileSync(join(repo, path), body); };
    mkdirSync(repo, { recursive: true });
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid'); git('config', 'commit.gpgsign', 'false');
    write('src/a.ts', 'export const a = 1;\n'); write('README.md', 'base\n');
    git('add', '-A'); git('commit', '-qm', 'base');
    const work = (): void => {
      write('src/a.ts', 'export const a = 2;\n');            // the work
      write('src/new/b.ts', 'export const b = 1;\n');        // a new file in a folder the repository has
      write('APPS-GROW.pr.md', '# text for the pull request\n');
      write('APPS-GROW.evidence.md', 'what was seen\n');
      write('.scene-baseline-AB12CD/one.json', '{}\n');
      write('apps.config.json', '{}\n');                       // new at the top, and the goal asks for it
      write('log/latest', 'runtime log\n');                    // main excludes logs even when the goal names the folder
    };
    const goal = 'APPS-GROW: the apps page grows from one page. Add the settings file apps.config.json at the top of the repository; inspect log/.';

    work();
    const done = commitWorktree(repo, 'APPS-GROW', { goal });
    const shipped = git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort();
    ctx.recorder.event('commit.answer', { ok: done.ok, leftOut: done.leftOut ?? [], shipped });
    if (!done.ok) return simWorldFailure('the commit must succeed', done.out);
    if (shipped.includes('log/latest') || !existsSync(join(repo, 'log/latest')) || !done.out.includes('log of the work folder')) return simWorldFailure('main excludes the work log even when the goal names it', done.out);
    if (JSON.stringify(shipped) !== JSON.stringify(['apps.config.json', 'src/a.ts', 'src/new/b.ts'])) return simWorldFailure('the work and the file the goal names ship, the leftovers do not', JSON.stringify(shipped));
    if (JSON.stringify([...(done.leftOut ?? [])].sort()) !== JSON.stringify(['.scene-baseline-AB12CD/', 'APPS-GROW.evidence.md', 'APPS-GROW.pr.md'])) return simWorldFailure('each leftover is named in the answer', JSON.stringify(done.leftOut));
    if (!done.out.includes('LEFT OUT of the commit') || !done.out.includes('APPS-GROW.pr.md') || !done.out.includes('.scene-baseline-AB12CD/')) return simWorldFailure('the answer says in words what was left out and why', done.out);
    for (const kept of ['APPS-GROW.pr.md', 'APPS-GROW.evidence.md', '.scene-baseline-AB12CD/one.json']) if (!existsSync(join(repo, kept))) return simWorldFailure('a leftover stays in the folder: nothing is removed', kept);
    if (git('status', '--porcelain').includes('apps.config.json')) return simWorldFailure('the named file is committed, not left behind', git('status', '--porcelain'));

    // A step that is given no goal has no list to read against: it leaves nothing out (as before).
    write('src/a.ts', 'export const a = 3;\n');
    const plain = commitWorktree(repo, 'second');
    const second = git('show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort();
    if (!plain.ok || plain.leftOut || !second.includes('APPS-GROW.pr.md')) return simWorldFailure('without a goal the step takes everything, as it did', JSON.stringify({ second, leftOut: plain.leftOut }));
    ctx.recorder.event('done-when', { cell: 'A-BODY-LEFTOVERS-AT-THE-TOP-STAY-OUT', shipped, leftOut: done.leftOut, pass: true });
    return { ok: true };
  },
}];
