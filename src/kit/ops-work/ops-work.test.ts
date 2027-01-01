import { healthyRailHandlers } from './rail-fixture.js';
// OPS-SCRIPTS-TO-GRAPHS — 시뮬 우주(가짜 셸 포트 · 임시 상태 뿌리)에서 ops 그래프 E4(정상 · 실패 · 재개) ⊕ 원장 머리 lint ⊕ ARG 상한 ⊕
// 미등록 스크립트 탐지. 기대값은 제품 상수·렌더 함수가 아니라 리터럴이다(규칙 11). 실제 설치·merge·ssh 는 한 번도 돌지 않는다:
// 그래프의 cmd 노드는 러너의 runBash 포트에서 범용 노드(runOpsStep)를 프로세스 안에서 부르고, 그 노드의 셸 포트가 가짜 세계다.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { restartHQAfterInstall } from '../../cli/rail-ledger-cli.js';
import { runGraph } from '../../graph-runner/runner.js';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { readTriggerDecl, triggerDeclSha } from '../../loops/trigger-registry.js';
import { evaluatePredicate, type ConditionProbes } from '../../loops/trigger-conditions.js';
import { opsWorkListing } from '../../loops/trigger-cli.js';
import { lintOpsHeader, liaisonActorKinds, listOpsWork, loadOpsWorkPolicy, opsArgDecision, opsWorkLine, readOpsHeader } from './index.js';
import { liveShell, readStepContext, runOpsStep, type ShellPort, type ShellResult } from './step.js';
import { readArgLedger, superviseOpsRun } from './supervise.js';
import { censusTick, collectSightings, proposedOwner, registeredPaths } from './census.js';
import { rankHostsByCapacity } from '../../land-graph/land-check-hosts.js';
import { runRemoteCheck, type RemoteIo } from '../../land-graph/land-checks-remote.js';

const REPO = resolve(import.meta.dir, '../../..');
const graph = (id: string) => join(REPO, 'graphs', 'ops', `${id}.yaml`);
const docOf = (id: string) => readGraphFile(graph(id)) as Record<string, unknown>;
const policy = loadOpsWorkPolicy();
const PAST_DAY = '2026-11-30';
const TODAY = '2026-12-01';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** The fake world: per node a queue of shell results (default rc 0) · every call recorded. */
function world(script: Record<string, Array<Partial<ShellResult>>> = {}) {
  const calls: Array<{ node: string; body: string; env: NodeJS.ProcessEnv }> = [];
  const shell: ShellPort = async (body, o) => {
    const node = String(o.env.OPS_NODE);
    calls.push({ node, body, env: o.env });
    const next = script[node]?.shift() ?? {};
    return { rc: 0, stdout: `${node} done\n`, stderr: '', timedOut: false, ...next };
  };
  return { shell, calls };
}

function universe(actor = 'OP') {
  const root = mkdtempSync(join(tmpdir(), 'ops-work-e4-'));
  dirs.push(root);
  const incidents: Array<{ key: string; owner: string }> = [];
  return { root, incidents, actor };
}

/** Run deps whose runBash executes the ONE generic node in-process against the fake shell. */
function runDeps(u: ReturnType<typeof universe>, w: ReturnType<typeof world>) {
  return { root: u.root, inProcessHandlers: healthyRailHandlers, runBash: async (_body: string, opts: { env?: NodeJS.ProcessEnv }) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env, ELANOUS_ACTOR: u.actor };
    const { ctx, doc } = readStepContext(env);
    const r = await runOpsStep(ctx, doc, { shell: w.shell, policy, header: readOpsHeader(doc).header, env, now: () => new Date('2026-12-01T05:00:00Z'),
      vars: { stateRoot: u.root, seatState: join(u.root, 'seat-state'), runtime: REPO },
      raise: (i) => { u.incidents.push({ key: i.key, owner: i.owner }); return 'opened'; }, pidAlive: (pid) => pid === process.pid });
    return { stdout: `${JSON.stringify(r)}\n`, stderr: '', exitCode: 0 };
  } } as never;
}
test.each(['none', 'tsc', 'isolation'] as const)('direct land graph: capacity-selected checks, failure=%s', async (failure) => {
  const u = universe(); const w = world({ 'batch-receipt': [{ rc: 3 }] });
  const now = Date.parse('2026-12-04T00:30:00Z'); const at = '2026-12-04T00:26:00Z';
  const hosts = rankHostsByCapacity([
    { host: 'mbp', ncpu: 12, load1: 5, loadAt: at, health: 'healthy' },
    { host: 'gcp4', ncpu: 32, load1: 2, loadAt: at, health: 'healthy' },
    { host: 'hq', ncpu: 64, load1: 1, loadAt: at, health: 'healthy', hq: true },
  ], { minFreeCores: 4, maxLoadPerCpu: 0.85, maxFactAgeMin: 15 }, now).ordered;
  expect(hosts).toEqual(['gcp4', 'mbp']);
  const events: string[] = []; const head = 'a'.repeat(40); const main = 'b'.repeat(40);
  const io: RemoteIo = {
    createBundle: () => '/tmp/sim/check.bundle', copy: () => true, removeLocal: () => {}, now: () => now,
    probe: host => { events.push(`probe@${host}`); return { status: 0, stdout: host === 'gcp4' ? '131072000\n104857600\n0\n0' : '33554432\n26214400\n0\n0' }; },
    ssh: (host, _args, script) => { const kind = script.endsWith('isolation-remote.sh') ? 'isolation' : 'tsc'; events.push(`${kind}@${host}`); const failed = failure === kind; return { status: failed ? 1 : 0, stdout: `${kind.toUpperCase()}_PREFLIGHT result=${failed ? 'failed' : 'passed'} main=${main} head=${head}\n`, stderr: '' }; },
  };
  const base = w.shell;
  w.shell = async (body, opts) => {
    const node = String(opts.env.OPS_NODE);
    if (node === 'tsc-preflight' || node === 'isolation') {
      expect(body).toContain('land-checks-remote.ts');
      const kind = node === 'tsc-preflight' ? 'tsc' : 'isolation';
      const result = runRemoteCheck(kind, { pr: '42400', head, main, tree: '/repo', hosts }, io, {
        sshConnectTimeoutSec: 10, copyTimeoutSec: 60, timeoutSec: { tsc: 900, isolation: 900 },
        slots: { memReserveGb: 16, memGb: { tsc: 9, isolation: 3 } },
      });
      return { rc: result.rc, stdout: result.line, stderr: '', timedOut: false };
    }
    if (node === 'merge') { expect(body).toContain('src/land-guard/direct-land-git.ts merge'); events.push('merge@hq'); }
    return base(body, opts);
  };
  const r = await runGraph(graph('direct-land'), { quiet: true, input: { pr: '42400', title: 'sim', head }, deps: runDeps(u, w) });
  if (failure === 'none') {
    expect(r.status).toBe('done');
    expect(r.path).toEqual(['name-diff-base', 'fetch-main', 'base-main', 'stale-base-revert', 'shared-guard-reach', 'name-diff-main', 'batch-receipt', 'ratchet-preflight', 'tsc-preflight', 'isolation', 'waiver', 'hold-check', 'squash-message', 'go', 'merge', 'post-fetch', 'done']);
    expect(events).toEqual(['probe@gcp4', 'tsc@gcp4', 'probe@gcp4', 'isolation@gcp4', 'merge@hq']);
  } else {
    expect(r.path).not.toContain('merge');
    expect(events).toEqual(failure === 'tsc'
      ? ['probe@gcp4', 'tsc@gcp4']
      : ['probe@gcp4', 'tsc@gcp4', 'probe@gcp4', 'isolation@gcp4']);
  }
});

