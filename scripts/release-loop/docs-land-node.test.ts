import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listSeatRequests } from '../../src/seat-dispatch/seat-request-ledger.js';
import { add } from '../../src/release-loop/feature-store.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../src/elanous-config-dir.js';
import { runDocsLand } from './docs-land-node.js';
import type { CommandRunner } from './node-verdict.js';

const scratch: string[] = [];
afterEach(() => {
  resetElanousConfigDir();
  delete process.env.ELANOUS_GRAPH_CONTEXT;
  delete process.env.ELANOUS_STATE_DIR;
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true });
});

test('docs-land records MK backlog after publish even on deploy failure; status comes from the checklist', () => {
  const state = join(tmpdir(), `release-docs-${Math.random().toString(36).slice(2)}`);
  const tree = join(state, 'tree');
  const root = join(tmpdir(), `release-docs-follow-state-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tree, { recursive: true });
  mkdirSync(join(root, 'release/9.9.9'), { recursive: true });
  scratch.push(state, root);
  writeFileSync(join(root, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', in: [{ sha: 'landed', title: 'Private title', docs: 'missing', kind: 'feat', line: 'Public line' }],
  }));
  writeFileSync(join(root, 'release/9.9.9/docs-follow-evidence.json'), JSON.stringify({
    items: [{ id: 'F1', sha: 'landed', exposure: { verdict: 'public', judge: 'MK', rubric: 'release/public/expose-rubric.yaml', verifiedAt: '2026-10-05T00:00:00Z' },
      docs: { location: 'https://docs.elanous.ai/9-9-9', publishedAt: '2026-10-05T00:00:00Z', verifiedAt: '2026-10-05T01:00:00Z' } },
      { id: 'F2', sha: 'landed', exposure: { verdict: 'public', judge: 'MK', rubric: 'release/public/expose-rubric.yaml', verifiedAt: '2026-10-05T00:00:00Z' } }],
  }));
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(root);
  add('9.9.9', { id: 'F1', title: 'Feature', status: 'green', updatedAt: '2026-10-05T00:00:00Z', updatedBy: 'MK' }, '9.9.8', '9.9.9');
  add('9.9.9', { id: 'F2', title: 'Not ready', status: 'yellow', updatedAt: '2026-10-05T00:00:00Z', updatedBy: 'MK' }, '9.9.8', '9.9.9');
  const outputs = { publish: { outcome: 'ok', tag: 'v9.9.9' }, docs: { branch: 'release-docs/9.9.9', worktree: tree } };
  process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs });
  let failDeploy = true;
  const run: CommandRunner = (command, args) => {
    if (command === 'bun' && args[0] === 'website/scripts/deploy-pages.ts' && failDeploy) return { status: 1, stdout: '', stderr: 'deployment refused' };
    if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
    if (command === 'git' && args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '9.9.9', previousVersion: '9.9.8' },
    outputs: { ...outputs, publish: { outcome: 'fail', tag: 'v9.9.9' } } });
  expect(() => runDocsLand(run, root, root)).toThrow('publish must succeed before docs land');
  expect(listSeatRequests(root)).toEqual([]);
  process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs });
  const failed = runDocsLand(run, root, root);
  expect(failed).toMatchObject({ outcome: 'fail', summary: 'docs deploy failed: deployment refused',
    docsFollow: { pending: 1, unassessed: 0, ratio: 0, verdict: 'unmeasured' } });
  expect(JSON.parse(readFileSync(join(root, 'release/9.9.9/docs-follow.json'), 'utf8')).coverage)
    .toMatchObject([{ id: 'F1', docs: false, missing: ['docs', 'homepage', 'readme'] }]);
  expect(listSeatRequests(root, { seat: 'MK' })).toMatchObject([{ key: 'docs-follow:9.9.9:F1' }]);
  failDeploy = false;
  const result = runDocsLand(run, root, root);
  expect(result).toMatchObject({ outcome: 'ok', docsFollow: { pending: 1, unassessed: 0, ratio: 0 } });
  const report = JSON.parse(readFileSync(join(root, 'release/9.9.9/docs-follow.json'), 'utf8'));
  expect(report.coverage).toMatchObject([{ id: 'F1', docs: true, missing: ['homepage', 'readme'] }]);
  expect(listSeatRequests(root, { seat: 'MK' })).toHaveLength(1);
  expect(runDocsLand(run, root, root).docsFollow?.pending).toBe(1);
  expect(listSeatRequests(root, { seat: 'MK' })).toHaveLength(1);
});

test('docs-land accepts only the current run owned docs-prefetch tree', () => {
  const root = join(tmpdir(), `release-docs-owner-${Math.random().toString(36).slice(2)}`);
  const runId = '01234567-89ab-cdef-0123-456789abcdef';
  const prefetchRoot = join(root, 'graph-runs', 'release-loop', `${runId}.json.contexts`, 'docs-prefetch');
  const ownTree = join(prefetchRoot, 'tree-11111111-2222-4333-8444-555555555555');
  const foreignTree = join(root, 'graph-runs', 'release-loop', 'another-run.json.contexts', 'docs-prefetch', 'tree-11111111-2222-4333-8444-555555555555');
  mkdirSync(ownTree, { recursive: true });
  mkdirSync(join(root, 'release/9.9.9'), { recursive: true });
  mkdirSync(foreignTree, { recursive: true });
  writeFileSync(join(prefetchRoot, 'claim'), 'worker');
  writeFileSync(join(root, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', in: [] }));
  scratch.push(root);
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(root);
  const context = (worktree: string) => JSON.stringify({ graphId: 'release-loop', runId,
    input: { version: '9.9.9', previousVersion: '9.9.8' },
    outputs: { publish: { outcome: 'ok', tag: 'v9.9.9' }, docs: { branch: 'release-docs/9.9.9', worktree } } });
  let calls = 0;
  const run: CommandRunner = (command, args) => {
    calls += 1;
    if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'remove' && args[3] === ownTree) {
      rmSync(ownTree, { recursive: true, force: true });
    }
    return { status: 0, stdout: '', stderr: '' };
  };

  process.env.ELANOUS_GRAPH_CONTEXT = context(ownTree);
  expect(runDocsLand(run, root, root)).toMatchObject({ outcome: 'ok' });
  expect(calls).toBeGreaterThan(1);
  expect(readFileSync(join(prefetchRoot, 'claim'), 'utf8')).toBe('worker');
  expect(() => readFileSync(join(ownTree, 'missing'), 'utf8')).toThrow();

  calls = 0;
  process.env.ELANOUS_GRAPH_CONTEXT = context(foreignTree);
  expect(() => runDocsLand(run, root, root)).toThrow('invalid docs worktree');
  expect(calls).toBe(0);
});

test('deploy failure retains its original error when follow-up evidence cannot be read', () => {
  const state = join(tmpdir(), `release-docs-${Math.random().toString(36).slice(2)}`);
  const tree = join(state, 'tree');
  const root = join(tmpdir(), `release-docs-follow-state-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tree, { recursive: true });
  mkdirSync(join(root, 'release/9.9.9'), { recursive: true });
  scratch.push(state, root);
  writeFileSync(join(root, 'release/9.9.9/manifest.json'), JSON.stringify({ version: '9.9.9', in: [] }));
  writeFileSync(join(root, 'release/9.9.9/docs-follow-evidence.json'), 'invalid json');
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(root);
  process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '9.9.9', previousVersion: '9.9.8' },
    outputs: { publish: { outcome: 'ok', tag: 'v9.9.9' }, docs: { branch: 'release-docs/9.9.9', worktree: tree } } });
  const run: CommandRunner = (command, args) => {
    if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
    if (command === 'bun' && args[0] === 'website/scripts/deploy-pages.ts') return { status: 1, stdout: '', stderr: 'deployment refused' };
    return { status: 0, stdout: '', stderr: '' };
  };
  expect(runDocsLand(run, root, root)).toMatchObject({ outcome: 'fail', summary: 'docs deploy failed: deployment refused',
    docsFollow: expect.objectContaining({ pending: 0 }) });
  // 깨진 증거는 «증거 없음»으로 세어 보고서는 남는다(이 판엔 칸이 없어 대기열 0).
  expect(readFileSync(join(root, 'release/9.9.9/docs-follow.json'), 'utf8').length).toBeGreaterThan(0);
});

