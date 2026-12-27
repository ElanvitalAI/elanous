import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type GitOut = { status: number | null; stdout: string; stderr: string };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FAILURE-RECORD-TEST-IS-GONE',
  title: 'Missing tests close with removal commit while renamed tests stay open',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'fixture-repo');
    mkdirSync(repo, { recursive: true });
    const state = join(root, 'state');
    mkdirSync(state, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'gone.test.ts'), 'test("gone", () => {});\n');
    writeFileSync(join(repo, 'renamed.test.ts'), 'test("renamed", () => {});\n');
    git('add', '.'); git('commit', '-qm', 'add tests');
    const addCommit = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', addCommit);
    const runGit = (args: readonly string[]): GitOut => {
      try {
        const stdout = execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' });
        return { status: 0, stdout, stderr: '' };
      } catch (error) {
        const e = error as { status?: number; stdout?: string; stderr?: string };
        return { status: e.status ?? 1, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? '') };
      }
    };
    const at = new Date('2026-12-25T00:00:00Z');
    reportTests(state, 'sim-main', at, [
      'gone.test.ts > gone',
      'renamed.test.ts > renamed',
    ]);
    await knownTestTick(state, at, undefined, runGit);
    git('rm', '-q', 'gone.test.ts'); git('mv', 'renamed.test.ts', 'new-name.test.ts');
    git('commit', '-qm', 'remove and rename tests');
    const removalCommit = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', removalCommit);
    await knownTestTick(state, new Date(+at + 1000), undefined, runGit);
    const gone = failures(state).find(row => row.ref === 'gone.test.ts > gone');
    const knownRows = JSON.parse(readFileSync(join(state, 'land-graph/known-tests.json'), 'utf8')).rows as Array<{ testId: string; closed?: string }>;
    const goneKnown = knownRows.find(row => row.testId === 'gone.test.ts > gone');
    const renamed = knownRows.find(row => row.testId === 'new-name.test.ts > renamed');
    const oldNamed = knownRows.find(row => row.testId === 'renamed.test.ts > renamed');
    const removalPresent = gone?.status === 'closed' && gone?.closed !== undefined && gone?.proof === 'test-gone ' + removalCommit && goneKnown?.closed !== undefined;
    const renamedOpen = Boolean(renamed) && renamed?.closed === undefined && oldNamed === undefined;

    const unreadRoot = join(root, 'unreadable');
    reportTests(unreadRoot, 'sim-main', at, ['unknown.test.ts > unknown']);
    const unreadGit = (_args: readonly string[]): GitOut => ({ status: 1, stdout: '', stderr: 'main unavailable' });
    mkdirSync(join(unreadRoot, 'loop-agents', 'fleet-conductor'), { recursive: true });
    writeFileSync(join(unreadRoot, 'loop-agents', 'fleet-conductor', 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    await knownTestTick(unreadRoot, at, undefined, unreadGit);
    const unread = JSON.parse(readFileSync(join(unreadRoot, 'land-graph/known-tests.json'), 'utf8')).rows[0];
    const unreadOpen = Boolean(unread) && unread.closed === undefined;

    ctx.recorder.event('failure-record-test-is-gone', {
      removalProof: removalPresent,
      renamedOpen,
      unreadMainOpen: unreadOpen,
      removalCommit,
      expectedGoneProof: 'test-gone ' + removalCommit,
    });
    return removalPresent && renamedOpen && unreadOpen
      ? { ok: true }
      : simWorldFailure(`closure=${removalPresent} rename=${renamedOpen} unread=${unreadOpen}`);
  },
}];
