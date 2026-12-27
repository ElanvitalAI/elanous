// MAIN-THREAD-BUDGET edge scenes — real bash, real process groups, millisecond budgets. Expected values are literals.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { liveMainThreadDeps, mainThreadRunBash, parseMainThreadRecipe, subThreadDir, subThreadLedgerPath, withMainThreadDeps, type MainThreadDeps } from './main-thread.js';
import { recipesFor } from './runner/handler-call.js';
import { runGraph } from './runner.js';
import { psProcessStartMs, START_TOLERANCE_MS } from '../harness/harness-stop.js';

const SLOW_BUDGET_MS = 200; // 출처: 내부 문서 `MAIN-THREAD-PROTECTION` §4 (slow scene budget)
const SLOW_RETURN_MAX_MS = 700; // 출처: 내부 문서 `MAIN-THREAD-PROTECTION` §4 (budget + spawn slack under load)
const GRAPH_RETURN_MAX_MS = 1_000; // 출처: 내부 문서 `MAIN-THREAD-PROTECTION` §4 (1 s work must return at the 300 ms budget)
const MT_RECIPES = `tick:\n  command: "sleep 1; echo '{\\"outcome\\":\\"ok\\",\\"late\\":true}'"\n  timeout_ms: 300\n  main_thread: { budget_ms: 300, sub_timeout_ms: 20000 }\n`; // 출처: 내부 문서 `MAIN-THREAD-PROTECTION` §4
const MT_GRAPH = `graph_id: mt-graph\nversion: 1\nentry_node: tick\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: tick, kind: agent, recipe: 'cmd:tick', max_visits: 1 }\n  - { node_id: done, kind: gate, max_visits: 1 }\n  - { node_id: failed, kind: gate, max_visits: 1 }\nedges:\n  - { from: tick, on: outcome, map: { ok: done, fail: failed, error: failed } }\n`; // 출처: 내부 문서 `MAIN-THREAD-PROTECTION` §4
const dirs: string[] = [];
const pids: number[] = [];
afterEach(() => {
  for (const pid of pids.splice(0)) { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'main-thread-')); dirs.push(d); return d; };
const deps = (over: Partial<MainThreadDeps> = {}): MainThreadDeps => ({ ...liveMainThreadDeps(psProcessStartMs, START_TOLERANCE_MS), pollMs: 20, ...over });
const verdicts = (root: string): string[] => existsSync(subThreadLedgerPath(root))
  ? readFileSync(subThreadLedgerPath(root), 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { verdict: string }).verdict) : [];
const until = async (cond: () => boolean, ms = 5_000): Promise<void> => {
  const t = Date.now(); while (!cond() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 20));
};
const runner = (root: string, runId: string, budgetMs: number, subTimeoutMs: number, d = deps()) =>
  mainThreadRunBash({ root, graphId: 'g', nodeId: 'tick', runId, spec: { budgetMs, subTimeoutMs }, deps: d });

test('fast node: finishes inside the budget — inline result, no sub-thread left', async () => {
  const root = tmp();
  const r = await runner(root, 'r1', 2_000, 10_000)('printf hello; printf oops >&2; exit 3', {});
  expect(r).toEqual({ stdout: 'hello', stderr: 'oops', exitCode: 3 });
  expect(existsSync(subThreadDir(root, 'g', 'tick'))).toBe(false);
  expect(verdicts(root)).toEqual(['inline-done']);
});

test('a finished command leaves nothing in its process group (the watchdog sleeper is reaped)', async () => {
  const root = tmp();
  const r = await runner(root, 'r1', 2_000, 60_000)('printf \'{"pgid":%s}\' "$(ps -o pgid= -p $$ | tr -d \' \')"', {});
  const pgid = (JSON.parse(r.stdout) as { pgid: number }).pgid;
  await until(() => { try { execFileSync('pgrep', ['-g', String(pgid)]); return false; } catch { return true; } });
  expect(() => execFileSync('pgrep', ['-g', String(pgid)])).toThrow();
});

