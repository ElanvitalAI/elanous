import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { localGitLatestPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-4BE1F835C44D62D11D56-REST-REMAINING',
  title: 'A legacy light receipt is re-gated once at the same head',
  async run(ctx) {
    const root = ctx.universeRoot;
    const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); git('commit', '-qm', 'base', '--allow-empty');
    const mainSha = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', mainSha);
    writeFileSync(join(repo, 'synthetic.txt'), '101'); git('add', '.'); git('commit', '-qm', 'change');
    const head = git('rev-parse', 'HEAD'); const now = Date.now();
    const snapshot = localGitLatestPath(root, { slug: null, cwd: repo }); mkdirSync(dirname(snapshot), { recursive: true });
    writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha, prRefPrefix: 'refs/remotes/origin/pr', prHeads: { 101: head }, lastOkAt: now, lastTryAt: now, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 }));
    const dir = join(root, 'green'); mkdirSync(dir, { recursive: true });
    const receipt = (ratchet: boolean) => writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: 101, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, ...(ratchet ? [{ name: 'ratchet', exit: 0 }] : [])] }));
    receipt(false);
    const paths: LivePaths = { stateRoot: root, seatState: root, repo, tools: repo, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md') };
    const pr: PrInfo = { number: 101, head, base: 'main', state: 'OPEN', draft: false, title: 'Synthetic', author: 'sim', files: ['synthetic.txt'] };
    const deps = { ...defaultLandDeps(), stateRoot: root, now: () => new Date(now), prNow: async () => pr, listPrs: async () => [pr], receipt: () => ({ dir, head, host: 'sim', focused: [], rawDir: root }), reviewHold: () => ({ admit: true as const, via: 'clear' as const, why: 'no review is open' }) };
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(join(root, 'desk'), () => now);
    const rehome = rehomeDesk(store, kinds, 4, () => ({ stranded: false, why: 'available' }), () => now);
    const resolve = () => resolveCars([101], paths, deps, undefined, () => 'OPEN', { ledger: () => {}, rehome });
    const first = await resolve(); const second = await resolve(); const jobs = store.list(); const job = jobs[0];
    if (first.cars.length !== 0 || second.cars.length !== 0 || first.skipped[0]?.wait !== 'receipt-regate' || second.skipped[0]?.wait !== 'receipt-regate' || jobs.length !== 1 || !job || job.kind !== 'pregate-light' || job.status !== 'queued' || job.params.pr !== '101' || job.params.head !== head || job.params.regate !== 'ratchet-missing') return simWorldFailure(`Repeated intake did not produce one same-head job: ${JSON.stringify({ first, second, jobs })}`);
    store.write({ ...job, status: 'done', endedAt: new Date(now).toISOString(), result: { rc: 0 } });
    const held = await resolve(); const after = store.list();
    if (held.cars.length !== 0 || after.length !== 1 || after[0]?.status !== 'done') return simWorldFailure(`Completed job without a new receipt did not stay held: ${JSON.stringify({ held, after })}`);
    receipt(true);
    const admitted = await resolve();
    if (admitted.cars.length !== 1 || admitted.cars[0]?.pr !== 101) return simWorldFailure(`Ratchet receipt did not board PR 101: ${JSON.stringify(admitted)}`);
    ctx.recorder.event('ratchetless-receipt', { repeatedJobs: jobs.length, afterDoneJobs: after.length, admitted: admitted.cars.length });
    return { ok: true };
  },
}];