const ledgerRows = (u: ReturnType<typeof universe>, id: string) =>
  readFileSync(join(u.root, 'ops-graphs', `${id}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>);

describe('ops header ledger (owner · purpose · replaces · supervisor optional)', () => {
  test('the three ops graphs lint clean against the live liaison map and carry the agreed owners', () => {
    const actors = liaisonActorKinds()!;
    expect(actors).not.toBeNull();
    for (const id of ['rail', 'direct-land', 'codex-mirror-ops', 'ops-script-census', 'fed-observe'])
      expect(lintOpsHeader(id, docOf(id), actors, policy, '2026-12-01').filter(f => f.level === 'red')).toEqual([]);
    const h = (id: string) => readOpsHeader(docOf(id)).header!;
    expect([h('rail').owner, h('rail').supervisor]).toEqual(['RELEASE-ROCKET', 'RELEASE-ROCKET']);
    expect([h('direct-land').owner, h('direct-land').supervisor, h('direct-land').arg]).toEqual(['TRAIN-MANAGER', undefined, undefined]);
    expect(h('direct-land').rights!.nodes.merge).toEqual(['OP', 'DIRECTOR', 'CLAUDE-OP', 'CROWN', 'TRAIN-MANAGER']);
    expect([h('codex-mirror-ops').owner, h('codex-mirror-ops').supervisor]).toEqual(['GUARDIAN', 'GUARDIAN']);
    expect(h('rail').replaces).toContain('{seatState}/OP/tools/rail-now-1127.sh');
  });

  test('lint is red for an owner outside the map · arg without a supervisor · a supervisor the supervisors list does not name', () => {
    const actors = new Map([['OP', 'seat'], ['GUARDIAN', 'loop'], ['TC', 'seat']]);
    const base = { graph_id: 'x', nodes: [{ node_id: 'a' }], supervisors: [{ ref: 'loop:guardian@1', role: 'primary' }] };
    const msgs = (ops: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      lintOpsHeader('x', { ...base, ...extra, ops }, actors, policy, '2026-12-01').filter(f => f.level === 'red').map(f => f.message);
    expect(msgs({ owner: 'NOBODY', purpose: 'p' })).toEqual(['ops.owner NOBODY 는 연락 지도 actor 가 아니다']);
    expect(msgs({ owner: 'OP', purpose: 'p', arg: { cap: 'L2' } })).toEqual(['ops.arg 가 있는데 ops.supervisor 가 없다 — 감독 없는 그래프는 구조 변경 0(상한 선언도 두지 않는다)']);
    expect(msgs({ owner: 'OP', purpose: 'p', supervisor: 'TC' })).toEqual(['ops.supervisor TC 는 seat — 감독은 loop 만', 'ops.supervisor TC 와 supervisors primary(loop:guardian@1) 가 다르다']);
    expect(msgs({ owner: 'OP' })).toContain('ops.purpose 가 없다(«언제 쓰나» 한 줄)');
    expect(lintOpsHeader('x', { ...base, ops: { owner: 'OP', purpose: 'p', expires: PAST_DAY } }, actors, policy, TODAY))
      .toEqual([{ file: 'x', level: 'warn', message: `ops.expires ${PAST_DAY} 지남 — 정리 대상` }]);
  });

  test('trigger declaration carries the header; a graph without one keeps its old sha shape', () => {
    const rail = readTriggerDecl('graphs/ops/rail.yaml', REPO);
    expect(rail.ops).toEqual({ owner: 'RELEASE-ROCKET', purpose: expect.stringContaining('정규 2시간'), supervisor: 'RELEASE-ROCKET',
      replaces: ['{seatState}/OP/tools/rail-now.sh', '{seatState}/OP/tools/rail-now-1127.sh', '{seatState}/OP/tools/rail-regular-2h.sh', '{seatState}/OP/evidence/20261125/rail-next-template.sh'] });
    const plain = readTriggerDecl('graphs/triggers/rail-watch.yaml', REPO);
    expect('ops' in plain).toBe(false);
    expect(triggerDeclSha(plain)).toBe(triggerDeclSha({ ...plain }));
  });

  test('list --owner shows declared-but-unregistered ops graphs of that owner · the agent tail line names them', () => {
    const rows = opsWorkListing([], REPO, 'guardian');
    expect(rows.map(r => [r.graphId, r.stage])).toEqual([['codex-mirror-ops', 'declared'], ['fed-observe', 'declared'], ['ops-script-census', 'declared']]);
    expect(opsWorkListing([], REPO, 'TRAIN-MANAGER').map(r => r.graphId)).toEqual(['direct-land', 'land-graph']);
    const line = opsWorkLine('RELEASE-ROCKET', listOpsWork(REPO));
    expect(line).toBe('너(RELEASE-ROCKET)의 운영 작업 1: rail(감독) · 자세히 eln loop trigger list --owner RELEASE-ROCKET');
    expect(opsWorkLine('MK', listOpsWork(REPO))).toBe('');
  });
});

describe('ARG ceiling (effectiveCap = min(parent, graph, node) · frozen · fixed graphs)', () => {
  const rail = readOpsHeader(docOf('rail')).header;
  const land = readOpsHeader(docOf('direct-land')).header;
  test('the supervisor applies a retry edge · add-node is a proposal · a fixed graph and a frozen node refuse', () => {
    expect(opsArgDecision(rail, { kind: 'retry-edge', node: 'install', to: 'install', by: 'RELEASE-ROCKET', reason: 'host down' }, policy))
      .toEqual({ disposition: 'apply', effectiveCap: 2, required: 1 });
    // 대표 12-03 (ELAN-V5 S7.c): add-node inside the vocabulary = L2 · outside (a recipe the graph does not use) = a replan proposal
    expect(opsArgDecision(rail, { kind: 'add-node', node: 'install', by: 'RELEASE-ROCKET', reason: 'split hosts' }, policy))
      .toEqual({ disposition: 'apply', effectiveCap: 2, required: 2 });
    expect(opsArgDecision(rail, { kind: 'add-node', node: 'install', newNode: { id: 'install-2', kind: 'agent', recipe: 'cmd:install' }, by: 'RELEASE-ROCKET', reason: 'split hosts' }, policy, 3, ['cmd:install', 'cmd:fetch']))
      .toEqual({ disposition: 'apply', effectiveCap: 2, required: 2 });
    expect(opsArgDecision(rail, { kind: 'add-node', node: 'install', newNode: { id: 'wipe', kind: 'agent', recipe: 'cmd:wipe-host' }, by: 'RELEASE-ROCKET', reason: 'split hosts' }, policy, 3, ['cmd:install', 'cmd:fetch']))
      .toEqual({ disposition: 'refuse', why: 'cap L2 은 replan(L3) 를 허용하지 않는다' });
    expect(opsArgDecision(rail, { kind: 'retry-edge', node: 'done-mark', to: 'done-mark', by: 'RELEASE-ROCKET', reason: 'x' }, policy))
      .toEqual({ disposition: 'refuse', why: 'done-mark 는 비가역 노드 — 구조 변경 금지' });
    expect(opsArgDecision(rail, { kind: 'retry-edge', node: 'lock', to: 'lock', by: 'RELEASE-ROCKET', reason: 'x' }, policy))
      .toEqual({ disposition: 'refuse', why: 'cap L0 은 retry-edge(L1) 를 허용하지 않는다' });
    expect(opsArgDecision(rail, { kind: 'retry-edge', node: 'install', to: 'install', by: 'GUARDIAN', reason: 'x' }, policy))
      .toEqual({ disposition: 'refuse', why: 'GUARDIAN 는 이 그래프의 감독자(RELEASE-ROCKET)가 아니다' });
    expect(opsArgDecision(rail, { kind: 'bypass-edge', node: 'install', to: 'update-all', by: 'RELEASE-ROCKET', reason: 'x' }, policy, 1))
      .toEqual({ disposition: 'refuse', why: 'cap L1 은 bypass-edge(L2) 를 허용하지 않는다' });
    expect(opsArgDecision(land, { kind: 'retry-edge', node: 'merge', to: 'merge', by: 'TRAIN-MANAGER', reason: 'x' }, policy))
      .toEqual({ disposition: 'refuse', why: '감독자 선언이 없는 고정 그래프 — 구조 변경 0(실행만)' });
    const l3 = { ...rail!, arg: { ...rail!.arg!, cap: 3, nodes: {} } };
    expect(opsArgDecision(l3, { kind: 'remove-node', node: 'install', by: 'RELEASE-ROCKET', reason: 'split hosts' }, policy))
      .toEqual({ disposition: 'propose', effectiveCap: 3, required: 3, why: 'remove-node 는 제안 후 주인(RELEASE-ROCKET) 승인' });
    expect(opsArgDecision(l3, { kind: 'add-node', node: 'install', newNode: { id: 'wipe', kind: 'agent', recipe: 'cmd:wipe-host' }, by: 'RELEASE-ROCKET', reason: 'split hosts' }, policy, 3, ['cmd:install']))
      .toEqual({ disposition: 'propose', effectiveCap: 3, required: 3, why: 'replan 는 제안 후 주인(RELEASE-ROCKET) 승인' });
  });
});

describe('E4 rail graph (fake ports — install never runs for real)', () => {
  test('normal: lock → fetch → install → register → ledger rc → update-all → els → done mark → unlock', async () => {
    const u = universe(); const w = world();
    const run = await runGraph(graph('rail'), { quiet: true, deps: runDeps(u, w) });
    expect(run.status).toBe('done');
    expect(w.calls.map(c => c.node)).toEqual(['fetch', 'install', 'trigger-register', 'ledger-rc', 'update-all', 'els-restart', 'all-hosts']);
    expect(existsSync(join(u.root, 'ops-graphs', 'rail.done'))).toBe(true);
    expect(existsSync(join(u.root, 'ops-graphs', 'locks', 'rail'))).toBe(false);
    expect(u.incidents).toEqual([]);
    const install = ledgerRows(u, 'rail').find(r => r.nodeId === 'install')!;
    expect([install.outcome, install.rc, install.stdout]).toEqual(['ok', 0, 'install done\n']);
  });

  test('failure: install rc 1 → one incident to RELEASE-ROCKET naming the step · lock released · whole stderr tail in the ledger', async () => {
    const u = universe(); const w = world({ install: [{ rc: 1, stdout: 'hosta: remote-install-rc=255\n', stderr: 'ssh: connect timed out\n' }] });
    const run = await runGraph(graph('rail'), { quiet: true, deps: runDeps(u, w) });
    expect(run.status).toBe('failed');
    expect(w.calls.map(c => c.node)).toEqual(['fetch', 'install']);
    expect(u.incidents).toEqual([{ key: `rail-failed:${run.runId}`, owner: 'RELEASE-ROCKET' }]);
    expect(existsSync(join(u.root, 'ops-graphs', 'locks', 'rail'))).toBe(false);
    const install = ledgerRows(u, 'rail').find(r => r.nodeId === 'install')!;
    expect([install.outcome, install.rc, install.stdout, install.stderr]).toEqual(['fail', 1, 'hosta: remote-install-rc=255\n', 'ssh: connect timed out\n']);
  });

  test('busy lock: another rail holds it → this run stops without an incident and leaves the holder\'s lock alone', async () => {
    const u = universe(); const w = world();
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(u.root, 'ops-graphs', 'locks'), { recursive: true });
    writeFileSync(join(u.root, 'ops-graphs', 'locks', 'rail'), JSON.stringify({ runId: 'other-run', pid: process.pid, at: '2026-12-01T04:30:00Z' }));
    const deps = runDeps(u, w) as unknown as { runBash: (b: string, o: { env?: NodeJS.ProcessEnv }) => Promise<unknown> };
    // the holder is alive in this world
    const alive = { ...deps, runBash: async (b: string, o: { env?: NodeJS.ProcessEnv }) => {
      const env: NodeJS.ProcessEnv = { ...process.env, ...o.env, ELANOUS_ACTOR: 'OP' };
      const { ctx, doc } = readStepContext(env);
      const r = await runOpsStep(ctx, doc, { shell: w.shell, policy, header: readOpsHeader(doc).header, env, now: () => new Date('2026-12-01T05:00:00Z'),
        vars: { stateRoot: u.root, seatState: u.root, runtime: REPO }, pidAlive: () => true });
      void b; return { stdout: `${JSON.stringify(r)}\n`, stderr: '', exitCode: 0 };
    } };
    const run = await runGraph(graph('rail'), { quiet: true, deps: alive as never });
    expect(run.status).toBe('failed');
    expect(w.calls).toEqual([]);
    expect(JSON.parse(readFileSync(join(u.root, 'ops-graphs', 'locks', 'rail'), 'utf8')).runId).toBe('other-run');
  });

  test('resume (ARG): install fails once → RELEASE-ROCKET adds a retry edge (re-entry through the lock) → the same run ends done · effect helped', async () => {
    const u = universe(); const w = world({ install: [{ rc: 1, stderr: 'hostb: disk full\n' }] });
    const first = await runGraph(graph('rail'), { quiet: true, deps: runDeps(u, w) });
    expect(first.status).toBe('failed');
    const ledger = join(u.root, 'ops-graphs', 'arg-changes.jsonl');
    const r = await superviseOpsRun({ graphPath: graph('rail'), runId: first.runId, root: u.root, policy, argLedgerPath: ledger, runOptions: { quiet: true, deps: runDeps(u, w) } });
    expect(r.failure?.node).toBe('install');
    expect(r.change).toMatchObject({ kind: 'retry-edge', node: 'install', to: 'install', by: 'RELEASE-ROCKET' });
    expect(r.verdict).toEqual({ disposition: 'apply', effectiveCap: 2, required: 1 });
    expect(r.resumed?.status).toBe('done');
    expect(r.resumed?.runId).toBe(first.runId);
    expect(w.calls.map(c => c.node)).toEqual(['fetch', 'install', 'fetch', 'install', 'trigger-register', 'ledger-rc', 'update-all', 'els-restart', 'all-hosts']);
    expect(readArgLedger(ledger).map(x => [x.phase, x.effect ?? null])).toEqual([['decided', null], ['applied', null], ['effect', 'helped']]);
  });

  test('resume that does not help: the second install fails too → effect no-effect · rolled-back row', async () => {
    const u = universe(); const w = world({ install: [{ rc: 1 }, { rc: 1 }] });
    const first = await runGraph(graph('rail'), { quiet: true, deps: runDeps(u, w) });
    const ledger = join(u.root, 'ops-graphs', 'arg-changes.jsonl');
    const r = await superviseOpsRun({ graphPath: graph('rail'), runId: first.runId, root: u.root, policy, argLedgerPath: ledger, runOptions: { quiet: true, deps: runDeps(u, w) } });
    expect(r.resumed?.status).toBe('failed');
    expect(readArgLedger(ledger).map(x => x.phase)).toEqual(['decided', 'applied', 'effect', 'rolled-back']);
    expect(u.incidents.length).toBe(2);
  });
});

describe('E4 direct-land graph (merge = OP · CLAUDE-OP · CROWN · TRAIN-MANAGER (land-train · op-land-chain lanes) · fixed graph)', () => {
  const input = { pr: '41300', head: 'a'.repeat(40), reason: 'receipt 41300 green', extra: '/tmp/x.json' };
  test('normal (actor OP): every guard → merge runs once with the pinned head as env, never interpolated', async () => {
    const u = universe('OP'); const w = world({ 'batch-receipt': [{ rc: 3 }] });
    const run = await runGraph(graph('direct-land'), { quiet: true, input, deps: runDeps(u, w) });
    expect(run.status).toBe('done');
    expect(w.calls.map(c => c.node)).toEqual(['name-diff-base', 'fetch-main', 'base-main', 'stale-base-revert', 'shared-guard-reach', 'name-diff-main', 'batch-receipt', 'ratchet-preflight', 'tsc-preflight', 'isolation', 'waiver', 'hold-check', 'squash-message', 'go', 'merge', 'post-fetch']);
    const merge = w.calls.find(c => c.node === 'merge')!;
    expect([merge.env.OPS_IN_PR, merge.env.OPS_IN_HEAD]).toEqual(['41300', 'a'.repeat(40)]);
    expect(merge.body).not.toContain('41300');
  });

  test('a valid batch receipt skips the three preflights', async () => {
    const u = universe('OP'); const w = world();
    const run = await runGraph(graph('direct-land'), { quiet: true, input, deps: runDeps(u, w) });
    expect(run.status).toBe('done');
    expect(w.calls.map(c => c.node)).toEqual(['name-diff-base', 'fetch-main', 'base-main', 'stale-base-revert', 'shared-guard-reach', 'name-diff-main', 'batch-receipt', 'waiver', 'hold-check', 'squash-message', 'go', 'merge', 'post-fetch']);
  });

  test('the train lane (ELANOUS_ACTOR land-train → TRAIN-MANAGER by step.actor_aliases) merges once', async () => {
    const u = universe('land-train'); const w = world();
    const run = await runGraph(graph('direct-land'), { quiet: true, input, deps: runDeps(u, w) });
    expect(run.status).toBe('done');
    expect(w.calls.filter(c => c.node === 'merge').length).toBe(1);
    expect(u.incidents).toEqual([]);
  });

  test('GRAPH-LAUNCHER-ACTOR: the runner stamps graph:<id>/<run> on ELANOUS_ACTOR · rights follow the launcher (land-train) → merges', async () => {
    const u = universe('land-train'); const w = world();
    const seen: string[] = [];
    const deps = { root: u.root, inProcessHandlers: healthyRailHandlers, runBash: async (_body: string, opts: { env?: NodeJS.ProcessEnv }) => {
      const env: NodeJS.ProcessEnv = { ...opts.env };
      seen.push(String(env.ELANOUS_ACTOR));
      const { ctx, doc } = readStepContext(env);
      const r = await runOpsStep(ctx, doc, { shell: w.shell, policy, header: readOpsHeader(doc).header, env, now: () => new Date('2026-12-01T05:00:00Z'),
        vars: { stateRoot: u.root, seatState: join(u.root, 'seat-state'), runtime: REPO },
        raise: (i) => { u.incidents.push({ key: i.key, owner: i.owner }); return 'opened'; }, pidAlive: (pid) => pid === process.pid });
      return { stdout: `${JSON.stringify(r)}\n`, stderr: '', exitCode: 0 };
    } } as never;
    const prev = { actor: process.env.ELANOUS_ACTOR, launcher: process.env.ELANOUS_GRAPH_LAUNCHER, track: process.env.ELANOUS_TRACK };
    process.env.ELANOUS_ACTOR = 'land-train'; delete process.env.ELANOUS_GRAPH_LAUNCHER; delete process.env.ELANOUS_TRACK;
    try {
      const run = await runGraph(graph('direct-land'), { quiet: true, input, deps });
      expect(seen[0]).toStartWith('graph:direct-land/');
      expect(run.status).toBe('done');
      expect(w.calls.filter(c => c.node === 'merge').length).toBe(1);
      expect(u.incidents).toEqual([]);
    } finally {
      for (const [k, v] of [['ELANOUS_ACTOR', prev.actor], ['ELANOUS_GRAPH_LAUNCHER', prev.launcher], ['ELANOUS_TRACK', prev.track]] as const) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });

  test('failure: actor TC (not on the run list) → nothing runs · incident → stopped · merge never executed', async () => {
    const u = universe('TC'); const w = world();
    const run = await runGraph(graph('direct-land'), { quiet: true, input, deps: runDeps(u, w) });
    expect(run.status).toBe('failed');
    expect(w.calls).toEqual([]);
    expect(u.incidents).toEqual([{ key: `direct-land-stop:${run.runId}`, owner: 'TRAIN-MANAGER' }]);
    expect(ledgerRows(u, 'direct-land')[0]).toMatchObject({ nodeId: 'name-diff-base', outcome: 'denied', actor: 'TC' });
  });

  test('an injected value is refused before any shell runs', async () => {
    const u = universe('OP'); const w = world();
    const run = await runGraph(graph('direct-land'), { quiet: true, input: { ...input, pr: '41300; rm -rf /' }, deps: runDeps(u, w) });
    expect(run.status).toBe('failed');
    expect(w.calls).toEqual([]);
    expect(ledgerRows(u, 'direct-land')[0]).toMatchObject({ nodeId: 'name-diff-base', outcome: 'fail', why: 'input pr does not match pr' });
  });

  test('resume: a HOLD stops it · the supervisor turn refuses (fixed graph) · OP resumes from hold-check after the HOLD clears → done', async () => {
    const u = universe('OP'); const w = world({ 'batch-receipt': [{ rc: 0 }], 'hold-check': [{ rc: 10, stdout: 'HOLD hold-41300-aaaaaaaaaaaa.json\n' }] });
    const first = await runGraph(graph('direct-land'), { quiet: true, input, deps: runDeps(u, w) });
    expect(first.status).toBe('failed');
    const ledger = join(u.root, 'ops-graphs', 'arg-changes.jsonl');
    const sup = await superviseOpsRun({ graphPath: graph('direct-land'), runId: first.runId, root: u.root, policy, argLedgerPath: ledger,
      decide: () => ({ kind: 'retry-edge', node: 'hold-check', to: 'hold-check', by: 'TRAIN-MANAGER', reason: 'try again' }), runOptions: { quiet: true, deps: runDeps(u, w) } });
    expect(sup.verdict).toEqual({ disposition: 'refuse', why: '감독자 선언이 없는 고정 그래프 — 구조 변경 0(실행만)' });
    expect(sup.resumed).toBeUndefined();
    const resumed = await runGraph(graph('direct-land'), { quiet: true, resumeRunId: first.runId, fromNodeId: 'hold-check', useCurrentGraph: true, deps: runDeps(u, w) });
    expect(resumed.status).toBe('done');
    expect(w.calls.filter(c => c.node === 'merge').length).toBe(1);
  });
});

describe('E4 codex-mirror graph (whole output kept · partial = one incident · supervisor retry)', () => {
  test('normal: hosts → push → profile → grok → done · each step output in the ledger (no 1-byte log)', async () => {
    const u = universe(); const w = world({ push: [{ stdout: '== hosta\npushed 3 accounts\n== hostb\npushed 3 accounts\n' }] });
    const run = await runGraph(graph('codex-mirror-ops'), { quiet: true, deps: runDeps(u, w) });
    expect(run.status).toBe('done');
    expect(w.calls.map(c => c.node)).toEqual(['hosts', 'push', 'profile', 'grok']);
    expect(ledgerRows(u, 'codex-mirror-ops').find(r => r.nodeId === 'push')!.stdout).toBe('== hosta\npushed 3 accounts\n== hostb\npushed 3 accounts\n');
    expect(u.incidents).toEqual([]);
  });

  test('partial: one host fails push (rc 2) → one incident to GUARDIAN · the run still converges profiles and grok · done', async () => {
    const u = universe(); const w = world({ push: [{ rc: 2, stdout: '== hosta\nPUSH-FAIL hosta rc=1\n' }] });
    const run = await runGraph(graph('codex-mirror-ops'), { quiet: true, deps: runDeps(u, w) });
    expect(run.status).toBe('done');
    expect(w.calls.map(c => c.node)).toEqual(['hosts', 'push', 'profile', 'grok']);
    expect(u.incidents).toEqual([{ key: `codex-mirror-push:${run.runId}`, owner: 'GUARDIAN' }]);
  });

  test('resume (ARG): the host probe fails → GUARDIAN retries hosts → done', async () => {
    const u = universe(); const w = world({ hosts: [{ rc: 1, stderr: 'world facts unreadable\n' }] });
    const first = await runGraph(graph('codex-mirror-ops'), { quiet: true, deps: runDeps(u, w) });
    expect(first.status).toBe('failed');
    const r = await superviseOpsRun({ graphPath: graph('codex-mirror-ops'), runId: first.runId, root: u.root, policy,
      argLedgerPath: join(u.root, 'arg.jsonl'), runOptions: { quiet: true, deps: runDeps(u, w) } });
    expect([r.change?.by, r.change?.kind, r.effect, r.resumed?.status]).toEqual(['GUARDIAN', 'retry-edge', 'helped', 'done']);
  });
});

describe('E4 fed-observe graph (OPS-SCRIPTS-TO-GRAPH 1st exemplar · product command only · quiet while the pulse keeps it fresh)', () => {
  test('declaration: absent floor on latest.json (30 min) · goal = latest.json · absorbs the moved crontab trigger · replaces the three scripts', () => {
    const d = readTriggerDecl('graphs/ops/fed-observe.yaml', REPO);
    expect(d.condition!.predicate).toEqual({ kind: 'absent', name: 'fed-snapshot-floor', source: { file: '{stateRoot}/fed-state/snapshots/latest.json' }, withinMin: 30, graceMin: 30, unknownAlarmAfter: 3 });
    expect(d.goal).toEqual({ kind: 'file-mtime', path: '{stateRoot}/fed-state/snapshots/latest.json' });
    expect(d.absorbs).toEqual(['cron-fed-chatlog-collect-1126-25b8']);
    expect(d.ops).toEqual({ owner: 'GUARDIAN', purpose: expect.stringContaining('30분'),
      replaces: ['{seatState}/OP/tools/fed-chatlog-collect-1126.sh', '{seatState}/OP/tools/fed-observe-1126.sh', '{seatState}/OP/tools/fed-observe-1126.legacy.sh'] });
    expect(d.supervisor).toBe('guardian');
  });

  test('no fixed values: no home path · no host · no account home · no model name · no expiry date — only {stateRoot} and the graph runtime', () => {
    const text = readFileSync(graph('fed-observe'), 'utf8');
    for (const fixed of ['/Users/', '/home/', '~/', '.codex', 'mshq', 'msb1', 'minim5', 'gcp1', 'gpt-', 'claude-', 'seat-state/OP/evidence', 'expires:'])
      expect(text.includes(fixed)).toBe(false);
  });

  test('normal: one product call in the graph universe → done mark · no incident · the call is in the ledger', async () => {
    const u = universe(); const w = world({ snapshot: [{ stdout: '' }] });
    const run = await runGraph(graph('fed-observe'), { quiet: true, deps: runDeps(u, w) });
    expect(run.status).toBe('done');
    expect(w.calls.map(c => c.node)).toEqual(['snapshot']);
    expect(w.calls[0]!.body).toBe('bun "$OPS_RUNTIME/bin/elanous.mjs" --config-dir "$OPS_STATE_ROOT" fed snapshot --quiet');
    expect([w.calls[0]!.env.OPS_STATE_ROOT, w.calls[0]!.env.OPS_RUNTIME]).toEqual([u.root, REPO]);
    expect(existsSync(join(u.root, 'ops-graphs', 'fed-observe.done'))).toBe(true);
    expect(u.incidents).toEqual([]);
    expect(ledgerRows(u, 'fed-observe').map(r => [r.nodeId, r.outcome])).toEqual([['snapshot', 'ok'], ['done-mark', 'ok']]);
  });

  test('failure: the snapshot step fails (rc 1 · the command\'s own hard deadline) → one incident to GUARDIAN · no done mark', async () => {
    const u = universe(); const w = world({ snapshot: [{ rc: 1, stderr: 'fed snapshot: hard deadline 120s\n' }] });
    const run = await runGraph(graph('fed-observe'), { quiet: true, deps: runDeps(u, w) });
    expect(run.status).toBe('failed');
    expect(u.incidents).toEqual([{ key: `fed-observe-failed:${run.runId}`, owner: 'GUARDIAN' }]);
    expect(existsSync(join(u.root, 'ops-graphs', 'fed-observe.done'))).toBe(false);
    expect(ledgerRows(u, 'fed-observe').find(r => r.nodeId === 'snapshot')).toMatchObject({ outcome: 'fail', rc: 1, stderr: 'fed snapshot: hard deadline 120s\n' });
    // WORLD-PHASE-PRODUCER-MISSING: the failing step's stderr is its run-level why (not «no reason given»)
    expect(run.reason).toContain('fed snapshot: hard deadline 120s');
  });

  test('FED-OBSERVE-TRIGGER-FAIL: a silent signal death (rc null · SIGTERM · no output) still names its why — never «no reason given»', async () => {
    const u = universe(); const w = world({ snapshot: [{ rc: null, signal: 'SIGTERM', stdout: '', stderr: '' }] });
    const run = await runGraph(graph('fed-observe'), { quiet: true, deps: runDeps(u, w) });
    expect(run.status).toBe('failed');
    expect(u.incidents).toEqual([{ key: `fed-observe-failed:${run.runId}`, owner: 'GUARDIAN' }]);
    expect(run.reason).toBe('snapshot: killed by SIGTERM');
    expect(run.reason).not.toContain('no reason given');
  });

  test('FED-OBSERVE-TRIGGER-FAIL: the runner deadline (timedOut · no output) reads «timed out»', async () => {
    const u = universe(); const w = world({ snapshot: [{ rc: null, signal: 'SIGTERM', timedOut: true, stdout: '', stderr: '' }] });
    const run = await runGraph(graph('fed-observe'), { quiet: true, deps: runDeps(u, w) });
    expect(run.reason).toBe('snapshot: timed out · killed by SIGTERM');
  });

  test('FED-OBSERVE-TRIGGER-FAIL live shell: a TERMed child reports its signal', async () => {
    const r = await liveShell('kill -TERM $$', { env: process.env, timeoutMs: 10_000 });
    expect([r.rc, r.signal, r.timedOut]).toEqual([null, 'SIGTERM', false]);
  });

  test('condition: quiet while the pulse refreshed latest.json 10 min ago · fires once it is 31 min old', async () => {
    const pred = readTriggerDecl('graphs/ops/fed-observe.yaml', REPO).condition!.predicate;
    const now = new Date('2026-12-02T08:00:00Z');
    const at = (mtimeMs: number) => evaluatePredicate(pred, { now: () => now, mtimeMs: () => mtimeMs } as unknown as ConditionProbes,
      { expand: s => s.replace('{stateRoot}', '/state'), sinceIso: now.toISOString(), memo: { 'absent:fed-snapshot-floor': { watchingSince: now.getTime() - 3_600_000, lastEvalAt: now.getTime() - 60_000 } } });
    expect((await at(now.getTime() - 10 * 60_000)).met).toBe(false);
    expect((await at(now.getTime() - 31 * 60_000)).met).toBe(true);
  });
});

describe('census — unregistered ops script → incident (owner GUARDIAN) with the proposed owner', () => {
  const home = '/home/op';
  const crontab = [
    '# comment /home/op/hq/seat-state/OP/tools/ignored.sh',
    "30 7-23/2 * * * hq-fence release-run 'zsh /home/op/hq/seat-state/OP/tools/rail-regular-2h.sh'",
    '*/5 * * * * zsh ~/hq/seat-state/OP/tools/idle-nudge.sh',
    '*/10 * * * * python3 $HOME/hq/seat-state/RES/tools/tmp-gc.sh hostb',
  ].join('\n');
  const readers = { crontab: () => crontab, launchd: () => ['{"ProgramArguments":["/bin/zsh","/home/op/hq/seat-state/OP/tools/codex-mirror-loop.sh"]}'], processes: () => 'zsh /home/op/hq/seat-state/OP/tools/idle-nudge.sh\n' };
  const registered = new Set(['/home/op/hq/seat-state/OP/tools/rail-regular-2h.sh']);

  test('registered paths drop out · one finding per path · proposed owners from the policy table', () => {
    const { sightings, unread } = collectSightings(readers, policy, home);
    expect(unread).toEqual([]);
    const raised: string[] = [];
    const tick = censusTick({ sightings, unread, registered, policy, openKeys: () => [], raise: (f) => { raised.push(`${f.path}→${f.proposedOwner}`); return 'opened'; }, resolve: () => {} });
    expect(raised).toEqual([
      '/home/op/hq/seat-state/OP/tools/codex-mirror-loop.sh→GUARDIAN',
      '/home/op/hq/seat-state/OP/tools/idle-nudge.sh→COS',
      '/home/op/hq/seat-state/RES/tools/tmp-gc.sh→GUARDIAN',
    ]);
    expect(tick.findings.map(f => f.source)).toEqual(['launchd', 'crontab', 'crontab']);
    expect(proposedOwner('/x/op-direct-land-v2.sh', policy)).toBe('TRAIN-MANAGER');
    expect(proposedOwner('/x/something-else.sh', policy)).toBe('OP');
  });

  test('per-tick cap defers the rest · a path no longer seen resolves · an unread source never resolves', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ path: `/home/op/hq/seat-state/OP/tools/s${i}.sh`, source: 'crontab' as const, line: 'x' }));
    const t1 = censusTick({ sightings: many, unread: [], registered: new Set(), policy, openKeys: () => ['unregistered-ops-script:/gone.sh', 'other:key'], raise: () => 'opened', resolve: () => {} });
    expect([t1.raised.length, t1.deferred, t1.resolved]).toEqual([5, 3, ['unregistered-ops-script:/gone.sh']]);
    const t2 = censusTick({ sightings: [], unread: ['crontab'], registered: new Set(), policy, openKeys: () => ['unregistered-ops-script:/gone.sh'], raise: () => 'opened', resolve: () => {} });
    expect(t2.resolved).toEqual([]);
  });

  test('replaces alone neither registers a script nor seeds its helper closure', () => {
    const entry = { graphId: 'cutover', file: 'cutover.yaml', uses: [],
      header: { owner: 'OP', purpose: 'Cutover', replaces: ['{seatState}/OP/tools/old.sh'] } };
    const known = registeredPaths([entry], { ...policy, census: { ...policy.census, allow: ['{seatState}/OP/tools/allowed.sh'] } },
      { seatState: '/home/op/hq/seat-state', home }, path => path.endsWith('/old.sh') ? 'sh helper.sh' : '');
    expect([...known]).toEqual(['/home/op/hq/seat-state/OP/tools/allowed.sh']);
  });
});

describe('review #41316 must-fix regressions', () => {
  /** A fake tool on PATH that READS STDIN (like ssh without -n / eln) and records which host it was called for. */
  function stdinEater(dir: string, name: string, log: string): void {
    const path = join(dir, name);
    // like real ssh: `-n` = stdin from /dev/null; without it the tool drains its stdin
    writeFileSync(path, `#!/bin/bash\ncase " $* " in *" -n "*) ;; *) cat > /dev/null;; esac\nfor a in "$@"; do case "$a" in host-*) echo "$a" >> "${log}";; esac; done\nexit 0\n`);
    chmodSync(path, 0o755);
  }
  const nodeInput = (id: string, node: string) => ((docOf(id).nodes as Array<Record<string, unknown>>).find(n => n.node_id === node)!.input) as Record<string, unknown>;

  test('MF1 codex-mirror: profile and push run for EVERY host in the list (a stdin-reading child does not eat the host list)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ops-mf1-')); dirs.push(root);
    const bin = join(root, 'bin'); mkdirSync(bin); mkdirSync(join(root, 'ops-graphs'));
    const log = join(root, 'called.log');
    stdinEater(bin, 'ssh', log); stdinEater(bin, 'eln', log);
    writeFileSync(join(root, 'ops-graphs', 'codex-mirror.pushed'), 'host-a\nhost-b\nhost-c\n');
    writeFileSync(join(root, 'ops-graphs', 'codex-mirror.hosts'), 'host-a\nhost-b\nhost-c\n');
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root, ELANOUS_ACTOR: 'GUARDIAN' };
    const doc = docOf('codex-mirror-ops');
    for (const node of ['profile', 'push']) {
      writeFileSync(log, '');
      const r = await runOpsStep({ graphId: 'codex-mirror-ops', runId: `mf1-${node}`, nodeId: node, input: {}, nodeInput: { ...nodeInput('codex-mirror-ops', node), cwd: root } }, doc,
        { shell: liveShell, policy, header: readOpsHeader(doc).header, env, now: () => new Date(), vars: { stateRoot: root, seatState: join(root, 'ss'), runtime: REPO } });
      expect([node, r.outcome]).toEqual([node, 'ok']);
      expect(readFileSync(log, 'utf8').trim().split('\n')).toEqual(['host-a', 'host-b', 'host-c']);
    }
  });

  test('MF2 census: the seat-state tools a registered graph calls (and what they call) are registered — zero incidents for them', () => {
    const ss = '/home/op/hq/seat-state'; const t = `${ss}/OP/tools`;
    const files: Record<string, string> = {
      [`${t}/grok-mirror-once.sh`]: '#!/bin/zsh\n# calls nothing in a comment: ghost.sh\nzsh ~/hq/seat-state/OP/tools/els-refresh.sh local\n',
      [`${t}/els-refresh.sh`]: 'launchctl kickstart -k x\n',
      [`${t}/enqueue-ratchet-preflight.sh`]: 'zsh $T/enqueue-ratchet-remote.sh "$@"\n',
      [`${t}/enqueue-ratchet-remote.sh`]: 'ssh host true\n',
      // LAND-CHECKS-REMOTE-BY-CAPACITY: direct-land.yaml runs tsc/isolation through src/land-graph/land-checks-remote.ts; the
      // replaced legacy chain (op-direct-land-v2.sh) still names the old preflight scripts until its cutover.
      [`${t}/op-direct-land-v2.sh`]: 'zsh $T/enqueue-tsc-preflight.sh "$@"\nzsh $T/isolation-merge-check.sh "$@"\n',
      [`${t}/enqueue-tsc-preflight.sh`]: 'ssh host bash -s\n',
      [`${t}/isolation-merge-check.sh`]: 'bun run scripts/ci-isolation-hardcode-gate.ts\n',
      [`${t}/ghost.sh`]: 'echo never registered\n',
    };
    const known = registeredPaths(listOpsWork(REPO), policy, { seatState: ss, home: '/home/op' }, (p) => files[p] ?? null);
    for (const tool of ['grok-mirror-once.sh', 'els-refresh.sh', 'land-name-diff-check.py', 'enqueue-ratchet-remote.sh', 'op-waiver.sh'])
      expect([tool, known.has(`${t}/${tool}`)]).toEqual([tool, true]);
    for (const tool of ['ghost.sh', 'enqueue-ratchet-preflight.sh', 'op-direct-land-v2.sh', 'enqueue-tsc-preflight.sh', 'isolation-merge-check.sh'])
      expect([tool, known.has(`${t}/${tool}`)]).toEqual([tool, false]);
    const ps = ['grok-mirror-once.sh', 'els-refresh.sh', 'land-name-diff-check.py', 'enqueue-ratchet-remote.sh'].map(x => `zsh ${t}/${x}`).join('\n');
    const { sightings, unread } = collectSightings({ crontab: () => '', launchd: () => [], processes: () => ps }, policy, '/home/op');
    const tick = censusTick({ sightings, unread, registered: known, policy, openKeys: () => [], raise: () => 'opened', resolve: () => {} });
    expect(tick.findings).toEqual([]);
  });

  test('MF3 rail lock: the holder is the graph run — a second rail started during a long install is refused and runs nothing', async () => {
    const u = universe(); const w = world();
    let second: Awaited<ReturnType<typeof runGraph>> | undefined; const secondCalls: string[] = [];
    const inner = world();
    const longInstall: ShellPort = async (body, o) => {
      if (o.env.OPS_NODE === 'install' && !second) {
        // the first run is inside its 30-minute install: the lock node's own process ended long ago
        second = await runGraph(graph('rail'), { quiet: true, deps: runDeps(u, inner) });
        secondCalls.push(...inner.calls.map(c => c.node));
      }
      return w.shell(body, o);
    };
    const first = await runGraph(graph('rail'), { quiet: true, deps: runDeps(u, { ...w, shell: longInstall }) });
    expect(first.status).toBe('done');
    expect(second?.status).toBe('failed');
    expect(secondCalls).toEqual([]);
    expect(u.incidents).toEqual([]);
    const lockRow = ledgerRows(u, 'rail').find(r => r.runId === second!.runId && r.builtin === 'lock-acquire')!;
    expect([lockRow.outcome, lockRow.busy]).toEqual(['fail', first.runId]);
    expect(existsSync(join(u.root, 'ops-graphs', 'locks', 'rail'))).toBe(false);
    // after the first run released it, a third run takes the lock and finishes
    const third = await runGraph(graph('rail'), { quiet: true, deps: runDeps(u, world()) });
    expect(third.status).toBe('done');
  });
});

