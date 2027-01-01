// Directive 16042: real refusal prescription, desk worker, landing and patrol; only the remote check and merge are devices.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { pregateLaneDir, readPregateReceipt } from '../../../kit/receipt/index.js';
import { emptyTrainResult, trainHandlers } from '../../../land-graph/train/body.js';
import { livePorts } from '../../../land-graph/train/live.js';
import { liveManagerDoors, managerAct } from '../../../land-graph/train/manager-act.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { readFocused } from '../../../land-graph/receipt-evidence.js';
import { loadDirectiveLedger, sweepDirectives } from '../../elan-sim/sweep/directives.js';
import { ledgerPaths, readRows } from '../../elan-sim/sweep/findings.js';
import { loadSweepPolicy } from '../../elan-sim/sweep/policy.js';
import { recordSweep } from '../../elan-sim/sweep/sweep.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DIRECTIVE-BREACH-TRAIN-MANAGER-952ACBAC',
  title: 'Train manager repairs refusal causes and clears patrol',
  async run(ctx) {
    const root = ctx.universeRoot, land = join(root, 'land-graph');
    mkdirSync(land, { recursive: true });
    const ledger = join(land, 'ledger.jsonl');
    // source: graphs/land/train-situations.yaml#refusals (one-hour windows and pattern_min_count)
    const before = '2026-12-19T04:30:00.000Z', current = '2026-12-19T05:30:00.000Z';
    const rows = [before, current].flatMap(at => Array.from({ length: 21 }, (_, i) => ({ at, event: 'refused', cls: 'no-receipt', pr: 101 + i % 3 })));
    writeFileSync(ledger, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
    const paths = { stateRoot: root, seatState: root, repo: root, tools: root, ledgerFile: join(root, 'train.jsonl'),
      landLock: join(root, 'land.lock'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'knowhow.md') };
    const ports = livePorts(policy, paths), head = 'a'.repeat(40);
    let clock = Date.parse('2026-12-19T06:00:00.000Z');
    ports.now = () => clock;
    ports.history = () => [];
    ports.ledger = () => {};
    ports.supervise!.post = () => 'signal';
    ports.supervise!.act = (s, now) => managerAct(root, s.remedies, s.now.top, now, liveManagerDoors(root, now, async () => head));
    const adapt = () => trainHandlers([], ports, policy, emptyTrainResult())['land-train-adapt']!({} as never);
    const patrol = loadSweepPolicy(), directive = loadDirectiveLedger(repo).filter(r => r.id === '16042');
    const sweep = () => recordSweep([sweepDirectives(patrol, { stateRoot: root, repoRoot: repo, rows: directive })], patrol,
      { stateRoot: root, map: null, now: new Date(clock), ports: { board: null, mail: null } });
    await adapt();
    const pre = sweep();
    ctx.recorder.event('known_defect', { description: 'Persistent refusals breach directive 16042', rows: pre.rows });
    if (pre.rows.filter(r => r.key === 'TRAIN-MANAGER|directive-breach|16042').length !== 1)
      return simWorldFailure(JSON.stringify(pre), 'known_defect: persistent refusals must be detected');
    const store = liveDeskStore(root), kinds = loadJobKinds(undefined, root);
    const jobs = store.list().filter(j => j.kind === 'pregate-light');
    if (jobs.length !== 3 || jobs.some(j => j.status !== 'queued' || j.params.head !== head) || jobs.map(j => j.params.pr).sort().join(',') !== '101,102,103')
      return simWorldFailure(JSON.stringify(jobs), 'the live refusal door must submit checks for all three heads');
    await adapt();
    if (store.list().length !== 3) return simWorldFailure(JSON.stringify(store.list()), 'a repeated tick must not duplicate checks');
    // source: graphs/policies/job-kinds.yaml#pregate-light.timeout_min
    const timeout = kinds.kinds.get('pregate-light')!.timeoutMin * 60_000;
    const dispatched = dispatchOnce(store, kinds, { nowMs: clock, runnerHost: 'controller', room: () => [{ host: 'worker', free: 3 }], alive: () => true, kill: () => {}, launch: () => 5150 });
    for (const job of dispatched.launched) {
      runJobOnce(root, job.key, () => clock, { onPregateLightDone: () => {}, execPregateLight: j => runPregateLightJob(j, {
        stateRoot: root, seatState: root, timeoutMs: timeout, now: () => clock, ensureCommit: () => ({ ok: true }),
        runRemote: () => ({ kind: 'done', rc: 0, stderr: '', stdout: ['__GATE_DESK_PREGATE_BEGIN__', JSON.stringify({ head, grade: 'L2', focused: ['src/x.test.ts'], failure: null,
          steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }], focusedRaw: ' 3 pass\n 0 fail\n' }), '__GATE_DESK_PREGATE_END__'].join('\n') }),
      }) });
    }
    if (dispatched.launched.length !== 3 || store.list().some(j => j.status !== 'done')) return simWorldFailure(JSON.stringify(store.list()), 'desk must complete all three checks');
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const candidates: PrInfo[] = [101, 102, 103].map(number => ({ number, head, base: 'main', draft: false, state: 'OPEN', title: 'Synthetic change', author: 'TC', files: [`src/${number}.ts`] }));
    const receipt = (n: number, h: string) => readPregateReceipt(join(pregateLaneDir('PREGATE-GREEN', root), `${n}-${h.slice(0, 12)}-worker`), { expectedPr: n });
    const deps: LandDeps = { now: () => new Date(clock), stateRoot: root, mode: 'live', slots: 3, org: { path: org },
      listPrs: async () => candidates, prNow: async n => candidates.find(p => p.number === n) ?? null,
      receipt, olderReceiptHead: () => null, focused: r => readFocused(r, () => ({ ok: false, stdout: '', missing: true })), security: () => [],
      staleRevert: () => ({ ok: true }), land: async () => ({ rc: 0, text: 'merged' }), post: () => {}, record: () => {} };
    const landing = await tickLand(deps);
    if (landing.landed.slice().sort().join(',') !== '101,102,103') return simWorldFailure(JSON.stringify(landing), 'fresh receipts must allow all three landings');
    const prior = readRows(ledgerPaths(root, patrol).findings).filter(r => r.key === 'TRAIN-MANAGER|directive-breach|16042').length;
    // source: graphs/land/train-situations.yaml#refusals (next one-hour window)
    clock = Date.parse('2026-12-19T07:00:00.000Z');
    await adapt();
    const measured = JSON.parse(readFileSync(join(root, 'loop-agents/train-manager/train-supervision.json'), 'utf8'));
    if (measured.kpi.land_refusal_top1_cleared_1h !== 1) return simWorldFailure(JSON.stringify(measured), 'the top refusal must clear within one hour');
    const post = sweep();
    const after = readRows(ledgerPaths(root, patrol).findings).filter(r => r.key === 'TRAIN-MANAGER|directive-breach|16042').length;
    if (post.rows.some(r => r.key === 'TRAIN-MANAGER|directive-breach|16042') || after !== prior)
      return simWorldFailure(JSON.stringify(post), 'patrol must append no new directive 16042 breach');
    return { ok: true, summary: 'Real desk checks repair missing receipts, land all cars, and clear the patrol.' };
  },
}];