test('broken evidence still leaves the report, with the landed feature counted as unassessed', () => {
  const { root } = followFixture();
  writeFileSync(join(root, 'release/9.9.9/docs-follow-evidence.json'), 'invalid json');
  const run: CommandRunner = (command, args) => {
    if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
    if (command === 'git' && args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
    if (command === 'bun' && args[0] === 'website/scripts/deploy-pages.ts') return { status: 1, stdout: '', stderr: 'deployment refused' };
    return { status: 0, stdout: '', stderr: '' };
  };
  expect(runDocsLand(run, root, root)).toMatchObject({ outcome: 'fail', summary: 'docs deploy failed: deployment refused' });
  // 증거가 깨지면 노출 판정이 없으니 «미판정(unassessed)»으로 남는다 — 보고서는 사라지지 않는다.
  const report = JSON.parse(readFileSync(join(root, 'release/9.9.9/docs-follow.json'), 'utf8'));
  expect(JSON.stringify(report.unassessed)).toContain('F1');
});

test('a deploy-tree cleanup failure does not hide the original deploy error', () => {
  const { root } = followFixture();
  const run: CommandRunner = (command, args) => {
    if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
    if (command === 'git' && args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
    if (command === 'bun' && args[0] === 'website/scripts/deploy-pages.ts') return { status: 2, stdout: '', stderr: 'half deployed' };
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'remove') return { status: 1, stdout: '', stderr: 'busy' };
    return { status: 0, stdout: '', stderr: '' };
  };
  expect(() => runDocsLand(run, root, root)).toThrow('docs deploy incomplete (rc=2): half deployed');
});

function followFixture() {
  const state = join(tmpdir(), `release-docs-${Math.random().toString(36).slice(2)}`);
  const tree = join(state, 'tree');
  const root = join(tmpdir(), `release-docs-follow-state-${Math.random().toString(36).slice(2)}`);
  mkdirSync(tree, { recursive: true });
  mkdirSync(join(root, 'release/9.9.9'), { recursive: true });
  scratch.push(state, root);
  writeFileSync(join(root, 'release/9.9.9/manifest.json'), JSON.stringify({
    version: '9.9.9', in: [{ sha: 'landed', title: 'Private title', docs: 'missing', kind: 'feat', line: 'Public line' }],
  }));
  writeFileSync(join(root, 'release/9.9.9/docs-follow-evidence.json'), JSON.stringify({ items: [{ id: 'F1', sha: 'landed', exposure: { verdict: 'public', judge: 'MK', rubric: 'release/public/expose-rubric.yaml', verifiedAt: '2026-10-05T00:00:00Z' },
    docs: { location: 'https://docs.elanous.ai/9-9-9', publishedAt: '2026-10-05T00:00:00Z', verifiedAt: '2026-10-05T01:00:00Z' } }] }));
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(root);
  add('9.9.9', { id: 'F1', title: 'Feature', status: 'green', updatedAt: '2026-10-05T00:00:00Z', updatedBy: 'MK' }, '9.9.8', '9.9.9');
  process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '9.9.9', previousVersion: '9.9.8' },
    outputs: { publish: { outcome: 'ok', tag: 'v9.9.9' }, docs: { branch: 'release-docs/9.9.9', worktree: tree } } });
  return { root, tree };
}

