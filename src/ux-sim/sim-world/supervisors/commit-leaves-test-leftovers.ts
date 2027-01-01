import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitWorktree } from '../../../self-implement/seams.js';
import { CapsuleView } from '../../../worker/capsule-workspace-view.js';
import { salvagePush } from '../../../worker/capsule-salvage-push.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COMMIT-LEAVES-TEST-LEFTOVERS', title: 'Salvage excludes test leftovers',
  async run(ctx) {
    const dir = mkdtempSync(join(ctx.universeRoot, 'leftovers-'));
    try {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'Simulation'); git('config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(dir, 'product.txt'), 'before'); git('add', 'product.txt'); git('commit', '-qm', 'base');
      const base = git('rev-parse', 'HEAD').trim();
      const remote = join(dir, '.git', 'remote.git');
      execFileSync('git', ['init', '--bare', '-q', remote]);
      git('remote', 'add', 'origin', remote); git('update-ref', 'refs/remotes/origin/main', base);
      writeFileSync(join(dir, 'product.txt'), 'after');
      writeFileSync(join(dir, 'desktop-secret-123.json'), 'fixture');
      writeFileSync(join(dir, 'C:\\leftover.txt'), 'fixture');
      git('add', 'desktop-secret-123.json');
      const resets: { paths: string[]; staged: string[] }[] = [];
      const result = salvagePush({ id: 'test', goal: 'product', baseSha: base,
        end: { state: 'blocked', turns: 1, sessionId: null, reply: '', reason: 'test' },
        policy: { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'salvage' },
        ops: { git: args => {
          const out = git(...args);
          if (args.includes('reset')) resets.push({ paths: args.slice(args.indexOf('--') + 1), staged: git('diff', '--cached', '--name-only', '-z').split('\0').filter(Boolean) });
          return out;
        }, openDraftPr: () => 'https://example.invalid/pull/1' } });
      const files = git('diff-tree', '--no-commit-id', '--name-only', '-r', '-z', 'HEAD').split('\0').filter(Boolean);
      const work = join(dir, 'worktree');
      git('worktree', 'add', '-q', '--detach', work, base);
      const wg = (...args: string[]) => execFileSync('git', args, { cwd: work, encoding: 'utf8', stdio: 'pipe' });
      writeFileSync(join(work, 'product.txt'), 'pod product');
      writeFileSync(join(work, 'desktop-secret-123.json'), 'fixture');
      writeFileSync(join(work, 'C:\\leftover.txt'), 'fixture');
      wg('add', 'desktop-secret-123.json');
      const pod = commitWorktree(work, 'pod product');
      const podFiles = wg('diff-tree', '--no-commit-id', '--name-only', '-r', '-z', 'HEAD').split('\0').filter(Boolean);
      const upper = join(dir, 'overlay', 'upper'); mkdirSync(upper, { recursive: true });
      const view = new CapsuleView(work, upper);
      writeFileSync(join(upper, 'product.txt'), 'capsule product');
      writeFileSync(join(upper, 'desktop-secret-123.json'), 'fixture');
      writeFileSync(join(upper, 'C:\\leftover.txt'), 'fixture');
      const overlay = view.commitWithPatch(work, base, 'overlay product');
      const overlayFiles = overlay.commit ? wg('diff-tree', '--no-commit-id', '--name-only', '-r', '-z', overlay.commit).split('\0').filter(Boolean) : [];
      const promoted = join(dir, 'promoted'); mkdirSync(promoted);
      cpSync(join(work, 'product.txt'), join(promoted, 'product.txt'));
      writeFileSync(join(promoted, 'product.txt'), 'promoted product');
      writeFileSync(join(promoted, 'desktop-secret-123.json'), 'fixture');
      writeFileSync(join(promoted, 'C:\\leftover.txt'), 'fixture');
      view.promoted = promoted;
      const shell = view.commitWithPatch(work, base, 'promoted product');
      const shellFiles = shell.commit ? wg('diff-tree', '--no-commit-id', '--name-only', '-r', '-z', shell.commit).split('\0').filter(Boolean) : [];
      const reports = (s: string) => s.includes('desktop-secret-123.json') && s.includes('desktop secret filename') && s.includes('C:\\\\leftover.txt') && s.includes('filename contains backslash');
      const onlyProduct = (f: string[]) => f.length === 1 && f[0] === 'product.txt';
      const ok = pod.ok && onlyProduct(podFiles) && wg('show', 'HEAD:product.txt') === 'pod product' && reports(pod.out)
        && onlyProduct(overlayFiles) && overlay.commit !== null && wg('show', `${overlay.commit}:product.txt`) === 'capsule product' && reports(overlay.excluded.join('; '))
        && onlyProduct(shellFiles) && shell.commit !== null && wg('show', `${shell.commit}:product.txt`) === 'promoted product' && reports(shell.excluded.join('; '))
        && resets.length === 1 && resets[0]!.paths.length === 1 && resets[0]!.paths[0] === 'desktop-secret-123.json'
        && !resets[0]!.staged.includes('desktop-secret-123.json') && git('ls-files', '--others', '--exclude-standard', '-z').split('\0').includes('C:\\leftover.txt')
        && readFileSync(join(dir, 'desktop-secret-123.json'), 'utf8') === 'fixture'
        && readFileSync(join(dir, 'C:\\leftover.txt'), 'utf8') === 'fixture'
        && git('diff', '--cached', '--name-only', '-z') === ''
        && result.pushed && files.length === 1 && files[0] === 'product.txt'
        && git('show', 'HEAD:product.txt') === 'after'
        && result.line.includes('desktop-secret-123.json') && result.line.includes('desktop secret filename')
        && result.line.includes('C:\\\\leftover.txt') && result.line.includes('filename contains backslash');
      ctx.recorder.event('salvage', { line: result.line, files, resets, pod: pod.out, podFiles, overlay: overlay.excluded, overlayFiles, shell: shell.excluded, shellFiles });
      return ok ? { ok: true } : { ok: false, reason: 'leftovers committed or not reported', diff: JSON.stringify({ line: result.line, files, pod: pod.out, podFiles, overlay: overlay.excluded, overlayFiles, shell: shell.excluded, shellFiles }) };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