test('slow node: main returns at the budget with outcome offloaded · the late result is consumed by the next tick', async () => {
  const root = tmp();
  const t0 = Date.now();
  const first = await runner(root, 'r1', SLOW_BUDGET_MS, 10_000)('sleep 0.8; printf \'{"outcome":"ok","n":7}\'', {});
  expect(Date.now() - t0).toBeLessThan(SLOW_RETURN_MAX_MS);
  expect(JSON.parse(first.stdout)).toMatchObject({ outcome: 'offloaded', mainThread: { verdict: 'offloaded', budgetMs: SLOW_BUDGET_MS } });
  expect(first.exitCode).toBe(0);
  const meta = JSON.parse(readFileSync(join(subThreadDir(root, 'g', 'tick'), 'meta.json'), 'utf8')) as { pid: number };
  pids.push(meta.pid);
  // a tick while it still runs: adopted, not re-spawned
  const second = await runner(root, 'r2', 200, 10_000)('echo SHOULD-NOT-RUN', {});
  expect(JSON.parse(second.stdout)).toMatchObject({ outcome: 'offloaded', mainThread: { verdict: 'still-running', pid: meta.pid, sinceRunId: 'r1' } });
  await until(() => existsSync(join(subThreadDir(root, 'g', 'tick'), 'exit')));
  const third = await runner(root, 'r3', 200, 10_000)('echo SHOULD-NOT-RUN', {});
  expect(third.stdout).toBe('{"outcome":"ok","n":7}');
  expect(third.exitCode).toBe(0);
  expect(third.stderr).toContain('consumed the sub-thread result of run r1');
  expect(existsSync(subThreadDir(root, 'g', 'tick'))).toBe(false);
  expect(verdicts(root)).toEqual(['offloaded', 'still-running', 'consumed-late']);
});

test('start_next: the tick that reads a late result returns it, also a failed one, and starts its own run', async () => {
  const root = tmp();
  const slow = (runId: string, body: string) => mainThreadRunBash({ root, graphId: 'g', nodeId: 'tick', runId,
    spec: { budgetMs: SLOW_BUDGET_MS, subTimeoutMs: 10_000, startNext: true }, deps: deps() })(body, {}); // not-policy: fixture
  const receipt = join(subThreadDir(root, 'g', 'tick'), 'exit');
  await slow('r1', 'sleep 0.8; printf one');
  await until(() => existsSync(receipt));
  const second = await slow('r2', 'printf two; exit 3');
  expect([second.stdout, second.exitCode]).toEqual(['one', 0]);
  await until(() => existsSync(receipt));
  const third = await slow('r3', 'sleep 0.8; printf three');
  expect([third.stdout, third.exitCode]).toEqual(['two', 3]);
  await until(() => existsSync(receipt));
  expect((await slow('r4', 'true')).stdout).toBe('three');
  expect(verdicts(root)).toEqual(['offloaded', 'consumed-late', 'offloaded', 'consumed-late', 'offloaded', 'consumed-late', 'offloaded']);
});

test('start_next: a wake arriving while predecessor is still running starts new work without clobbering it', async () => {
  const root = tmp();
  const slow = (runId: string, body: string) => mainThreadRunBash({ root, graphId: 'g', nodeId: 'tick', runId,
    spec: { budgetMs: SLOW_BUDGET_MS, subTimeoutMs: 10_000, startNext: true }, deps: deps() })(body, {}); // not-policy: fixture
  const marker = join(root, 'second-started');
  const firstDone = join(root, 'first-done');
  const first = await slow('r1', `sleep 0.6; printf first; touch '${firstDone}'`);
  expect(JSON.parse(first.stdout)).toMatchObject({ outcome: 'offloaded', mainThread: { verdict: 'offloaded' } });
  const second = await slow('r2', `touch '${marker}'; printf second`);
  expect(second.stdout).toBe('second');
  expect(existsSync(marker)).toBe(true);
  expect(existsSync(firstDone)).toBe(false);
  await until(() => existsSync(join(subThreadDir(root, 'g', 'tick'), 'exit')));
  const third = await slow('r3', 'printf third');
  expect(third.stdout).toBe('first');
  await until(() => existsSync(join(subThreadDir(root, 'g', 'tick'), 'exit')));
  expect((await slow('r4', 'true')).stdout).toBe('third');
  expect(verdicts(root)).toEqual(['offloaded', 'inline-done', 'consumed-late', 'offloaded', 'consumed-late', 'offloaded']);
});

