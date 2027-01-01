import { opsNumber } from '../../../kit/ops-values/reader.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneTransportPending, cancel, collect, finish, submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { butlerHome, fileMemory } from '../../../judge-butler/memory.js';
import { createPrFactsPort } from '../../../kit/pr-facts/port.js';
import { PR_FACTS_BEGIN, PR_FACTS_END } from '../../../kit/pr-facts/worker.js';
import { makeInputFp, prFactsJobParams } from '../../../kit/pr-facts/envelope.js';
import { measureStageSlots } from '../../../kit/stage-slots/live.js';
import { demandExtra, loadSpotPolicy } from '../../../res-graphs/spot-workers.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import * as remote from '../../../self-implement/gate-remote.js';

import { defaultChecklistEvidenceRunDeps, runChecklistEvidence } from '../../../cli/release-checklist-read-cli.js';
import { runTick, type ButlerPorts, type ButlerView, type DeskPort } from '../../../judge-butler/body.js';
import * as git from '../../../git-fs/smart-run.js';
import * as builds from '../../../fed-observe/sources-live.js';
import * as receipts from '../../../kit/requirement-judge/sim-evidence-receipts.js';

test('GOAL-JUDGE-VIA-FLEET-BODY-PROOF · fleet-only room, interrupted worker, fresh and drained evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'judge-fleet-'));
  const before = { ...process.env };
  const now = Date.now();
  const run = spyOn(remote, 'runOnRemote').mockReturnValue({ kind: 'infra', reason: 'ssh connection closed' });
  try {
    const ledgerPath = resourceLedgerPath(root);
    Object.assign(process.env, { RESOURCE_FACTS_LEDGER: ledgerPath, ELANOUS_STATE_DIR: root, ELANOUS_PHASE_OFF: '1' });
    const bodies = Array.from({ length: 10 }, (_, i) => ({ host: 'body-' + i, free: 1 }));
    for (const { host } of bodies) {
      const result = writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason: 'synthetic admission',
        addTags: ['role:hand', 'capability:userns'] }, { ledgerPath, now: new Date(now - 1) });
      expect(result.result).toBe('applied');
    }
    writeHostFacts(bodies.map(({host}) => ({ host, reachable: true, ncpu: 16, load1: 1, memAvailGb: 32, diskFreeMb: 60000 })), new Date(now), ledgerPath);
    const store = liveDeskStore(root);
    const kinds = loadJobKinds();
    const by = 'JUDGE-BUTLER';
    const head = 'a'.repeat(40);
    const params = prFactsJobParams({ pr: 1, head, old: null, main: head, build: head, policyHash: 'b'.repeat(64) });
    const facts = submit(store, kinds, { by, kind: 'pr-facts', params }, now).job;
    const launched: Job[] = [];
    const boundary = {
      room: (lane: string) => lane === 'hand-placement' ? [...bodies, { host: 'unregistered', free: 50 }] : [],
      launch: (j: Job) => { launched.push(j); return process.pid; },
    };
    liveDispatch(root, now, boundary);
    expect(launched.map(j => j.host)).toEqual(['body-0']);
    expect(runJobOnce(root, facts.key, () => now)?.result?.why).toBe('infra ssh connection closed');
    expect(run.mock.calls[0]![0]).toMatchObject({ host: 'body-0', commit: head, argv: ['bun', 'src/kit/pr-facts/worker.ts', JSON.stringify(params)] });
    expect(liveDispatch(root, now, boundary).infraRequeued).toHaveLength(1);
    expect(store.read(facts.key)).toMatchObject({ host: 'body-1', attempt: 2, infraAttempts: 1 });
    expect(finish(store, facts.key, 1, { rc: 0 }, now)).toMatchObject({ status: 'running', attempt: 2 });
    runJobOnce(root, facts.key, () => now);
    expect(liveDispatch(root, now, boundary).infraRequeued).toBeUndefined();
    expect(submit(store, kinds, { by, kind: 'pr-facts', params }, now).reused).toBe(true);

    // The sign draft reads only an attempt-bound envelope, never worker stdout alone.
    const input = { pr: 2, head, old: null, main: head, build: head, policyHash: 'c'.repeat(64) };
    const waiting: number[] = [];
    const port = createPrFactsPort({ by, desk: () => ({ store, kinds }), inputs: () => input,
      home: butlerHome(root), pending: pr => waiting.push(pr), prefetchMax: 1, log: () => {} });
    expect(port(2, head, null, false)).toBeUndefined();
    expect(waiting).toEqual([2]);
    const job = liveDispatch(root, now, boundary).launched[0]!;
    const result = { ownChangeOk: true, ownScenes: ['RTU-CACHE-LRU'], diffScenes: [] };
    const block = JSON.stringify({ inputFp: makeInputFp(input), reasons: ['measured'], result });
    run.mockReturnValue({ kind: 'ran', host: job.host!, commit: head, rc: 0, stderr: Buffer.alloc(0), ms: 1,
      stdout: Buffer.from([PR_FACTS_BEGIN, block, PR_FACTS_END, ''].join('\n')) });
    expect(runJobOnce(root, job.key, () => now)?.status).toBe('done');
    expect(port(2, head, null, false)).toEqual(result);

    // #58517: the desk reads the tools of a scene at the head it is asked for, so the scene runs name a commit that exists.
    const sceneHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: import.meta.dir, encoding: 'utf8' }).trim();
    const queue = Array.from({ length: 300 }, (_, i) => ({ cell: 'cell-' + i, lane: 'evidence', since: new Date(now - i * 60_000).toISOString() }));
    for (const [i, { cell }] of queue.entries()) {
      if (i % 2) submit(store, kinds, { by, kind: 'e4-evidence', params: { cell, build: head, version: 'test' } }, now);
      else submit(store, kinds, { by, kind: 'sim-scene', params: { cell, review_fleet: '1', world: 'worker', scene: 'RTU-CACHE-LRU', pr: '1', head: sceneHead } }, now);
    }
    // HEAL-SANITY-ACTS (#49233): a declared tag cannot replace a fresh probe.
    expect(liveDispatch(root, now, boundary).running).toBe(0);
    expect(liveWriteRows(bodies.map(({ host }) => ({ host, row: {
      at: new Date(now).toISOString(), verdict: 'ready' as const, passed: ['base', 'userns', 'git_identity', 'gh', 'codex', 'work_tree', 'eln_version'], failed: [],
      reason: 'synthetic hand readiness probes',
    } })), ledgerPath, new Date(now))).toBe(bodies.length);
    resetResourceFactsCache();
    const report = liveDispatch(root, now, boundary);
    // STAGE-ELASTIC-JUDGE-FLEET-SHARE (#49532): demand fills the measured room.
    expect(report.running).toBe(bodies.length);
    expect(new Set(report.launched.map(j => j.host))).toEqual(new Set(bodies.map(b => b.host)));
    expect(new Set(report.launched.map(j => j.kind))).toEqual(new Set(['e4-evidence', 'sim-scene']));
    expect(report.launched.every(j => j.host?.startsWith('body-'))).toBe(true);
    expect(liveDispatch(root, now, boundary).launched).toHaveLength(0);

    // Withdraw the measured bodies before observing unmet demand.
    process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(join(root, 'drained'));
    const home = join(root, 'loop-agents/judge-butler');
    mkdirSync(home, { recursive: true });
    const demand = (rows: typeof queue, at = now) => {
      writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: new Date(at).toISOString(), queue: rows }));
      const snapshot = measureStageSlots({ now, stateRoot: root, review: null, landActiveTick: null }).snapshot;
      const judge = snapshot.stages.judge!;
      return { judge, extra: demandExtra({ stages: { judge } }, loadSpotPolicy())?.extra };
    };
    // Aged demand saturates the configured ceiling, independently of available bodies.
    const full = demand(queue);
    expect(full.judge.queueDepth).toBe(300);
    expect(full.judge.oldestAgeMin).toBe(299);
    expect(full.judge.cap).toBe(opsNumber('stage-slots.yaml#judge_evidence.max_bodies', root));
    expect(full.judge.cap).toBeGreaterThan(bodies.length);
    expect(full.judge.localRoom).toBe(0);
    expect(full.extra).toBe(full.judge.cap);
    // #49852: queued desk work remains demand even with an empty/stale butler snapshot.
    const withoutSnapshot = demand([]);
    expect(withoutSnapshot.extra).toBeGreaterThanOrEqual(opsNumber('stage-slots.yaml#judge_evidence.start', root));
    expect(demand(queue, now - 86_400_000).extra).toBe(withoutSnapshot.extra);
    for (const job of store.list()) cancel(store, job.key, now);
    expect(store.list().some(j => j.status === 'queued' || j.status === 'running')).toBe(false);
    expect(demand([]).extra).toBe(0);
    expect(demand(queue, now - 86_400_000).extra).toBe(0);
  } finally {
    run.mockRestore();
    for (const k of ['RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_PHASE_OFF']) {
      if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
    }
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

test('M1/M3 · only the reserved E4 host runs and only the current attempt appends', () => {
  const root = mkdtempSync(join(tmpdir(), 'reserved-'));
  try {
    const store = liveDeskStore(root), host = 'selected', version = 'test', cell = 'CELL', build = 'a'.repeat(40);
    const job = submit(store, loadJobKinds(), { kind: 'e4-evidence', by: 'JUDGE-BUTLER', params: { cell, version, build } }, Date.now()).job;
    store.write({ ...job, status: 'running', host });
    const called: string[] = [], lines: string[] = [];
    const item = { id: cell, status: 'yellow' as const, title: '완료 경계 증거 명령: bun test src/els/', updatedAt: '', updatedBy: 'OP' };
    const deps = { ...defaultChecklistEvidenceRunDeps(job.by, () => true), readItem: () => item, localHost: () => 'local',
      reservation: { root: store.root, key: job.key, attempt: 1 }, preferHost: host, hostHealth: () => null, headSha: () => build,
      registryHosts: () => [{ key: 'other', host: 'other' }], appendEvidence: (_v: string, _i: unknown, line: string) => lines.push(line),
      logDispatch: () => {}, remoteEventObserved: () => true };
    expect(() => runChecklistEvidence(version, cell, { ...deps, dispatch: r => { called.push(r.host); return { kind: 'unreachable', reason: 'lost' }; } })).toThrow();
    expect(called).toEqual([host]);
    const measure = () => runChecklistEvidence(version, cell, { ...deps, dispatch: r => ({ kind: 'ran', rc: 0, outputTail: '',
      receipt: { ...r, rc: 0, at: new Date().toISOString(), durationMs: 1, selfReportedHost: host, command: r.argv.join(' ') } }) });
    measure();
    store.write({ ...job, status: 'running', attempt: 2, host });
    expect(measure).toThrow('Stale evidence reservation');
    expect(lines).toHaveLength(1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('M2/M3 · summary-less transport exhaustion, fresh body and late seed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'transport-')), runRoot = join(root, '.elanous-test');
  const head = 'a'.repeat(40), cell = 'CELL', by = 'JUDGE-BUTLER', scene = 'RTU-CACHE-LRU', world = 'worker';
  const store = liveDeskStore(root), kinds = loadJobKinds(), now = Date.now(), bodies = ['first', 'second'], cards: string[] = [];
  const job = submit(store, kinds, { by, kind: 'sim-scene', params: { cell, world, scene, pr: '1', head } }, now).job;
  const read = spyOn(git, 'gitAt').mockReturnValue(args => ({ status: 0, stderr: '', stdout: args[0] === 'show' ? JSON.stringify({ world, scenarios: [{ id: scene }] }) : head }));
  const build = spyOn(builds, 'installedBuildSha').mockReturnValue(head);
  const runs = spyOn(receipts, 'simEvidenceRunRoot').mockReturnValue(runRoot);
  const remoteRun = spyOn(remote, 'runOnRemote').mockReturnValue({ kind: 'infra', reason: 'ssh closed' });
  try {
    store.write({ ...job, status: 'running', attempt: 2, judgeBody: true, infraAttempts: 1, host: bodies[1], params: { ...job.params, avoid_hosts: bodies[0]! } });
    expect(runJobOnce(root, job.key)?.result?.why).toBe('infra ssh closed');
    const desk: DeskPort = { sceneBodies: () => bodies, collect: () => collect(store, by), transportScenes: () => store.list().filter(j => sceneTransportPending(j, kinds)),
      submit: (kind, params) => { const r = submit(store, kinds, { kind, params, by }, now); return { ...r, ...r.job }; } };
    const ports = { desk, memory: fileMemory(join(root, 'mem')), merged: new Set([1]), expireHolds: () => [],
      post: (key: string, to: string) => key.startsWith('sim-infra-card:') ? cards.push(to) : null } as unknown as ButlerPorts;
    const tick = () => runTick({ now: new Date(now), version: 'test', cells: [{ id: cell, status: 'yellow', title: cell, evidence: '#1 merged', owner: 'TC' }],
      prFacts: new Map([[1, { pr: 1, landedHead: head, merged: true, files: [], securityFindings: [] }]]), holds: [], blocks: [], hands: [] } as unknown as ButlerView, ports);
    expect((await tick()).signRefused).toEqual([]);
    expect(cards).toEqual(['GUARDIAN']);
    await tick();
    expect(store.read(job.key)?.status).toBe('failed');
    bodies.push('fresh');
    await tick();
    expect(cards).toHaveLength(1);
    expect(store.read(job.key)).toMatchObject({ status: 'queued', attempt: 3 });
    expect((await tick()).notSigned.some(row => row.why.includes('retry pending'))).toBe(true);
    store.write({ ...store.read(job.key)!, status: 'running', host: 'fresh' });
    remoteRun.mockImplementation(({ host }) => {
      if (host === 'fresh') store.write({ ...job, status: 'running', attempt: 4, host: 'replacement' });
      return { kind: 'ran', host, commit: head, rc: 1, ms: 1, stderr: Buffer.alloc(0), stdout: Buffer.from('__GATE_DESK_SUMMARY_BEGIN__\n{}\n__GATE_DESK_SUMMARY_END__') };
    });
    expect(runJobOnce(root, job.key)?.attempt).toBe(4);
    expect(existsSync(join(runRoot, 'sim-world'))).toBe(false);
    expect(runJobOnce(root, job.key)?.status).toBe('done');
    expect(existsSync(join(runRoot, 'sim-world', `1-${head.slice(0, 12)}-s1-${scene}`, 'summary.json'))).toBe(true);
  } finally {
    for (const spy of [read, build, runs, remoteRun]) spy.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
