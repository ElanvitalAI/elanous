import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { runGraph } from '../../graph-runner/runner.js';
import { situationDir } from '../liaison/live.js';
import type { Facts } from '../bottleneck-doctor/index.js';
import { meterOnce, refreshSituation, runStageMeterNode, stageMeterLogPath } from './node.js';
import { writeSituation } from '../liaison/live.js';
import { mergedFiles } from '../../loops/throughput-controller-live.js';
import { stepBudget } from '../../loops/step-budget.js';

const facts = (at: number): Facts => ({ at, metrics: { lands_per_hour: 12, greens_per_hour: 7, 'target:lands_per_hour': 30 }, risk: {} as Facts['risk'], overloadedHosts: [], throughputAt: null });

test('an observation killed mid-tick is recorded once on recovery', async () => {
  const root = mkdtempSync(join(tmpdir(), 'meter-interrupted-'));
  const script = `import { meterOnce } from ${JSON.stringify(join(import.meta.dir, 'node.ts'))}; await meterOnce(process.argv[1], Date.now(), { observe: async () => { console.log('observing'); return await new Promise(() => {}); } });`;
  const child = Bun.spawn([process.execPath, '-e', script, root], { stdout: 'pipe', stderr: 'pipe' });
  try {
    const reader = child.stdout.getReader();
    const ready = await reader.read();
    expect(new TextDecoder().decode(ready.value)).toContain('observing');
    expect(JSON.parse(readFileSync(join(root, 'stage-meter', 'last-tick.json'), 'utf8'))).toMatchObject({ outcome: 'unmeasured', cause: null, degraded: 'tick-incomplete' });
    child.kill('SIGKILL');
    await child.exited;
    const at = Date.parse('2026-12-13T09:20:00Z');
    await meterOnce(root, at, { observe: async () => facts(at) });
    await meterOnce(root, at + 1, { observe: async () => facts(at + 1) });
    const rows = readFileSync(stageMeterLogPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rows.filter(row => row.event === 'observation-failure')).toEqual([expect.objectContaining({ cause: null, outcome: 'unmeasured' })]);
    expect(rows).toHaveLength(3);
  } finally { child.kill('SIGKILL'); await child.exited; rmSync(root, { recursive: true, force: true }); }
}, 30000);

test('the TC stage meter measures without the doctor follow-up and appends one row per tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-meter-'));
  try {
    const seen: unknown[] = [];
    const observe = async (_root: string, now: number, _config: unknown, io: { followUps: false }) => { seen.push(io); return facts(now); };
    const ctx = { input: { vars: { stateRoot: root } }, nodeInput: { operation: 'measure', refresh_min: 12 } };
    expect(await runStageMeterNode(ctx, { observe: observe as never })).toMatchObject({ outcome: 'due', metrics: 3 });
    await runStageMeterNode(ctx, { observe: observe as never });
    expect(seen).toEqual([{ followUps: false }, { followUps: false }]);
    const rows = readFileSync(stageMeterLogPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line) as { metrics: Record<string, number> });
    expect(rows).toHaveLength(2);
    expect(rows[1]!.metrics.lands_per_hour).toBe(12);
    expect(JSON.parse(readFileSync(join(root, 'stage-meter', 'last-tick.json'), 'utf8'))).toMatchObject({ metrics: 3 });
    await expect(runStageMeterNode({ ...ctx, nodeInput: { operation: 'act' } }, { observe: observe as never })).rejects.toThrow('Unknown stage meter node');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an old or missing situation file is rewritten, a fresh one is left alone, and a write that changes nothing is an error', async () => {
  const now = Date.parse('2026-12-22T09:34:00Z');
  const refreshMin = 12;
  const old = now - refreshMin * 60_000;
  const io = (at: number | null, after: number | null) => {
    const s = { at, writes: 0 };
    return { s, io: { writtenAt: () => s.at, write: async () => { s.writes++; s.at = after; } } };
  };
  for (const at of [old, null]) {
    const f = io(at, now);
    expect(await refreshSituation('/none', now, refreshMin, f.io)).toEqual({ outcome: 'ok', situation: 'written' });
    expect(f.s.writes).toBe(1);
  }
  const fresh = io(old + 1, now);
  expect(await refreshSituation('/none', now, refreshMin, fresh.io)).toEqual({ outcome: 'ok', situation: 'fresh' });
  expect(fresh.s.writes).toBe(0);
  await expect(refreshSituation('/none', now, refreshMin, io(old, old).io)).rejects.toThrow('still old');
});

