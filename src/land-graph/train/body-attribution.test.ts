import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { localGitLatestPath } from '../../kit/gh-governor/open-pr-snapshot.js';
import type { LandDeps, PrInfo } from '../land-graph.js';
import { resolveCars, type LivePaths } from './live.js';

test('real intake carries explicit producer and records refused review before boarding', async () => {
  const root = mkdtempSync(join(tmpdir(), 'subagent-intake-'));
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('commit', '-qm', 'base', '--allow-empty');
    const mainSha = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', mainSha);
    const file = 'src/migrations/drop-synthetic.ts'; mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), 'export const synthetic = true;\n'); git('add', '.'); git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD'); const now = Date.now();
    const snapshot = localGitLatestPath(root, { slug: null, cwd: repo }); mkdirSync(dirname(snapshot), { recursive: true });
    writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha,
      prRefPrefix: 'refs/remotes/origin/pr', prHeads: { 1: head }, lastOkAt: now, lastTryAt: now,
      lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
    const paths: LivePaths = { stateRoot: root, seatState: root, repo, tools: repo, ledgerFile: join(root, 'train.jsonl'),
      landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md') };
    const pr: PrInfo = { number: 1, head, base: 'main', state: 'OPEN', draft: false, title: 'Synthetic', author: 'sim', files: [file], body: 'Body: subagent' };
    let fail = false;
    const d = { stateRoot: root, now: () => new Date(now), prNow: async () => pr, listPrs: async () => [pr],
      receipt: () => ({ dir: join(root, 'green'), head, host: 'sim', focused: [], rawDir: root }),
      reviewHold: () => fail ? { admit: false, cls: 'review-fail', why: 'Synthetic core defect' }
        : { admit: true, via: 'clear' },
    } as unknown as LandDeps;
    const rows: Record<string, unknown>[] = [];
    const resolve = () => resolveCars([1], paths, d, undefined, () => null, { ledger: r => rows.push(r) });
    expect((await resolve()).cars[0]?.workerBody).toBe('subagent');
    fail = true;
    const refused = await resolve();
    expect(refused.cars).toEqual([]);
    expect(refused.skipped[0]).toMatchObject({ workerBody: 'subagent', reviewFail: true });
    expect(rows.filter(r => r.event === 'train.body-outcome')).toEqual([
      { event: 'train.body-outcome', at: now, body: 'subagent', pr: 1, head, outcome: 'review-failed' },
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