test('hung node: past sub_timeout_ms its whole group is killed and the node fails; that same tick starts the next copy', async () => {
  const root = tmp();
  const marker = join(root, 'grandchild-alive');
  // the grandchild touches a file every 50 ms — if the group kill missed it the file keeps changing
  await runner(root, 'r1', 100, 400)(`(while true; do date +%s%N > ${marker}; sleep 0.05; done) & sleep 60`, {});
  const meta = JSON.parse(readFileSync(join(subThreadDir(root, 'g', 'tick'), 'meta.json'), 'utf8')) as { pid: number };
  pids.push(meta.pid);
  await new Promise((r) => setTimeout(r, 500));
  await expect(runner(root, 'r2', 100, 400)('echo x', {})).rejects.toThrow('sub-thread timed out after 400 ms');
  await until(() => existsSync(join(subThreadDir(root, 'g', 'tick'), 'exit')));
  await new Promise((r) => setTimeout(r, 300));
  const a = readFileSync(marker, 'utf8'); await new Promise((r) => setTimeout(r, 200));
  expect(readFileSync(marker, 'utf8')).toBe(a);
  // r2 failed for r1, and its own command ran: r3 reads that result, so one overrun costs one tick
  const next = await runner(root, 'r3', 2_000, 10_000)('echo SHOULD-NOT-RUN', {});
  expect(next.stdout).toBe('x\n');
  expect(verdicts(root)).toEqual(['offloaded', 'sub-timeout', 'offloaded', 'consumed-late']);
});

test('sub-thread host dies: the pid is gone without a receipt → sub-lost row and a fresh run in the same tick', async () => {
  const root = tmp();
  await runner(root, 'r1', 100, 10_000)('sleep 30', {});
  const meta = JSON.parse(readFileSync(join(subThreadDir(root, 'g', 'tick'), 'meta.json'), 'utf8')) as { pid: number };
  process.kill(-meta.pid, 'SIGKILL'); // the box under the sub-thread went away
  await until(() => psProcessStartMs(meta.pid) === null);
  const r = await runner(root, 'r2', 2_000, 10_000)('printf rerun', {});
  expect(r.stdout).toBe('rerun');
  expect(verdicts(root)).toEqual(['offloaded', 'sub-lost', 'inline-done']);
});

test('hard cap without any tick: the wrapper watchdog kills the group at sub_timeout_ms · the next tick fails the node', async () => {
  const root = tmp();
  await runner(root, 'r1', 100, 1_000)('sleep 60', {});
  const dir = subThreadDir(root, 'g', 'tick');
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as { pid: number };
  pids.push(meta.pid);
  await until(() => existsSync(join(dir, 'exit.timeout')) && psProcessStartMs(meta.pid) === null);
  expect(existsSync(join(dir, 'exit.timeout'))).toBe(true);
  expect(psProcessStartMs(meta.pid)).toBeNull();
  await expect(runner(root, 'r2', 100, 1_000)('echo x', {})).rejects.toThrow('sub-thread timed out');
  expect(verdicts(root)).toEqual(['offloaded', 'sub-timeout', 'offloaded']);
});

test('two ticks at once for the same node: one owner, the other refuses — never two copies', async () => {
  const root = tmp();
  const [a, b] = await Promise.allSettled([runner(root, 'r1', 300, 10_000)('sleep 0.2; printf a', {}), runner(root, 'r2', 300, 10_000)('printf b', {})]);
  const ok = [a, b].filter((x) => x.status === 'fulfilled');
  const refused = [a, b].filter((x) => x.status === 'rejected');
  expect(ok.length).toBe(1);
  expect(String((refused[0] as PromiseRejectedResult).reason)).toContain('owned by another runner');
});

test('a sub-thread whose start time was never recorded is not signalled and not duplicated', async () => {
  const root = tmp();
  const dir = subThreadDir(root, 'g', 'tick');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ v: 1, graphId: 'g', nodeId: 'tick', runId: 'old', pid: process.pid, pidStartedAtMs: null,
    startedAt: new Date().toISOString(), host: deps().host(), subTimeoutMs: 10_000 }));
  const r = await runner(root, 'r2', 2_000, 10_000)('echo SHOULD-NOT-RUN', {});
  expect(JSON.parse(r.stdout)).toMatchObject({ outcome: 'offloaded', mainThread: { verdict: 'still-running' } });
  expect(existsSync(dir)).toBe(true);
});

