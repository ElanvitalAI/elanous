import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { readPullEnvelope } from '../../../kit/gate-desk/pull.js';
import { requiredSceneFixture } from '../../../kit/gate-desk/main-trip-fixture.js';
import { planTick, type ButlerView } from '../../../judge-butler/body.js';
import { mainReceiptAsk } from '../../../land-graph/main-receipt-ask.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { type CellIn, type PrFacts } from '../../../judge-butler/done-when.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'MAIN-RECEIPT-ASKS-LIVE-CELLS-SCENES';
const head = 'b'.repeat(40), main = 'a'.repeat(40), pr = 101;
const contract = (scene: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' },
  core: [{ id: 'C1', claim: 'the feature works', security4: 'none', proof: { kind: 'sim', ref: scene, status: 'new' } }], edges: [] });
const cell = (name: string, status: string, scene: string): CellIn => ({ id: name, title: name, status, evidence: `PR #${pr}`, updatedBy: 'OP', contract: contract(scene) } as CellIn);
const fact = (names: string[]): PrFacts => ({ pr, merged: true, landedHead: head,
  receipt: { head, dir: '/red', focusedFiles: 1, focused: { pass: 0, fail: 1 }, mergeMainError: true },
  files: ['src/example.ts'], securityFindings: [], binding: { declared: names, title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Main receipts ask for live cell scenes', async run(ctx) {
  const failures: string[] = [];
  const equal = (part: string, expected: unknown, observed: unknown) => {
    if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
  };
  const root = join(ctx.universeRoot, `live-scenes-${ctx.seed}`); mkdirSync(root, { recursive: true });
  const state = fileMemory(root).readState();
  const live = cell('LIVE', 'yellow', 'judge/LIVE'), other = cell('OTHER', 'yellow', 'judge/OTHER'), done = cell('REPAIR', 'done', 'supervisors/GOAL-REPAIR-PROOF');
  const plan = (cells: CellIn[]) => {
    const facts = new Map([[pr, fact(cells.map(c => c.id))]]);
    const view: ButlerView = { now: new Date('2026-12-25T00:00:00Z'), version: '0.4.27', main, cells, prFacts: facts, holds: [], blocks: [], hands: [] };
    return planTick(view, state, null, { desk: true }).actions.filter(a => a.kind === 'pregate-light');
  };
  const submitPlan = (actions: ReturnType<typeof plan>, name: string) => {
    const store = liveDeskStore(join(root, name)), kinds = loadJobKinds();
    for (const action of actions) submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: {
      pr: String(action.pr), head: action.head, merged: 'true', on_main: action.onMain ?? '', scenes: (action.scenes ?? []).join(','),
    } }, Date.now());
    return store.list();
  };
  const multiple = submitPlan(plan([live, other, done]), 'multiple');
  equal('C1 job count', 1, multiple.length);
  equal('C1 submitted scenes', 'judge/LIVE,judge/OTHER', multiple[0]?.params.scenes);
  const mixed = submitPlan(plan([live, done]), 'mixed');
  equal('U1 job count', 1, mixed.length);
  equal('U1 submitted scenes', 'judge/LIVE', mixed[0]?.params.scenes);
  equal('U1 no signing cells asks nothing', null, mainReceiptAsk({ fact: fact([done.id]), cells: [done], signingCells: new Set(), main, sent: {}, nowMs: 0, retryMs: 0, max: 3, remeasureMax: 3, jobs: [] }));
  for (const category of ['security', 'money', 'deletion', 'customer', 'real device']) {
    equal(`E1 finished ${category} excludes the job`, 0, plan([live, { ...done, title: category }]).length);
  }
  const missing = cell('MISSING', 'yellow', 'judge/DOES-NOT-EXIST');
  const missingPlan = plan([missing]);
  equal('E1 missing scene is requested', ['judge/DOES-NOT-EXIST'], missingPlan[0]?.scenes);
  // Run the desk workload with an external runner that reports an absent scene as unmeasured.
  const repo = join(root, 'repo'), bin = join(root, 'bin'), desk = join(root, 'desk');
  mkdirSync(repo); mkdirSync(bin);
  const gitBin = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const git = (args: string[]) => {
    const r = spawnSync(gitBin, args, { cwd: repo, encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const g = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (path: string, text: string) => { const dest = join(repo, path); mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, text); };
  g('init', '-qb', 'main'); g('config', 'user.name', 'Scene'); g('config', 'user.email', 'scene@invalid');
  requiredSceneFixture(repo, put); put('package.json', '{"name":"scene"}');
  g('add', '.'); g('commit', '-qm', 'base');
  put('src/example.ts', 'export const feature = true;\n'); g('add', '.'); g('commit', '-qm', 'feature');
  const actualHead = g('rev-parse', 'HEAD');
  put('later', 'main'); g('add', '.'); g('commit', '-qm', 'later'); const actualMain = g('rev-parse', 'HEAD');
  g('update-ref', 'refs/remotes/origin/main', actualMain);
  writeFileSync(join(bin, 'bun'), `#!/usr/bin/env python3
import os,sys
a=sys.argv[1:]
if a[0]=='install' or a[0]=='test': sys.exit(0)
if len(a)>2 and a[1:3]==['sim','run']:
 print('no run was measured'); sys.exit(1)
os.execv(${JSON.stringify(process.execPath)}, [${JSON.stringify(process.execPath)}]+a)
`, { mode: 0o755 });
  const store = liveDeskStore(desk), kinds = loadJobKinds();
  const askedScenes = (missingPlan[0]?.scenes ?? []).join(',');
  const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: String(pr), head: actualHead, merged: 'true', on_main: actualMain, scenes: askedScenes } }, Date.now()).job;
  store.write({ ...job, status: 'running', host: 'worker', startedAt: new Date().toISOString() });
  const runner = { local(_cmd: string, args: string[]) { if (args[0] === 'push') return { rc: 0, stdout: '', stderr: '' }; const r = git(args); return { rc: r.status, stdout: r.stdout, stderr: r.stderr }; }, ssh() { throw new Error('pull transport only'); } };
  runJobOnce(desk, job.key, Date.now, { pregateBoundary: { runner, seatState: desk, pull: true }, onPregateLightDone() {} });
  const launched = store.read(job.key)!;
  const envelope = launched.remoteRun && readPullEnvelope(desk, launched.remoteRun.id);
  const command = envelope && /ELANOUS_STATE_DIR="\$W\/state" ELANOUS_GATE_REMOTE_CHILD=1 [\s\S]*? <\/dev\/null/u.exec(envelope.script)?.[0];
  if (!command) throw new Error('E1 missing scene: desk workload was not emitted');
  const work = spawnSync('sh', ['-c', command], { cwd: repo, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, W: desk, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
  const result = work.stdout.split('\n').find(line => line.startsWith('__GATE_DESK_MAIN__ '));
  const measurement = result ? JSON.parse(result.slice('__GATE_DESK_MAIN__ '.length)) : null;
  equal('E1 absent scene run result', [{ name: 'judge/DOES-NOT-EXIST', exit: null }], measurement?.results?.filter((r: { name: string }) => r.name === 'judge/DOES-NOT-EXIST'));
  equal('E1 absent scene run verdict', 'unmeasured', measurement?.verdict);
  ctx.recorder.event('main-receipt.live-scenes', { failures });
  return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
} }];