describe('ONE-ELS-RESTART-PER-INSTALL (HQ under its ledger name)', () => {
  test.each([[hostname(), 1], ['another-machine', 2]] as const)('install and graph together, server answers as %s → %i restart(s)', async (machine, restarts) => {
    const root = mkdtempSync(join(tmpdir(), 'one-els-restart-')); dirs.push(root);
    const bin = join(root, 'bin'), log = join(root, 'launchctl.log'), sha = 'd'.repeat(40);
    mkdirSync(bin);
    const stub = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
    stub('ssh', 'exec sh -s');
    stub('launchctl', `echo "$*" >> '${log}'`);
    stub('eln', `[ "$1" = --version ] && echo "0.4.27 261224_1600 ${sha}"; exit 0`);
    stub('hostname', `echo '${machine}'`);
    const before = process.env.PATH; process.env.PATH = `${bin}:${before}`;
    try {
      await restartHQAfterInstall(root, 'mshq', 'own-name-of-the-machine', sha);
      const node = (docOf('rail').nodes as { node_id: string }[]).find(n => n.node_id === 'els-restart')!;
      const run = JSON.stringify(node).match(/"run":("(?:[^"\\]|\\.)*")/)![1]!;
      const done = Bun.spawnSync(['bash', '-c', JSON.parse(run)], { env: { ...process.env, OPS_STATE_ROOT: root } });
      expect(done.exitCode).toBe(0);
    } finally { process.env.PATH = before; }
    expect(readFileSync(log, 'utf8').trim().split('\n').filter(l => l.includes('kickstart')).length).toBe(restarts);
  }, 30_000);
});