test('a reused pid (start time differs) is not adopted as the sub-thread', async () => {
  const root = tmp();
  const dir = subThreadDir(root, 'g', 'tick');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ v: 1, graphId: 'g', nodeId: 'tick', runId: 'old', pid: process.pid, pidStartedAtMs: 1,
    startedAt: new Date().toISOString(), host: deps().host(), subTimeoutMs: 10_000 }));
  const r = await runner(root, 'r2', 2_000, 10_000)('printf ok', {});
  expect(r.stdout).toBe('ok');
  expect(verdicts(root)).toEqual(['sub-lost', 'inline-done']);
});

test('recipe main_thread is validated loudly', () => {
  expect(parseMainThreadRecipe(undefined, 'x')).toBeUndefined();
  expect(parseMainThreadRecipe({ budget_ms: 60_000, sub_timeout_ms: 900_000 }, 'x')).toEqual({ budget_ms: 60_000, sub_timeout_ms: 900_000 });
  expect(() => parseMainThreadRecipe({ budget_ms: 60_000, sub_timeout_ms: 1_000 }, 'x')).toThrow('invalid recipe: x');
  expect(() => parseMainThreadRecipe({ budget_ms: 0, sub_timeout_ms: 1_000 }, 'x')).toThrow('invalid recipe: x');
  expect(() => parseMainThreadRecipe({ budget_ms: 10, sub_timeout_ms: 20, extra: 1 }, 'x')).toThrow('invalid recipe: x');
  expect(recipesFor('/x/graph.yaml', 'a:\n  command: "true"\n  main_thread: { budget_ms: 5, sub_timeout_ms: 9 }\n').a)
    .toEqual({ command: 'true', main_thread: { budget_ms: 5, sub_timeout_ms: 9 } });
});

test('graph runner: a main_thread recipe ends the run inside its budget (outcome offloaded → ok edge) and the next run consumes the result', async () => {
  const root = tmp();
  writeFileSync(join(root, 'recipes.yaml'), MT_RECIPES);
  const graph = join(root, 'graph.yaml');
  writeFileSync(graph, MT_GRAPH);
  const t0 = Date.now();
  const first = await runGraph(graph, { runId: 'mt-1', quiet: true, deps: { root } });
  expect(Date.now() - t0).toBeLessThan(GRAPH_RETURN_MAX_MS);
  expect(first.status).toBe('done');
  expect(String(first.nodes[0]?.output)).toContain('"outcome":"offloaded"');
  const meta = JSON.parse(readFileSync(join(subThreadDir(root, 'mt-graph', 'tick'), 'meta.json'), 'utf8')) as { pid: number };
  pids.push(meta.pid);
  await until(() => existsSync(join(subThreadDir(root, 'mt-graph', 'tick'), 'exit')));
  const second = await runGraph(graph, { runId: 'mt-2', quiet: true, deps: { root } });
  expect(second.status).toBe('done');
  expect(String(second.nodes[0]?.output)).toContain('"late":true');
  expect(verdicts(root)).toEqual(['offloaded', 'consumed-late']);
});

test('native background work refuses to run without a POSIX watchdog even with Git Bash', async () => {
  const root = tmp();
  const d = deps({ shellDeps: { platform: 'win32', env: { PATH: 'C:\\Git\\bin' },
    gitExecPath: () => undefined, existsSync: p => p === 'C:\\Git\\bin\\bash.exe' } });
  await expect(runner(root, 'r1', 200, 1000, d)('echo hi', {})).rejects.toThrow('needs-sh');
  expect(existsSync(subThreadDir(root, 'g', 'tick'))).toBe(false);
});

test('withMainThreadDeps scopes overrides to the active async context without leaking', () => {
  const customNow = () => 123_456;
  expect(withMainThreadDeps({ now: customNow, pollMs: 15 }, () => {
    const scoped = liveMainThreadDeps(psProcessStartMs, START_TOLERANCE_MS);
    return { now: scoped.now(), pollMs: scoped.pollMs };
  })).toEqual({ now: 123_456, pollMs: 15 });
  expect(liveMainThreadDeps(psProcessStartMs, START_TOLERANCE_MS).pollMs).toBe(100);
});
