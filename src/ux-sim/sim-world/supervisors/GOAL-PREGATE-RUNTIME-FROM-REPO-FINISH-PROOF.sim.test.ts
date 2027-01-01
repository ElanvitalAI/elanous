import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('PREGATE-RUNTIME-FROM-REPO-FINISH', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pregate-finish-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'PREGATE-RUNTIME-FROM-REPO-FINISH', engine: 'both',
      stateRoot: root, runId: 'pregate-finish', seed: 1, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { preparePregate } from '../../../kit/pregate-runtime/install.js';
import { RUNTIME_TOOLS_REPO_DIR } from '../../../kit/pregate-runtime/drift.js';

test('unknown initial copy and mid-install drift are preserved, unreadable post-install pin rolls back', () => {
  const root = mkdtempSync(join(tmpdir(), 'pregate-canary-'));
  try {
    const repo = join(root, 'repo');
    const tools = join(repo, RUNTIME_TOOLS_REPO_DIR);
    mkdirSync(tools, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    const commit = (text: string) => {
      writeFileSync(join(tools, 'pregate.py'), text);
      git('add', '.');
      git('-c', 'user.name=SimKit', '-c', 'user.email=test@example.org', 'commit', '-qm', 'publish');
      return git('rev-parse', 'HEAD');
    };
    const live = join(root, 'pregate.py');
    const old = commit('old');
    writeFileSync(live, 'unverified');
    expect(() => preparePregate(repo, root, old)).toThrow('drift');
    expect(readFileSync(live, 'utf8')).toBe('unverified');
    writeFileSync(live, 'old');
    preparePregate(repo, root, old)();
    const next = commit('next');
    const publish = preparePregate(repo, root, next);
    writeFileSync(live, 'edited');
    expect(publish).toThrow('drift');
    expect(readFileSync(live, 'utf8')).toBe('edited');
    writeFileSync(live, 'old');
    renameSync(repo, join(root, 'offline'));
    expect(publish).toThrow('unmeasured');
    expect(readFileSync(live, 'utf8')).toBe('old');
    expect(readFileSync(live + '.revision', 'utf8').trim()).toBe(old);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