test('a fetch failure after the landing still records the MK backlog and keeps the fetch error', () => {
  const { root } = followFixture();
  let fetches = 0;
  const run: CommandRunner = (command, args) => {
    if (command === 'git' && args[0] === 'fetch') { fetches += 1; return fetches === 1 ? { status: 0, stdout: '', stderr: '' } : { status: 1, stdout: '', stderr: 'network down' }; }
    if (command === 'git' && args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
  expect(() => runDocsLand(run, root, root)).toThrow('docs landing fetch failed: network down');
  expect(listSeatRequests(root, { seat: 'MK' })).toMatchObject([{ key: 'docs-follow:9.9.9:F1' }]);
});

test('a cleanup failure after a successful deploy records the backlog as deployed and keeps the cleanup error', () => {
  const { root } = followFixture();
  const run: CommandRunner = (command, args) => {
    if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
    if (command === 'git' && args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
    if (command === 'git' && args[0] === 'worktree' && args[1] === 'remove' && !String(args[3] ?? '').includes('release-docs-deploy-')) return { status: 1, stdout: '', stderr: 'busy' };
    return { status: 0, stdout: '', stderr: '' };
  };
  expect(() => runDocsLand(run, root, root)).toThrow('docs worktree cleanup failed: busy');
  expect(listSeatRequests(root, { seat: 'MK' })).toMatchObject([{ key: 'docs-follow:9.9.9:F1' }]);
  const report = JSON.parse(readFileSync(join(root, 'release/9.9.9/docs-follow.json'), 'utf8'));
  expect(report.coverage).toMatchObject([{ id: 'F1', docs: true }]);
});

test('a docs land failure (rc 1) after publish records the backlog', () => {
  const { root } = followFixture();
  const run: CommandRunner = (command, args) => {
    if (command === 'git' && args[0] === 'cat-file') return { status: 1, stdout: '', stderr: '' };
    if (command === 'bun' && args[1] === 'pr') return { status: 1, stdout: '', stderr: 'land refused' };
    return { status: 0, stdout: '', stderr: '' };
  };
  expect(runDocsLand(run, root, root)).toMatchObject({ outcome: 'fail', summary: 'docs land failed: land refused' });
  expect(listSeatRequests(root, { seat: 'MK' })).toMatchObject([{ key: 'docs-follow:9.9.9:F1' }]);
});

test('evidence items that are not objects with an id count as no evidence', () => {
  const { root } = followFixture();
  writeFileSync(join(root, 'release/9.9.9/docs-follow-evidence.json'), JSON.stringify({ items: [null, 3, { noId: true }] }));
  const run: CommandRunner = (command, args) => {
    if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'a'.repeat(40), stderr: '' };
    if (command === 'git' && args[0] === 'cat-file') return { status: 0, stdout: '', stderr: '' };
    if (command === 'bun' && args[0] === 'website/scripts/deploy-pages.ts') return { status: 1, stdout: '', stderr: 'deployment refused' };
    return { status: 0, stdout: '', stderr: '' };
  };
  expect(runDocsLand(run, root, root)).toMatchObject({ outcome: 'fail', summary: 'docs deploy failed: deployment refused' });
  expect(JSON.stringify(JSON.parse(readFileSync(join(root, 'release/9.9.9/docs-follow.json'), 'utf8')).unassessed)).toContain('F1');
});

test('baseline: landing CLI resolves in caller checkout, not its target tree', () => {
  const root = mkdtempSync(join(tmpdir(), 'land-caller-'));
  const docs = mkdtempSync(join(tmpdir(), 'release-docs-'));
  scratch.push(root, docs);
  const origin = join(root, 'origin.git');
  const caller = join(root, 'caller');
  const tree = join(docs, 'tree');
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout;
  };
  git(root, 'init', '--bare', '--initial-branch=main', origin);
  git(root, 'clone', origin, caller);
  git(caller, 'config', 'user.email', 'test@example.invalid');
  git(caller, 'config', 'user.name', 'Test');
  writeFileSync(join(caller, 'README'), 'caller\n');
  git(caller, 'add', 'README');
  git(caller, 'commit', '-m', 'initial');
  git(caller, 'push', 'origin', 'main');
  git(root, 'clone', origin, tree);
  mkdirSync(join(tree, 'bin'));
  writeFileSync(join(tree, 'bin/elanous.mjs'), '// landing boundary fixture\n');
  process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: {
    publish: { outcome: 'ok', tag: 'v9.9.9' }, docs: { branch: 'release-docs/9.9.9', worktree: tree },
  } });
  const invocations: { cwd: string; args: string[] }[] = [];
  const run: CommandRunner = (command, args, cwd) => {
    const actualCwd = cwd ?? process.cwd();
    if (command === 'bun' && args[1] === 'pr') {
      invocations.push({ cwd: actualCwd, args: [...args] });
      return existsSync(join(actualCwd, args[0]!))
        ? { status: 0, stdout: '✓ merge:', stderr: '' }
        : { status: 1, stdout: '', stderr: 'landing CLI unavailable in caller checkout' };
    }
    const result = spawnSync(command, args, { cwd: actualCwd, encoding: 'utf8' });
    return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
  };
  const original = process.cwd();
  try {
    process.chdir(caller);
    const result = runDocsLand(run, root, root);
    expect(result).toEqual({ outcome: 'fail', verdict: 'fail', summary: 'docs land failed: landing CLI unavailable in caller checkout', docsFollow: undefined });
    expect(invocations).toEqual([{ cwd: realpathSync(caller), args: ['bin/elanous.mjs', 'pr', 'land', '--cwd', tree] }]);
    expect(existsSync(join(tree, 'bin/elanous.mjs'))).toBe(true);
  } finally { process.chdir(original); }
});

