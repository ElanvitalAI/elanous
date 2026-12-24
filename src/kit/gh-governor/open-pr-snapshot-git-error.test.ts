import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ghGovernorPolicyPath, parseGhGovernorPolicy } from './index.js';
import { readLocalPrChangedFiles, refreshLocalGitLatest, type LocalGitRunner } from './open-pr-snapshot.js';

const policy = parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(), 'utf8'));
const target = { slug: 'example/project' };
const sha = 'a'.repeat(40);
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const cases = [
  { name: 'exit code', failure: { status: 128, stdout: '', stderr: '' }, detail: 'exit 128' },
  { name: 'signal', failure: { status: null, stdout: '', stderr: '', signal: 'SIGTERM' }, detail: 'signal SIGTERM' },
  { name: 'spawn error', failure: { status: null, stdout: '', stderr: '', error: new Error('spawn failed'), signal: 'SIGTERM' }, detail: 'spawn failed' },
  { name: 'stderr', failure: { status: 128, stdout: '', stderr: 'fatal: bad ref\n', error: new Error('spawn failed'), signal: 'SIGTERM' }, detail: 'fatal: bad ref' },
];

for (const { name, failure, detail } of cases) {
  for (const mode of ['refresh', 'retry', 'diff'] as const) {
    test(`${mode} reports ${name}`, () => {
      const stateRoot = mkdtempSync(join(tmpdir(), 'snapshot-git-error-'));
      roots.push(stateRoot);
      let fetches = 0;
      const git: LocalGitRunner = (_cwd, args) => {
        if (args[0] === 'fetch') {
          fetches++;
          return mode === 'retry' && fetches !== 2 ? { status: 1, stdout: '', stderr: 'fetch failed' } : { status: 0, stdout: '', stderr: '' };
        }
        if (args[0] === 'rev-parse') return mode !== 'diff' ? failure : { status: 0, stdout: sha, stderr: '' };
        if (args[0] === 'diff') return failure;
        return { status: 0, stdout: '', stderr: '' };
      };
      const deps = { stateRoot, repo: stateRoot, now: () => 100000, policy, git };
      if (mode === 'diff') {
        const setup = refreshLocalGitLatest(target, { ...deps, prNumbers: [], force: true });
        expect(setup.ok).toBe(true);
        const result = readLocalPrChangedFiles(target, 1, deps);
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.reason).toBe(`git diff refs/remotes/origin/main...${policy.localGitLatest.prRefPrefix}/1 failed: ${detail}`);
      } else {
        const result = refreshLocalGitLatest(target, { ...deps, prNumbers: mode === 'retry' ? [1] : [], force: true });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.reason).toBe(`rev-parse refs/remotes/origin/main failed: ${detail}`);
      }
    });
  }
}