describe('ELS-REFRESH-ONLY-ON-CHANGE (rail els-restart only when installed SHA changed)', () => {
  const SHA_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const SHA_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const SHA_C = 'cccccccccccccccccccccccccccccccccccccccc';

  test('rail graph E4 (fake shell): same SHA N runs → restarted=0 · changed SHA 1 run → restarted=1 · failure never advances SHA', async () => {
    const u = universe();
    const runRail = async (sha: string, restartOverride: Partial<ShellResult>[] = [], extraEnv: NodeJS.ProcessEnv = {}) => {
      const w = world({
        fetch: [{ stdout: `${sha}\n` }],
        install: [{ stdout: `local: installed=0.4.3-dev.0 ${sha}\n` }],
        ...(restartOverride.length ? { 'els-restart': restartOverride } : {}),
      });
      const base = runDeps(u, w) as unknown as { root: string; runBash: (b: string, o: { env?: NodeJS.ProcessEnv }) => Promise<unknown> };
      const deps = Object.keys(extraEnv).length
        ? { ...base, runBash: (b: string, o: { env?: NodeJS.ProcessEnv }) => base.runBash(b, { ...o, env: { ...o.env, ...extraEnv } }) }
        : base;
      const run = await runGraph(graph('rail'), { quiet: true, deps: deps as never });
      return { run, w };
    };

    // 1st install (SHA_A): no prior SHA recorded → restarts once (restarted=1)
    const r1 = await runRail(SHA_A);
    expect(r1.run.status).toBe('done');
    expect(r1.w.calls.filter(c => c.node === 'els-restart').length).toBe(1);

    // Next N=4 rails with the exact same installed SHA_A → 0 restarts (skipped=true, restarted=0)
    for (let i = 0; i < 4; i += 1) {
      const sameRun = await runRail(SHA_A);
      expect(sameRun.run.status).toBe('done');
      expect(sameRun.w.calls.filter(c => c.node === 'els-restart').length).toBe(0);
    }

    // Install changes to SHA_B → restarts exactly once (restarted=1)
    const rChanged = await runRail(SHA_B);
    expect(rChanged.run.status).toBe('done');
    expect(rChanged.w.calls.filter(c => c.node === 'els-restart').length).toBe(1);

    // Another same-SHA_B run → 0 restarts
    const rSameB = await runRail(SHA_B);
    expect(rSameB.run.status).toBe('done');
    expect(rSameB.w.calls.filter(c => c.node === 'els-restart').length).toBe(0);

    // Failure path: SHA changes to SHA_C, but els-restart fails (rc=1) → SHA file stays SHA_B so retry runs kickstart
    const rFail = await runRail(SHA_C, [{ rc: 1, stderr: 'launchctl transient error\n' }]);
    expect(rFail.run.status).toBe('failed');
    expect(readFileSync(join(u.root, 'ops-graphs', 'els-refresh-last-local.sha'), 'utf8').trim()).toBe(SHA_B);
    const rRetry = await runRail(SHA_C);
    expect(rRetry.run.status).toBe('done');
    expect(rRetry.w.calls.filter(c => c.node === 'els-restart').length).toBe(1);
    expect(readFileSync(join(u.root, 'ops-graphs', 'els-refresh-last-local.sha'), 'utf8').trim()).toBe(SHA_C);

    // Day ledger tally: total restarted across all 8 runs equals actual installed SHA changes (3: A, B, C)
    const restartRows = ledgerRows(u, 'rail').filter(r => r.nodeId === 'els-restart');
    expect(restartRows.map(r => [r.outcome, r.restarted, r.skipped])).toEqual([
      ['ok', 1, false],
      ['ok', 0, true],
      ['ok', 0, true],
      ['ok', 0, true],
      ['ok', 0, true],
      ['ok', 1, false],
      ['ok', 0, true],
      ['fail', 0, false],
      ['ok', 1, false],
    ]);
    const totalRestarted = restartRows.reduce((sum, r) => sum + Number(r.restarted ?? 0), 0);
    expect(totalRestarted).toBe(3);

    // Explicit force override bypasses skip even on same SHA_C
    const rForced = await runRail(SHA_C, [], { ELS_REFRESH_FORCE: '1' });
    expect(rForced.run.status).toBe('done');
    expect(rForced.w.calls.filter(c => c.node === 'els-restart').length).toBe(1);
  }, 30_000);

  test('rail els-restart real bash (liveShell) applies the same SHA guard to local and remote hosts', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ops-els-refresh-')); dirs.push(root);
    const bin = join(root, 'bin'); mkdirSync(bin);
    const shaState = join(root, 'host-shas'); mkdirSync(shaState);
    const callsLog = join(root, 'kickstarts.log');
    const failFlag = join(root, 'fail-launchctl');

    // Fake `eln --version`: reads local SHA from shaState/local
    writeFileSync(join(bin, 'eln'), `#!/bin/bash\nif [ "$1" = "--version" ]; then echo "0.4.3-dev.0 261201_2000 $(cat '${shaState}/local')"; fi\n`);
    chmodSync(join(bin, 'eln'), 0o755);
    // Fake `launchctl`: logs local kickstart unless failFlag exists
    writeFileSync(join(bin, 'launchctl'), `#!/bin/bash\nif [ -f '${failFlag}' ]; then exit 1; fi\necho "local:$*" >> '${callsLog}'\nexit 0\n`);
    chmodSync(join(bin, 'launchctl'), 0o755);
    // Fake `ssh`: supports both `eln --version` probe and remote kickstart per host
    writeFileSync(join(bin, 'ssh'), `#!/bin/bash
host=""
cmd=""
skip_next=0
for a in "$@"; do
  if [ "$skip_next" = "1" ]; then skip_next=0; continue; fi
  case "$a" in
    -o) skip_next=1 ;;
    -n) ;;
    *) if [ -z "$host" ]; then host="$a"; else cmd="$a"; fi ;;
  esac
done
case "$cmd" in
  *"eln --version"*)
    echo "0.4.3-dev.0 261201_2000 $(cat "${shaState}/$host")"
    ;;
  *"launchctl kickstart"*)
    echo "$host:kickstart" >> '${callsLog}'
    echo "restarted"
    ;;
esac
exit 0
`);
    chmodSync(join(bin, 'ssh'), 0o755);

    const doc = docOf('rail');
    const nodeInput = ((doc.nodes as Array<Record<string, unknown>>).find(n => n.node_id === 'els-restart')!.input) as Record<string, unknown>;
    const runRestart = async (runId: string, hostsEnv?: string) => {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        HOME: root,
        ELANOUS_ACTOR: 'OP',
        ...(hostsEnv ? { RAIL_HOSTS: hostsEnv } : {}),
      };
      return runOpsStep(
        { graphId: 'rail', runId, nodeId: 'els-restart', input: {}, nodeInput },
        doc,
        { shell: liveShell, policy, header: readOpsHeader(doc).header, env, now: () => new Date('2026-12-01T11:00:00Z'),
          vars: { stateRoot: root, seatState: join(root, 'ss'), runtime: REPO } },
      );
    };

    writeFileSync(join(shaState, 'local'), `${SHA_A}\n`);
    writeFileSync(join(shaState, 'host-a'), `${SHA_A}\n`);
    writeFileSync(join(shaState, 'host-b'), `${SHA_A}\n`);
    writeFileSync(callsLog, '');

    // Initial run across local + 2 remote hosts → all 3 restart
    const m1 = await runRestart('live-1', 'local host-a host-b');
    expect([m1.outcome, m1.restarted, m1.skippedCount]).toEqual(['ok', 3, 0]);

    // Repeat N=3 times with same SHA on all hosts → 0 kickstarts
    for (let i = 0; i < 3; i += 1) {
      const ms = await runRestart(`live-same-${i}`, 'local host-a host-b');
      expect([ms.outcome, ms.restarted, ms.skippedCount, ms.skipped]).toEqual(['ok', 0, 3, true]);
    }
    expect(readFileSync(callsLog, 'utf8').trim().split('\n').length).toBe(3);

    // Only host-b installs SHA_B → only host-b restarts (local & host-a skipped)
    writeFileSync(join(shaState, 'host-b'), `${SHA_B}\n`);
    const m2 = await runRestart('live-2', 'local host-a host-b');
    expect([m2.outcome, m2.restarted, m2.skippedCount]).toEqual(['ok', 1, 2]);
    const calls = readFileSync(callsLog, 'utf8').trim().split('\n');
    expect(calls.at(-1)).toBe('host-b:kickstart');
    expect(calls.length).toBe(4);

    // Local changes to SHA_B but launchctl fails → outcome fail, local SHA file stays SHA_A, retry succeeds
    writeFileSync(join(shaState, 'local'), `${SHA_B}\n`);
    writeFileSync(failFlag, '1');
    const mFail = await runRestart('live-fail', 'local');
    expect(mFail.outcome).toBe('fail');
    expect(readFileSync(join(root, 'ops-graphs', 'els-refresh-last-local.sha'), 'utf8').trim()).toBe(SHA_A);
    rmSync(failFlag);
    const mRecover = await runRestart('live-recover', 'local');
    expect([mRecover.outcome, mRecover.restarted, mRecover.skippedCount]).toEqual(['ok', 1, 0]);
    expect(readFileSync(join(root, 'ops-graphs', 'els-refresh-last-local.sha'), 'utf8').trim()).toBe(SHA_B);

    // Invalid host name rejected fail-closed before shell runs
    const mBad = await runRestart('live-bad-host', 'local host;bad');
    expect(mBad.outcome).toBe('fail');
  });
});

