import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { localGitLatestPath, type LocalGitLatestState } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { readPregateReceipt, writePregateReceipt } from '../../../kit/receipt/index.js';
import { readLedger, type LandDeps } from '../../../land-graph/land-graph.js';
import { liveSecurityReviewState, loadSecurityReviewPolicy } from '../../../land-graph/security-review-policy.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { boardingEnvelope, livePorts, loadLandTrainPolicyFile, resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, pickTrain } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

// Synthetic admission events at the real resolveCars → pickTrain → runLandTrain doors.
// Process lifecycle edges are n/a: this changes review placement, not process ownership.
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-TRAIN-SEC4-POST-LAND-READER-PROOF', title: 'Security-only boarding follows the shared post-land policy',
  async run({ universeRoot: root, recorder }) {
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const paths: LivePaths = { repo, stateRoot: root, seatState: root, tools: root, ledgerFile: join(root, 'train.jsonl'),
      landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md') };
    const run = gitAt(repo, { timeoutMs: 5000 });
    const git = (...args: string[]) => {
      const r = run(args);
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    git('init', '-q');
    const commit = (...parents: string[]) => git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid',
      'commit-tree', git('write-tree'), ...parents, '-m', 'fixture');
    const main = commit();
    git('update-ref', 'refs/remotes/origin/main', main);
    git('update-ref', 'refs/heads/main', main);
    git('remote', 'add', 'origin', '.');
    const file = 'src/auth/login.ts';
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), 'export const fixture = true;\n');
    git('add', file);
    const head = commit('-p', main);
    const pr = { number: 1, head, files: [file], title: 'fixture', author: '', draft: false, base: 'main', state: 'OPEN' as const };
    const receiptDir = join(root, 'green');
    writePregateReceipt(receiptDir, { pr: 1, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
    const snapshot = localGitLatestPath(root, { slug: null, cwd: repo });
    mkdirSync(dirname(snapshot), { recursive: true });
    const stamp = Date.now();
    writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha: main,
      prRefPrefix: 'refs/remotes/origin/pr', prHeads: { 1: head }, lastOkAt: stamp, lastTryAt: stamp,
      lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0 } satisfies LocalGitLatestState));
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const policyFile = join(root, 'security-review.yaml');
    const setMode = (mode: string) => writeFileSync(policyFile, `version: 1\nmode: ${mode}\n`);
    setMode('post-land');
    let normalReview = false;
    const deps: LandDeps = { mode: 'live', slots: 1, olderReceiptHead: () => null,
      focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      land: async () => { throw new Error('train owns landing'); }, post: () => {}, record: () => {},
      stateRoot: root, now: () => new Date(), prNow: async () => pr, listPrs: async () => [pr],
      receipt: () => readPregateReceipt(receiptDir, { expectedPr: 1 }),
      securityReview: (now: Date) => liveSecurityReviewState(now, loadSecurityReviewPolicy(policyFile)),
      reviewHold: () => normalReview ? { admit: false, cls: 'review-required', why: 'normal review required' }
        : { admit: true, via: 'not-required', why: 'no pre-land review needed' },
    };
    const rows: Record<string, unknown>[] = [];
    const ledger = (row: Record<string, unknown>) => { rows.push(row); };
    let asks = 0;
    const reviewAskAhead: NonNullable<NonNullable<Parameters<typeof resolveCars>[5]>['reviewAskAhead']> = async () => { asks++; return { state: 'queued', line: 'fixture review' }; };
    const queueFile = join(root, 'queue');
    const pick = async () => {
      writeFileSync(queueFile, '1\n');
      return pickTrain({ queue: fileQueueStore(queueFile), ledger, reviewAskAhead,
        resolve: prs => resolveCars(prs, paths, deps, undefined, () => null, { ledger, reviewAskAhead }),
        runTrain: async () => { throw new Error('pick only'); }, wait: async () => {},
      }, policy, new Set(), new Set());
    };
    const boarded = await pick();
    const preLandAsks = asks;
    const cached = boarded[0]?.boarding;
    setMode('blocking');
    const blocked = await pick();
    const reread = boardingEnvelope(deps, paths, pr, undefined, cached);
    setMode('post-land');
    normalReview = true;
    const normal = await pick();
    normalReview = false;
    // A security path can also be a destructive migration; that independent review need remains.
    const migration = 'src/auth/migrations/drop.ts';
    mkdirSync(dirname(join(repo, migration)), { recursive: true });
    writeFileSync(join(repo, migration), 'export const drop = true;\n');
    git('add', migration);
    const mixedHead = commit('-p', main);
    const mixed = boardingEnvelope(deps, paths, { ...pr, head: mixedHead },
      { receipt: { ...deps.receipt(1, head)!, head: mixedHead } });
    // The live land port writes the actual post-land intent. Its only merge command is this local fixture.
    writeFileSync(join(root, 'op-direct-land-v2.sh'), 'exit 0\n');
    const live = livePorts(policy, paths, () => {});
    const result = await runLandTrain(boarded, {
      now: Date.now, ledger: e => { ledger(e); live.ledger(e); }, postLand: live.postLand,
      securityRequired: live.securityRequired, land: live.land,
      main: async () => main, build: async (_, cars) => ({ commit: head, merged: [...cars], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'synthetic check' }),
      review: async () => { throw new Error('unexpected pre-land security review'); },
    }, policy, { root });
    const intents = readLedger(root).filter(r => r.event === 'post-land-review-intent');
    const landed = readLedger(root).filter(r => r.event === 'landed');
    const obs = { boarded: boarded.length, blocked: blocked.length, normal: normal.length, reread: reread.lane,
      preLandAsks, mixed: mixed.lane, landed: result.landed.length, intents: intents.length, marked: landed.filter(r => r.why?.includes('security-review: skipped')).length };
    recorder.event('train.security-review-placement', obs);
    return JSON.stringify(obs) === JSON.stringify({ boarded: 1, blocked: 0, normal: 0, reread: 'review',
      preLandAsks: 0, mixed: 'review', landed: 1, intents: 1, marked: 1 }) ? { ok: true } : { ok: false, diff: JSON.stringify({ obs, rows }) };
  },
}];
