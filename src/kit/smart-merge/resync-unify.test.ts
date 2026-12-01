// SMART-MERGE-RESYNC-UNIFY (0.4.2 P1):
// Verifies that resync-shadow, l8-merge-queue, and legacy train-manager.py route conflict resolution
// through kit/smart-merge (0 mergeMainWithLlmResolve call sites outside llm-conflict-merge / kit).
import { afterEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mergeWorktreeThroughKit } from './index.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

function makeConflictRepo(kind: 'append' | 'semantic'): { repo: string } {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'smart-merge-unify-')));
  dirs.push(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.test');
  git(repo, 'config', 'user.name', 'Unify Test');
  if (kind === 'append') {
    writeFileSync(join(repo, 'notes.md'), '# Notes\n- base\n');
  } else {
    writeFileSync(join(repo, 'value.ts'), "export const value = 'base';\n");
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'base');
  git(repo, 'checkout', '-qb', 'feature');
  if (kind === 'append') {
    writeFileSync(join(repo, 'notes.md'), '# Notes\n- base\n- feature-line\n');
  } else {
    writeFileSync(join(repo, 'value.ts'), "export const value = 'feature';\n");
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'feature');
  git(repo, 'checkout', '-q', 'main');
  if (kind === 'append') {
    writeFileSync(join(repo, 'notes.md'), '# Notes\n- base\n- main-line\n');
  } else {
    writeFileSync(join(repo, 'value.ts'), "export const value = 'main';\n");
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'main');
  git(repo, 'checkout', '-q', 'feature');
  return { repo };
}

describe('SMART-MERGE-RESYNC-UNIFY', () => {
  test('resync-shadow and l8-merge-queue no longer call mergeMainWithLlmResolve; train-manager.py calls eln land smart-merge before autopsy', () => {
    const resyncSrc = readFileSync(join(REPO_ROOT, 'src/loops/orchestrator/resync-shadow.ts'), 'utf8');
    const queueSrc = readFileSync(join(REPO_ROOT, 'src/self-implement/l8-merge-queue.ts'), 'utf8');
    const trainSrc = readFileSync(join(REPO_ROOT, 'scripts/train/legacy/train-manager.py'), 'utf8');

    expect(resyncSrc).not.toContain('mergeMainWithLlmResolve');
    expect(resyncSrc).toContain('kit/smart-merge');
    expect(queueSrc).not.toContain('mergeMainWithLlmResolve');
    expect(queueSrc).toContain('kit/smart-merge');

    const mainMergeStart = trainSrc.indexOf('def main_merge(row, base):');
    const mainMergeEnd = trainSrc.indexOf('def seen_solo(row, base):', mainMergeStart);
    const mainMergeBody = trainSrc.slice(mainMergeStart, mainMergeEnd);
    const smartMergeIdx = mainMergeBody.indexOf("'smart-merge'");
    expect(smartMergeIdx).not.toBe(-1);
    expect(mainMergeBody.slice(smartMergeIdx)).toContain("'autopsy-queue'");
  });

  test('mergeWorktreeThroughKit resolves append-only conflicts structurally with 0 LLM calls', async () => {
    const { repo } = makeConflictRepo('append');
    let llmCalls = 0;
    const outcome = await mergeWorktreeThroughKit(repo, 'main', {
      llm: async () => { llmCalls += 1; throw new Error('LLM must not run on append-only conflict'); },
    });
    expect(outcome.status).toBe('deterministic-resolved');
    expect(outcome.resolvedFiles).toEqual(['notes.md']);
    expect(llmCalls).toBe(0);
    const merged = readFileSync(join(repo, 'notes.md'), 'utf8');
    expect(merged).toContain('- main-line');
    expect(merged).toContain('- feature-line');
  });

  test('mergeWorktreeThroughKit handles semantic conflict via LLM, trips guard on provider block, and aborts on leftover markers', async () => {
    // 1. Provider block banner trips guard and aborts cleanly
    const blocked = makeConflictRepo('semantic');
    const blockedRes = await mergeWorktreeThroughKit(blocked.repo, 'main', {
      llm: async () => '[LLM PROVIDER BLOCKED] unavailable\n',
    });
    expect(blockedRes.status).toBe('conflict-unresolved');
    expect(blockedRes.guardTripped).toBe(true);
    expect(git(blocked.repo, 'status', '--porcelain')).toBe('');

    // 2. Leftover markers are rejected and merge aborted
    const markers = makeConflictRepo('semantic');
    const markerRes = await mergeWorktreeThroughKit(markers.repo, 'main', {
      llm: async (_file, conflicted) => conflicted,
    });
    expect(markerRes.status).toBe('conflict-unresolved');
    expect(markerRes.guardTripped).toBeUndefined();
    expect(git(markers.repo, 'status', '--porcelain')).toBe('');

    // 3. Valid LLM resolution commits cleanly
    const resolved = makeConflictRepo('semantic');
    const okRes = await mergeWorktreeThroughKit(resolved.repo, 'main', {
      llm: async () => "export const value = 'combined';\n",
    });
    expect(okRes.status).toBe('llm-resolved');
    expect(okRes.resolvedFiles).toEqual(['value.ts']);
    expect(readFileSync(join(resolved.repo, 'value.ts'), 'utf8')).toBe("export const value = 'combined';\n");
    expect(git(resolved.repo, 'status', '--porcelain')).toBe('');
  });
});
