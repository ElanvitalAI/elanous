// COREFIX-50269-2: a failure writing .verified.json after a valid store digest check must preserve the existing shared store and links.
// Real: linkWorktreeDependencies -> ensureSharedDependencyStoreCopy in src/git-fs/worktree.ts.
// Synthetic: temp git repo, read-only .verified.json fault injection, missing direct source after sealing.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { linkWorktreeDependencies } from '../../../git-fs/worktree.js';
import type { SimWorldScenario } from '../types.js';

function makeWritableRecursive(dir: string): void {
  if (!existsSync(dir)) return;
  const pending = [dir];
  while (pending.length > 0) {
    const p = pending.pop()!;
    const stat = lstatSync(p);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      chmodSync(p, stat.mode | 0o700);
      pending.push(...readdirSync(p).map((name) => join(p, name)));
    } else chmodSync(p, stat.mode | 0o600);
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-50269-2',
  title: 'A .verified.json write failure after valid digest check preserves the sealed dependency store and existing links',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const root = mkdtempSync(join(ctx.universeRoot, 'corefix-50269-2-'));
    const repo = join(root, 'repo');
    const store = join(root, 'shared-store');
    const tree1 = join(root, 'tree-1');
    const tree2 = join(root, 'tree-2');
    try {
      mkdirSync(join(repo, 'node_modules', 'fixture-pkg'), { recursive: true });
      mkdirSync(tree1, { recursive: true });
      mkdirSync(tree2, { recursive: true });
      execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main'], { stdio: 'ignore' });
      const pkg = '{"name":"corefix-50269-2","version":"1.0.0"}\n';
      const lock = 'lock-v1\n';
      writeFileSync(join(repo, 'package.json'), pkg);
      writeFileSync(join(repo, 'bun.lock'), lock);
      writeFileSync(join(repo, 'node_modules', 'fixture-pkg', 'package.json'), '{"name":"fixture-pkg","version":"1.0.0"}\n');
      writeFileSync(join(repo, 'node_modules', 'fixture-pkg', 'index.js'), 'sealed-v1');
      for (const tree of [tree1, tree2]) {
        writeFileSync(join(tree, 'package.json'), pkg);
        writeFileSync(join(tree, 'bun.lock'), lock);
      }

      const first = linkWorktreeDependencies(repo, tree1, ['node_modules'], { sharedStoreRoot: store });
      if (!first.linked.includes('node_modules') || first.failed.length > 0) {
        return { ok: false, diff: `initial link failed: ${JSON.stringify(first)}` };
      }

      const sourcePath = realpathSync(join(tree1, 'node_modules'));
      const markerPath = `${sourcePath}.complete.json`;
      const verifiedPath = `${sourcePath}.verified.json`;
      const sourceInoBefore = lstatSync(sourcePath).ino;
      const markerInoBefore = lstatSync(markerPath).ino;

      // Inject write failure on .verified.json while blocking rebuilds so a destructive fallback fails and detaches the existing link.
      if (existsSync(verifiedPath)) chmodSync(verifiedPath, 0o600);
      writeFileSync(verifiedPath, 'corrupt-receipt');
      chmodSync(verifiedPath, 0o444);

      const second = linkWorktreeDependencies(repo, tree1, ['node_modules'], {
        sharedStoreRoot: store,
        copyTree: () => { throw new Error('rebuild-should-not-run'); },
      });
      const third = linkWorktreeDependencies(repo, tree2, ['node_modules'], {
        sharedStoreRoot: store,
        copyTree: () => { throw new Error('rebuild-should-not-run'); },
      });
      const sourceExists = existsSync(sourcePath);
      const sourceInoAfter = sourceExists ? lstatSync(sourcePath).ino : -1;
      const markerInoAfter = existsSync(markerPath) ? lstatSync(markerPath).ino : -1;
      const tree1Content = existsSync(join(tree1, 'node_modules', 'fixture-pkg', 'index.js'))
        ? readFileSync(join(tree1, 'node_modules', 'fixture-pkg', 'index.js'), 'utf8')
        : null;
      const tree2Content = existsSync(join(tree2, 'node_modules', 'fixture-pkg', 'index.js'))
        ? readFileSync(join(tree2, 'node_modules', 'fixture-pkg', 'index.js'), 'utf8')
        : null;

      const ok = second.skippedExistingTarget.includes('node_modules')
        && second.failed.length === 0
        && third.linked.includes('node_modules')
        && third.failed.length === 0
        && sourceExists
        && sourceInoAfter === sourceInoBefore
        && markerInoAfter === markerInoBefore
        && tree1Content === 'sealed-v1'
        && tree2Content === 'sealed-v1';
      ctx.recorder.event('corefix.50269.2', { ok, linked2: second.linked, linked3: third.linked, sourceExists, sourceInoBefore, sourceInoAfter, tree1Content, tree2Content });
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ second, third, sourceExists, sourceInoBefore, sourceInoAfter, markerInoBefore, markerInoAfter, tree1Content, tree2Content }) };
    } finally {
      makeWritableRecursive(root);
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
