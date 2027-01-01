import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { butlerHome } from '../../../judge-butler/memory.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { deskRoot } from '../../../kit/gate-desk/paths.js';
import { loadElanLedgerPolicy, readRx, rxPath } from '../../../kit/elan-ledger/index.js';
import { judgeSceneRequestLever, liveJudgePorts } from '../../../kit/elan-organ/self-levers-judge.js';
import { liveSelfLevers, rxLogPulls, selfBreachLogPath, selfBreachTick, type SelfLever, type SelfRow } from '../../../kit/elan-organ/self-breach-act.js';
import { leverLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { judgeRequestWaits } from '../../../kit/review-loop/index.js';
import { fileReviewLedgerStore, projectReviewLedger } from '../../../kit/stage-ledger/review.js';

const actor = 'JUDGE-BUTLER';
const flow = { kpi: 'greens_per_hour', dir: 'at_least' as const, target: 10, value: 0 };
const head = 'abcdef123456' + '0'.repeat(28);
const at = new Date('2026-12-21T08:00:00Z');
const rows = (n: number, why: string) => Array.from({ length: n }, (_, i) => ({ cell: `CELL-${i}`, lane: 'evidence', why }));

/** Real self-breach tick and live ledger/desk/checklist writes; git registry and diff are boundaries. */
export function proveLiveElasticDoors(root: string) {
  const previous = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(join(root, 'config'));
  try {
    function setup(name: string, queue: ReturnType<typeof rows>, room = 7) {
      const stateRoot = join(root, name); const home = butlerHome(stateRoot);
      mkdirSync(home, { recursive: true }); mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ queue }));
      writeFileSync(join(home, 'last-scale.json'), JSON.stringify({ maxParallel: 10, capsules: 10 - room }));
      writeFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), JSON.stringify({ at: at.toISOString(), mode: 'live', pr: 12345, head, event: 'landed' }) + '\n');
      return stateRoot;
    }
    function prime(stateRoot: string, lever: string, count: number) {
      const path = selfBreachLogPath(stateRoot, actor);
      mkdirSync(dirname(path), { recursive: true });
      const earlier = new Date(+at - 31 * 60_000).toISOString();
      writeFileSync(path, Array.from({ length: count }, () => JSON.stringify({ at: earlier, actor, kpi: flow.kpi, result: 'pulled', lever, value: 0, target: 10 })).join('\n') + '\n');
    }
    function run(stateRoot: string, lever: string, body: SelfLever) {
      const result = selfBreachTick({ stateRoot, actor, now: at, flow, levers: { [lever]: body } });
      equal(result.pulled[0]?.lever, lever, JSON.stringify(result));
      const entries = readFileSync(selfBreachLogPath(stateRoot, actor), 'utf8').trim().split('\n').map(line => JSON.parse(line) as SelfRow);
      return entries.find(r => r.result === 'pulled' && r.lever === lever && r.at === at.toISOString())!.budget!;
    }
    // self-breach-act.ts applies judgeDemand's elastic cap before calling the real review lever.
    const reviewRoot = setup('review', rows(8, `missing r1 core review clear on #12345@${head.slice(0, 12)}`));
    prime(reviewRoot, 'landed-review-core-request', 4);
    const reviewBudget = run(reviewRoot, 'landed-review-core-request', liveSelfLevers(actor, reviewRoot)['landed-review-core-request']!);
    equal(reviewBudget.cap, 8);
    const review = fileReviewLedgerStore(reviewRoot).read(); ok(review.ok);
    equal(judgeRequestWaits(projectReviewLedger(review.rows)).length, 1);

    // judge-caps.ts bounds scene demand by runner room before self-breach-act.ts opens the live desk door.
    const sceneRoot = setup('scene', rows(11, `supervisors/ELASTIC-SCENE scene receipt on PR #12345 head ${head.slice(0, 12)}`));
    prime(sceneRoot, 'judge-scene-request', 4);
    const ports = { ...liveJudgePorts(sceneRoot), registryAt: () => new Map([['ELASTIC-SCENE', null]]) };
    const sceneBudget = run(sceneRoot, 'judge-scene-request', judgeSceneRequestLever(ports));
    equal(sceneBudget.cap, 7);
    const jobs = fileDeskStore(deskRoot(sceneRoot)).list().filter(j => j.kind === 'sim-scene');
    equal(jobs.length, 10); equal(jobs[0]?.params.head, head);

    // judge-caps.ts defectGroups scales bundle pulls by independent shared causes.
    const bundleQueue = [...rows(5, 'core review'), ...rows(5, 'synthetic').map((r, i) => ({ ...r, cell: `SYN-${i}` })),
      ...rows(5, 'scene receipt').map((r, i) => ({ ...r, cell: `SCENE-${i}` }))];
    const bundleRoot = setup('bundle', bundleQueue);
    const bundleBudget = run(bundleRoot, 'judge-defect-bundle', liveSelfLevers(actor, bundleRoot)['judge-defect-bundle']!);
    equal(bundleBudget.cap, 3);
    const rx = readRx(rxPath(bundleRoot, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()));
    ok(rx.some(r => r.id === 'tc:judge-defect:review-core@2026-12-21' && r.actor === 'TC'));
    // Real cross-door history enforces settle_min=60; two recent pulls must stay held even with room.
    const heldRoot = setup('bundle-settle', bundleQueue);
    const history = leverLogPath(heldRoot, actor); mkdirSync(dirname(history), { recursive: true });
    writeFileSync(history, [50, 10].map(minutes => JSON.stringify({ at: new Date(+at - minutes * 60_000).toISOString(), lever: 'judge-defect-bundle', result: 'pulled' })).join('\n') + '\n');
    const held = selfBreachTick({ stateRoot: heldRoot, actor, now: at, flow,
      levers: { 'judge-defect-bundle': liveSelfLevers(actor, heldRoot)['judge-defect-bundle']! }, otherPulls: rxLogPulls(heldRoot, actor) });
    equal(held.pulled.length, 0);
    ok(held.skipped.some(s => s.lever === 'judge-defect-bundle' && s.why.includes('settling')));
    deepStrictEqual([reviewBudget.cap, sceneBudget.cap, bundleBudget.cap], [8, 7, 3]);

    // self-breach-act.ts computes judge-caps.ts floors for an empty queue before the real levers refuse empty work.
    const emptyRoot = setup('empty', []);
    const emptyLevers = liveSelfLevers(actor, emptyRoot);
    const emptyResult = selfBreachTick({ stateRoot: emptyRoot, actor, now: at, flow, levers: emptyLevers });
    equal(emptyResult.pulled.length, 0);
    const emptyLog = readFileSync(selfBreachLogPath(emptyRoot, actor), 'utf8').trim().split('\n').map(line => JSON.parse(line) as SelfRow);
    const caps = Object.fromEntries(emptyLog.filter(r => r.budget).map(r => [r.budget!.id, r.budget!.cap]));
    deepStrictEqual(caps, { 'judge-review-core-request': 4, 'judge-scene-request': 4, 'judge-rerequest': 6, 'judge-defect-bundle': 2 });
    // judgeDemand must not treat an unreadable queue as a healthy empty one.
    const unreadableRoot = setup('unreadable', []);
    unlinkSync(join(butlerHome(unreadableRoot), 'last-tick.json'));
    const unreadable = selfBreachTick({ stateRoot: unreadableRoot, actor, now: at, flow, levers: liveSelfLevers(actor, unreadableRoot) });
    equal(unreadable.pulled.length, 0);
    ok(unreadable.skipped.some(s => s.lever === 'landed-review-core-request' && s.why.includes('cap 0/h')));
  } finally {
    if (previous) setElanousConfigDir(previous, previousSource); else resetElanousConfigDir();
  }
}