test('baseline: already landed notes skip landing and preserve deploy failure', () => {
  const { root } = followFixture();
  const repo = mkdtempSync(join(tmpdir(), 'land-already-'));
  scratch.push(repo);
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout;
  };
  git('init', '--initial-branch=main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  mkdirSync(join(repo, 'release/public/docs/releases'), { recursive: true });
  writeFileSync(join(repo, 'release/public/docs/releases/9.9.9.md'), 'already landed\n');
  git('add', '.');
  git('commit', '-m', 'landed');
  git('remote', 'add', 'origin', repo);
  const calls: string[] = [];
  const run: CommandRunner = (command, args) => {
    calls.push(`${command} ${args[0]}`);
    if (command === 'git' && ['fetch', 'cat-file', 'rev-parse'].includes(args[0]!)) {
      const result = spawnSync(command, args, { cwd: repo, encoding: 'utf8' });
      return { status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr };
    }
    if (command === 'bun' && args[0] === 'website/scripts/deploy-pages.ts') return { status: 1, stdout: '', stderr: 'deployment refused' };
    return { status: 0, stdout: '', stderr: '' };
  };
  expect(runDocsLand(run, root, root)).toEqual({
    outcome: 'fail', verdict: 'fail', summary: 'docs deploy failed: deployment refused',
    docsFollow: { pending: 1, unassessed: 0, ratio: 0, verdict: 'unmeasured' },
  });
  expect(calls).toEqual(['git fetch', 'git cat-file', 'git fetch', 'git rev-parse', 'git worktree', 'bun install', 'bun website/scripts/deploy-pages.ts', 'git worktree']);
});