// RAIL-TRIGGER-REGISTER-AUTOPSY-SUB ③ r1d (12-17): the rail done row carries the register pass counts (`attach`). A run-scoped summary
// attaches only for THIS run (unmarked/other → stale · this run but running → incomplete) · a plain attach keeps any JSON value.
test('done builtin attach: run-scoped summary (stale · incomplete · done) · plain arrays/numbers kept · missing named', async () => {
  const u = universe();
  const shell: ShellPort = { run: async () => ({ rc: 0, stdout: '', stderr: '', timedOut: false, ms: 0 }) } as unknown as ShellPort;
  const deps = { shell, policy, header: null, env: { ...process.env, ELANOUS_ACTOR: 'OP' }, now: () => new Date('2026-12-17T00:20:00Z'),
    vars: { stateRoot: u.root, seatState: join(u.root, 'seat-state'), runtime: REPO } };
  const loops = join(u.root, 'loops'); mkdirSync(loops, { recursive: true });
  const summary = join(loops, 'trigger-register-last.json');
  writeFileSync(join(loops, 'list.json'), '[1,2]'); writeFileSync(join(loops, 'n.json'), '7');
  const attach = { trigger_register: { path: '{stateRoot}/loops/trigger-register-last.json', run_scoped: true },
    list: '{stateRoot}/loops/list.json', n: '{stateRoot}/loops/n.json', missing: '{stateRoot}/loops/nope.json' };
  const dir = deps.policy.step.ledgerDir.replaceAll('{stateRoot}', u.root).replaceAll('{seatState}', join(u.root, 'seat-state')).replaceAll('{runtime}', REPO);
  const mark = async (runId: string) => {
    const r = await runOpsStep({ graphId: 'rail', runId, nodeId: 'done-mark', input: {}, nodeInput: { builtin: 'done', attach } }, {}, deps);
    expect(r.outcome).toBe('ok');
    return (JSON.parse(readFileSync(join(dir, 'rail.done'), 'utf8')) as { runId: string; attached: Record<string, unknown> }).attached;
  };
  writeFileSync(summary, JSON.stringify({ registered: 61, rejected: 23 }));                    // unmarked (pre-r1d) leftover
  let got = await mark('r1');
  expect(got.trigger_register).toEqual({ stale: true, runId: null, path: summary });
  expect([got.list, got.n, got.missing]).toEqual([[1, 2], 7, { unreadable: join(loops, 'nope.json') }]);
  writeFileSync(summary, JSON.stringify({ runId: 'old-run', state: 'done', registered: 61, rejected: 23 }));
  expect((await mark('r2')).trigger_register).toEqual({ stale: true, runId: 'old-run', path: summary });
  writeFileSync(summary, JSON.stringify({ runId: 'r3', state: 'running', rejectedSince: '2026-12-17T00:09:29.528Z' }));
  expect((await mark('r3')).trigger_register).toEqual({ incomplete: true, runId: 'r3', rejectedSince: '2026-12-17T00:09:29.528Z', path: summary });
  // the register pass dropped its summary (start marker failed) → named unreadable, never an earlier visit's counts
  rmSync(summary, { force: true });
  expect((await mark('r3')).trigger_register).toEqual({ unreadable: summary });
  writeFileSync(summary, JSON.stringify({ runId: 'r4', state: 'done', registered: 61, rejected: 23 }));
  expect((await mark('r4')).trigger_register).toMatchObject({ runId: 'r4', state: 'done', rejected: 23 });
});