test('situation rechecks after measure and skips a file refreshed in between', async () => {
  const now = Date.now();
  const reads = [null, now];
  let writes = 0;
  const situation = { writtenAt: () => reads.shift() ?? null, write: async () => { writes++; } };
  const ctx = { input: { vars: { stateRoot: mkdtempSync(join(tmpdir(), 'stage-meter-recheck-')) } }, nodeInput: { operation: 'measure', refresh_min: 12 } };
  try {
    expect((await runStageMeterNode(ctx, { observe: (async (_root: string, at: number) => facts(at)) as never, situation })).outcome).toBe('due');
    expect(await runStageMeterNode({ ...ctx, nodeInput: { operation: 'situation', refresh_min: 12 } }, { situation })).toEqual({ outcome: 'ok', situation: 'fresh' });
    expect(writes).toBe(0);
  } finally { rmSync(ctx.input.vars.stateRoot, { recursive: true, force: true }); }
});

const repo = join(import.meta.dir, '../../..');
const GRAPH = join(repo, 'graphs/triggers/stage-meter.yaml');

/** The shipped graph file in the real graph runner. Each node command goes to the node's own entry with the context the runner wrote;
 *  only the two calls that read the outside world are stand-ins. The situation file is a real file, read by the live reader. */
async function runMeter(path: string, seed: (file: string) => void, writeTo = (file: string, now: Date) => writeFileSync(file, JSON.stringify({ at: now.toISOString() }))) {
  const root = mkdtempSync(join(tmpdir(), 'stage-meter-graph-'));
  const file = join(situationDir(root), 'situation.json');
  mkdirSync(dirname(file), { recursive: true });
  seed(file);
  const calls: string[] = [];
  const io = {
    observe: (async (_root: string, now: number) => { calls.push('measure'); return facts(now); }) as never,
    situation: { write: async (r: string, now: Date) => { calls.push('write'); writeTo(join(situationDir(r), 'situation.json'), now); } },
  };
  const startedAt = Date.now();
  try {
    const run = await runGraph(path, { quiet: true, input: { vars: { stateRoot: root } }, deps: { root, runBash: async (_command, opts) => {
      try { return { exitCode: 0, stderr: '', stdout: JSON.stringify(await runStageMeterNode(JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')), io)) }; }
      catch (error) { return { exitCode: 1, stderr: String(error), stdout: JSON.stringify({ outcome: 'error', error: String(error) }) }; }
    } } });
    return { path: run.path, status: run.status, calls, startedAt, writtenAt: Date.parse(JSON.parse(readFileSync(file, 'utf8')).at) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const aged = (minutes: number) => (file: string) => writeFileSync(file, JSON.stringify({ at: new Date(Date.now() - minutes * 60_000).toISOString() }));

test('the shipped graph measures, then rewrites a situation file that is there but old · a fresh one is left alone · a write that fails is a failed run', async () => {
  const old = await runMeter(GRAPH, aged(60));
  expect([old.path, old.status, old.calls]).toEqual([['measure', 'situation', 'done'], 'done', ['measure', 'write']]);
  expect(old.writtenAt).toBeGreaterThanOrEqual(old.startedAt);
  const fresh = await runMeter(GRAPH, aged(1));
  expect([fresh.path, fresh.calls]).toEqual([['measure', 'done'], ['measure']]);
  const stuck = await runMeter(GRAPH, aged(60), () => {});
  expect([stuck.path, stuck.status]).toEqual([['measure', 'situation', 'failed'], 'failed']);
});

test('the meter trigger is TC-owned and wired to its recipe', () => {
  const graph = parse(readFileSync(GRAPH, 'utf8')) as { loop: { owner: string }; nodes: { recipe: string; input?: object }[] };
  expect(graph.loop.owner).toBe('TC');
  const recipes = parse(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command: string }>;
  expect(recipes['stage-meter-node']!.command).toContain('src/kit/stage-meter/node.ts');
  for (const n of graph.nodes.filter(x => x.input)) expect(n.recipe).toBe('cmd:stage-meter-node');
});

test('writeSituation defaults to situationDir(stateRoot) so isolated roots never write to the global snapshot dir', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-meter-sit-dir-'));
  try {
    const now = new Date('2026-12-25T08:00:00Z');
    const sit = writeSituation(root, {
      now: now.toISOString(),
      targets: { landsPerH: 20, greensPerH: 10 },
      landsLastHour: 0,
      greensLastHour: 0,
      land: null,
      hands: null,
      frozen: [],
      readyCells: 0,
      awaitingPregate: [],
    });
    expect(sit).not.toBeNull();
    const written = JSON.parse(readFileSync(join(situationDir(root), 'situation.json'), 'utf8')) as { at?: string };
    expect(written.at).toBe(now.toISOString());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real situation node bounds a stalled repository read and writes unknowns', async () => {
  const root = mkdtempSync(join(tmpdir(), 'meter-read-bound-'));
  const bin = join(root, 'bin'); mkdirSync(bin);
  const git = join(bin, 'git');
  const calls = join(root, 'git-calls');
  writeFileSync(git, `#!/bin/sh\necho "$*" >> '${calls}'\nsleep 0.15\ncase "$*" in *rev-parse*) exit 0;; *) exec sleep 30;; esac\n`); chmodSync(git, 0o755);
  const path = join(root, 'context.json');
  writeFileSync(path, JSON.stringify({ input: { vars: { stateRoot: root } }, nodeInput: { operation: 'situation', refresh_min: 12, read_budget_ms: 6000 } }));
  const start = Date.now();
  const child = Bun.spawn([process.execPath, join(import.meta.dir, 'node.ts')], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ELANOUS_GRAPH_CONTEXT: path, ELANOUS_REPO: root }, stdout: 'pipe', stderr: 'pipe' });
  try {
    const stdout = await new Response(child.stdout).text();
    const stderr = await new Response(child.stderr).text();
    expect(await child.exited).toBe(0);
    expect(stderr).toBe('');
    expect(JSON.parse(stdout.trim().split('\n').at(-1)!)).toEqual({ outcome: 'ok', situation: 'written' });
    expect(Date.now() - start).toBeLessThan(15000);
    const situation = JSON.parse(readFileSync(join(situationDir(root), 'situation.json'), 'utf8'));
    expect(situation.landsPerH).toBeNull();
    expect(situation.greensPerH).toBeNull();
    expect(readFileSync(calls, 'utf8')).toContain('rev-parse');
    expect(readFileSync(calls, 'utf8')).toContain('log');
  } finally { child.kill(); await child.exited; rmSync(root, { recursive: true, force: true }); }
}, 20000);

test('merged file lookup skips an exhausted budget and clamps a slow git call', async () => {
  const root = mkdtempSync(join(tmpdir(), 'meter-merged-budget-'));
  const bin = join(root, 'bin'); mkdirSync(bin);
  const marker = join(root, 'calls');
  const git = join(bin, 'git');
  writeFileSync(git, `#!/bin/sh\necho called >> '${marker}'\nexec sleep 30\n`); chmodSync(git, 0o755);
  const original = process.env.PATH;
  process.env.PATH = `${bin}:${original}`;
  try {
    let clock = 0;
    const expired = stepBudget(10, () => clock); clock = 11;
    expect(mergedFiles(root, Date.now(), expired).size).toBe(0);
    expect(() => readFileSync(marker)).toThrow();
    const start = Date.now();
    expect(mergedFiles(root, Date.now(), stepBudget(250)).size).toBe(0);
    expect(Date.now() - start).toBeLessThan(3000);
    expect(readFileSync(marker, 'utf8')).toContain('called');
  } finally { process.env.PATH = original; rmSync(root, { recursive: true, force: true }); }
}, 10000);