test('baseline: mismatched published tag rejects before any external call', () => {
  const calls: string[] = [];
  const root = mkdtempSync(join(tmpdir(), 'land-invalid-'));
  scratch.push(root);
  process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: {
    publish: { outcome: 'ok', tag: 'v9.9.8' }, docs: { branch: 'release-docs/9.9.9', worktree: '/unused' },
  } });
  const run: CommandRunner = (command) => { calls.push(command); return { status: 0, stdout: '', stderr: '' }; };
  expect(() => runDocsLand(run, root, root)).toThrow('published tag/version mismatch');
  expect(calls).toEqual([]);
  expect(readdirSync(root)).toEqual([]);
});

test('baseline: mismatched docs branch rejects before any external call', () => {
  const calls: string[] = [];
  const root = mkdtempSync(join(tmpdir(), 'land-invalid-branch-'));
  scratch.push(root);
  process.env.ELANOUS_GRAPH_CONTEXT = JSON.stringify({ input: { version: '9.9.9', previousVersion: '9.9.8' }, outputs: {
    publish: { outcome: 'ok', tag: 'v9.9.9' }, docs: { branch: 'release-docs/9.9.8', worktree: '/unused' },
  } });
  const run: CommandRunner = (command) => { calls.push(command); return { status: 0, stdout: '', stderr: '' }; };
  expect(() => runDocsLand(run, root, root)).toThrow('docs branch/version mismatch');
  expect(calls).toEqual([]);
  expect(readdirSync(root)).toEqual([]);
});
