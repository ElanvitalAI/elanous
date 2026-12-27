import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { defaultLandDeps } from '../../cli/land-graph-cli.js';
import { localGitLatestPath } from '../../kit/gh-governor/open-pr-snapshot.js';
import { fileDeskStore, parseJobKinds } from '../../kit/gate-desk/index.js';
import { rehomeDesk } from '../land-desk.js';
import type { PrInfo } from '../land-graph.js';
import { resolveCars, type LivePaths } from './live.js';

for (const seed of [101, 202]) test(`legacy light GREEN is re-gated once at the same head (seed ${seed})`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'train-ratchetless-'));
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('commit', '-qm', 'base', '--allow-empty');
    const mainSha = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', mainSha);
    writeFileSync(join(repo, 'synthetic.txt'), String(seed)); git('add', '.'); git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD'); const now = Date.now();
    const snapshot = localGitLatestPath(root, { slug: null, cwd: repo }); mkdirSync(dirname(snapshot), { recursive: true });
    writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha, prRefPrefix: 'refs/remotes/origin/pr', prHeads: { [seed]: head }, lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
    const dir = join(root, 'green'); mkdirSync(dir);
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: seed, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }] }));
    const paths: LivePaths = { stateRoot: root, seatState: root, repo, tools: repo, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md') };
    const pr: PrInfo = { number: seed, head, base: 'main', state: 'OPEN', draft: false, title: 'Synthetic', author: 'sim', files: ['synthetic.txt'] };
    const d = { ...defaultLandDeps(), stateRoot: root, now: () => new Date(now), prNow: async () => pr, listPrs: async () => [pr], receipt: () => ({ dir, head, host: 'sim', focused: [], rawDir: root }), reviewHold: () => ({ admit: true as const, via: 'clear' as const, why: 'no review is open' }) };
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(join(root, 'desk'), () => now);
    const rehome = rehomeDesk(store, kinds, 4, () => ({ stranded: false, why: 'available' }), () => now);
    const resolve = () => resolveCars([seed], paths, d, undefined, () => 'OPEN', { ledger: () => {}, rehome });
    for (let i = 0; i < 2; i++) {
      const result = await resolve();
      expect(result.cars).toEqual([]);
      expect(result.skipped[0]?.wait).toBe('receipt-regate');
    }
    const jobs = store.list();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ kind: 'pregate-light', status: 'queued', params: { pr: String(seed), head, regate: 'ratchet-missing' } });
    store.write({ ...jobs[0]!, status: 'done', endedAt: new Date(now).toISOString(), result: { rc: 0 } });
    expect((await resolve()).cars).toEqual([]);
    expect(store.list()).toHaveLength(1);
    expect(store.list()[0]?.status).toBe('done');
    writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: seed, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'ratchet', exit: 0 }] }));
    expect((await resolve()).cars.map(car => car.pr)).toEqual([seed]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
