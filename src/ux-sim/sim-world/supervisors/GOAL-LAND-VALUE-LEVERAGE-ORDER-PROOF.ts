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
import { parseLandTrainPolicy, trainKpis, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore, pickTrain, serveQueue, type ServeDeps } from '../../../land-graph/train/queue.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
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
      writePregateReceipt(join(root, 'green', String(number)), { pr: number, head, status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [{ name: 'ratchet', exit: 0 }] });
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
    // Exercise the production picker with an on-disk queue and external car facts supplied by the world.
    const orderFile = join(root, 'leverage-window.queue');
    const note = (hour: number) => `green=2026-12-20T0${hour}:00Z`;
    writeFileSync(orderFile, [1, 2, 3, 4].map(pr => `${pr}|${note(pr)}\n`).join(''));
    const orderQueue = fileQueueStore(orderFile);
    const facts = new Map<number, Car>();
    for (const [pr, score, file] of [[1, 40, 'docs/one.md'], [2, 30, 'src/two.ts'], [3, 20, 'docs/three.md'], [4, 10, 'src/four.ts']] as const)
      facts.set(pr, { pr, head: `head${pr}`, files: [file], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', leverage: { p0: false, score, reasons: [] } });
    const asked: number[][] = [];
    const deps: ServeDeps = { queue: orderQueue, ledger: () => {}, wait: async () => {}, runTrain: async () => emptyTrainResult(),
      resolve: async prs => { asked.push([...prs]); return { cars: prs.map(pr => facts.get(pr)!), skipped: [] }; } };
    // source: graphs/policies/land-train.yaml — small window and freshness turn expose selection versus boarding.
    const windowPolicy = { ...policy, intake: { ...policy.intake, window: 3 }, train: { ...policy.train, freshFirst: 1 } };
    const ordered = await pickTrain(deps, windowPolicy, new Set(), new Set(), undefined, undefined, undefined, false, new Map(), undefined, [], new Set([4]));
    if (asked.map(prs => prs.join()).join('|') !== '4|1|3' || ordered.map(car => car.pr).join() !== '1,3,4' || orderQueue.read().map(row => row.pr).join() !== '2')
      return simWorldFailure('fresh window or leverage order differs', JSON.stringify({ asked, ordered: ordered.map(car => car.pr), remaining: orderQueue.read() }));
    writeFileSync(orderFile, [1, 2, 3, 4].map(pr => `${pr}|${note(pr)}\n`).join(''));
    const productOrder = await pickTrain({ ...deps, queue: fileQueueStore(orderFile) }, windowPolicy, new Set(), new Set());
    if (productOrder.map(car => car.pr).join() !== '1,3,4')
      return simWorldFailure('product preference changed leverage order', JSON.stringify(productOrder.map(car => car.pr)));

    const owedFile = join(root, 'leverage-owed.queue');
    writeFileSync(owedFile, `1|${note(1)}\n`);
    const owedQueue = fileQueueStore(owedFile), owedFacts = new Map<number, Car>();
    owedFacts.set(1, { pr: 1, head: 'head1', files: ['src/shared.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', leverage: { p0: false, score: 1, reasons: [] } });
    let owedClock = now;
    const owedDeps: ServeDeps = { ...deps, queue: owedQueue, now: () => owedClock,
      resolve: async prs => ({ cars: prs.map(pr => owedFacts.get(pr)!), skipped: [] }) };
    const rides: number[] = [], kept: string[] = [];
    // source: graphs/policies/land-train.yaml — use the configured passed_over_max and advance past receipt_max_age_min.
    for (let n = 0; n <= policy.train.passedOverMax!; n++) {
      owedClock += policy.train.receiptMaxAgeMin * 60_000;
      const pr = n + 2;
      owedFacts.set(pr, { pr, head: `head${pr}`, files: ['src/shared.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', leverage: { p0: false, score: 50, reasons: [] } });
      writeFileSync(owedFile, `${owedQueue.read().map(row => `${row.pr}|${row.note}\n`).join('')}${pr}|${note(2)}\n`);
      const train = await pickTrain(owedDeps, policy, new Set(), new Set());
      rides.push(train[0]?.pr ?? -1);
      if (n < policy.train.passedOverMax!) kept.push(owedQueue.read().find(row => row.pr === 1)?.note ?? 'missing');
    }
    const agedDeps: Pick<LandDeps, 'stateRoot' | 'now' | 'prNow' | 'receipt' | 'reviewHold'> = {
      stateRoot: root, now: () => new Date(owedClock),
      prNow: async () => ({ ...inputs[0]!, title: 'edit', body: '칸: DOC-TWEAK' }),
      receipt: n => readPregateReceipt(join(root, 'green', String(n)), { expectedPr: n }),
      reviewHold: p => reviewAdmission({ pr: p.number, head: p.head, title: p.title, files: p.files, labels: [],
        landHold: null, pregateSecurity: { status: 'PASS', candidates: 0 }, now: owedClock, waivers: [],
        carries: () => ({ same: false, unmeasured: false, reason: 'one receipt per PR' }),
        reviews: [{ head: p.head, verdict: 'PASS', reviewer: '', at: new Date(now).toISOString() }] }, reviewPolicy),
    };
    const aged = await resolveCars([1], paths, agedDeps as LandDeps);
    if (rides.join() !== '2,3,4,1' || kept.join('|') !== `${note(1)}|${note(1)}|${note(1)}` ||
      aged.cars[0]?.pr !== 1 || !aged.cars[0]?.receipt || aged.skipped.length > 0)
      return simWorldFailure('GREEN or passed-over turn differs', JSON.stringify({ rides, kept, aged }));
    const p0File = join(root, 'leverage-p0-owed.queue');
    writeFileSync(p0File, `1|p0 ${note(1)}\n`);
    const p0Queue = fileQueueStore(p0File), p0Facts = new Map<number, Car>();
    p0Facts.set(1, { ...owedFacts.get(1)!, leverage: { p0: true, score: 1, reasons: [] } });
    const p0Deps: ServeDeps = { ...deps, queue: p0Queue, resolve: async prs => ({ cars: prs.map(pr => p0Facts.get(pr)!), skipped: [] }) };
    const p0Rides: number[] = [];
    // source: graphs/policies/land-train.yaml — repeat the configured fairness threshold within P0.
    for (let n = 0; n <= policy.train.passedOverMax!; n++) {
      const pr = n + 2;
      p0Facts.set(pr, { ...owedFacts.get(pr)!, leverage: { p0: true, score: 50, reasons: [] } });
      writeFileSync(p0File, `${p0Queue.read().map(row => `${row.pr}|${row.note}\n`).join('')}${pr}|p0 ${note(2)}\n`);
      p0Rides.push((await pickTrain(p0Deps, policy, new Set(), new Set()))[0]?.pr ?? -1);
    }
    if (p0Rides.join() !== '2,3,4,1') return simWorldFailure('P0 passed-over turn differs', JSON.stringify(p0Rides));
    ctx.recorder.event('train.leverage-window', { asked, ordered: ordered.map(car => car.pr), rides, kept, p0Rides });
    return { ok: true };
  },
}];
