import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { latestTrainLeverage } from '../../../cli/land-train-cli.js';
import { writeRoster } from '../../../kit/work-pull/index.js';
import { loadPipelineCheckPolicy, PIPELINE_CHECK_POLICY } from '../../../kit/pipeline-check/index.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { localGitLatestPath, type LocalGitLatestState } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { readPregateReceipt, writePregateReceipt } from '../../../kit/receipt/index.js';
import { appendLedger, type LandDeps } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, reviewAdmission } from '../../../land-graph/review-hold.js';
import { activeBoardVersion } from '../../../ops-dashboard/current-version.js';
import { createGreenIntake } from '../../../land-graph/train/green-intake.js';
import { loadLandTrainPolicyFile, resolveCars, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, trainKpis } from '../../../land-graph/train/plan.js';
import { fileQueueStore, serveQueue } from '../../../land-graph/train/queue.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-LAND-VALUE-LEVERAGE-ORDER-PROOF',
  title: 'A fresh supply breach promotes DSP, with MUST rank and P0 preserved',
  async run(ctx) {
    const root = ctx.universeRoot;
    const now = Date.parse('2026-12-20T00:00:00Z');
    const policy = parseLandTrainPolicy(loadLandTrainPolicyFile());
    const decide = policy.decide!;
    const w = decide.leverage!;
    const dir = join(root, loadPipelineCheckPolicy(PIPELINE_CHECK_POLICY, d => d).run.stateDir);
    mkdirSync(dir, { recursive: true });
    const repo = join(root, 'repo');
    mkdirSync(repo, { recursive: true });
    const paths: LivePaths = { repo, stateRoot: root, seatState: root, tools: repo, ledgerFile: join(root, 'train.jsonl'),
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
    const mainSha = commit();
    git('update-ref', 'refs/remotes/origin/main', mainSha);
    const inputs = ['docs/edit.md', 'src/change.ts', 'src/dispatch/claim.ts'].map((file, i) => {
      const number = i + 1;
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), 'change\n'.repeat([1, 4, 8][i]!));
      git('read-tree', mainSha);
      git('add', file);
      const head = commit('-p', mainSha);
      writePregateReceipt(join(root, 'green', String(number)), { pr: number, head, status: 'LIGHT_PASS_NOT_FULL_GATE' });
      return { number, head, files: [file], author: '', draft: false, base: 'main', state: 'OPEN' as const };
    });
    const snapshot = localGitLatestPath(root, { slug: null, cwd: repo });
    mkdirSync(dirname(snapshot), { recursive: true });
    const stamp = Date.now();
    writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, repo, mainRef: 'refs/remotes/origin/main', mainSha,
      prRefPrefix: 'refs/remotes/origin/pr', prHeads: Object.fromEntries(inputs.map(p => [p.number, p.head])),
      lastOkAt: stamp, lastTryAt: stamp, lastError: null, lastFailure: null, lastRecovery: null, refreshes: 1, failures: 0,
    } satisfies LocalGitLatestState));
    const reviewPolicy = loadReviewHoldPolicy();
    const refuse = (head: string) => appendLedger(root, { at: new Date(now).toISOString(), mode: 'live',
      event: 'refused', cls: 'merge-conflict', pr: 1, head });
    refuse(mainSha); // An older head of the same PR must not incur the penalty.
    const rows: Record<string, unknown>[] = [];
    const ledger = (row: Record<string, unknown>) => { rows.push(row); };
    writeFileSync(join(root, 'train.queue'), '');
    const queue = fileQueueStore(join(root, 'train.queue'));
    const intake = createGreenIntake({ dir, queue, ledger, ledgerFile: join(root, 'train.jsonl'),
      facts: async () => new Map(), readCurrent: () => undefined }, { cap: 1, windowMs: 1, tickMs: 1 });
    const mismatches: unknown[] = [];
    const ride = async (idle: number, urgent = false, hetero = false, empty = false) => {
      writeFileSync(join(dir, 'last.json'), JSON.stringify({ row: { at: new Date(now).toISOString() },
        facts: { measures: { idle_hosts: idle, conductor_feature_queue: 30 } } }));
      const deps: Pick<LandDeps, 'stateRoot' | 'now' | 'prNow' | 'receipt' | 'reviewHold'> = {
        stateRoot: root, now: () => new Date(now),
        prNow: async n => ({ ...inputs[n - 1]!, title: urgent && n === 1 ? '[P0] docs' : 'edit',
          body: '칸: ' + [hetero ? 'HETERO-UNION-FIX' : 'DOC-TWEAK', 'MUST-CHANGE', 'DSP-CLAIM'][n - 1] }),
        receipt: n => readPregateReceipt(join(root, 'green', String(n)), { expectedPr: n }),
        reviewHold: p => reviewAdmission({ pr: p.number, head: p.head, title: p.title, files: p.files, labels: [],
          landHold: null, pregateSecurity: { status: 'PASS', candidates: 0 }, now, waivers: [],
          carries: () => ({ same: false, unmeasured: false, reason: 'one receipt per PR' }),
          reviews: [{ head: p.head, verdict: 'PASS', reviewer: '', at: new Date(now).toISOString() }] }, reviewPolicy),
      };
      writeFileSync(join(root, 'train.queue'), empty ? '' : inputs.map(p => p.number + '|green-intake\n').join(''));
      await serveQueue({ queue, ledger, now: () => now, stop: () => true, wait: async () => {},
        resolve: prs => resolveCars(prs, paths, deps as LandDeps),
        greenDeparture: intake.departure,
        // Return every car to exercise real departure history without merging anything.
        runTrain: async train => ({ status: 'done', path: [], runId: undefined, landed: [], refused: [], culprits: [],
          sentBack: train.map(c => ({ pr: c.pr, why: 'synthetic conflict', park: { head: c.head } })),
          deferred: [], trains: [], human: [], adjustments: [], speculation: { started: 0, kept: 0, discarded: 0 },
          kpis: trainKpis({ checks: 0, greenChecks: 0, landed: 0, startedAt: now, endedAt: now }) }),
      }, policy);
      const events = rows.splice(0);
      const take = events.find(r => r.event === 'train.take');
      const scores = latestTrainLeverage(JSON.stringify(take ?? {}));
      const departures = events.filter(r => r.event === 'train.green-departure');
      if (!empty && (!scores.length || JSON.stringify(take?.prs) !== JSON.stringify(scores.map(s => s.pr)) ||
        departures.length !== scores.length || scores.some((s, i) => s.pr !== departures[i]?.pr || s.score !== departures[i]?.score)))
        mismatches.push({ take, departures });
      return { scores, refused: events.find(r => r.event === 'train.leverage-refused') };
    };
    const { refused } = await ride(0, false, false, true);
    if (refused?.reason !== 'empty-window') return simWorldFailure(JSON.stringify({ refused }));
    const { scores: absent } = await ride(0);
    writeRoster(root, { version: activeBoardVersion(), cells: ['FIRST', 'SECOND', 'MUST-CHANGE'], by: 'OP', nowMs: now });
    const { scores: red } = await ride(4), { scores: green } = await ride(0), { scores: urgent } = await ride(4, true);
    const { scores: before } = await ride(0, false, true);
    refuse(inputs[0]!.head);
    const { scores: after } = await ride(0, false, true);
    ctx.recorder.event('train.leverage', { red, green, absent, urgent, before, after });
    if (mismatches.length) return simWorldFailure(JSON.stringify(mismatches));
    if (before.map(r => r.pr).join() !== '3,1,2' || after.map(r => r.pr).join() !== '3,2,1' ||
      before[1]?.score !== w.small + w.hetero || after[2]?.score !== before[1].score - w.staleConflict ||
      !after[2]?.reasons.includes('stale conflict')) return simWorldFailure(JSON.stringify({ before, after }));
    if (red[2]?.score !== w.small || red.map(r => r.pr).join() !== '3,2,1' || urgent[0]?.pr !== 1) return simWorldFailure(JSON.stringify({ red, urgent }));
    const [dsp] = red;
    if (!dsp?.reasons.includes('unblock DSP/supply') || dsp.score !== w.unblock + w.capacity + 0.5 ||
      green[0]?.score !== w.capacity + 0.5 || red[1]?.score !== w.must / 3 + 1 || absent.find(r => r.pr === 2)?.score !== 1)
      return simWorldFailure(JSON.stringify({ red, green, absent }));
    return { ok: true };
  },
}];
