import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WorkerRegistryStore } from '../../nexus/worker-registry/store.js';
import { createWorkerFleet, loadWorkerFleetPolicy, type FleetDriver } from '../../worker/fleet.js';
import { lintAgentDir } from '../v3/agent-yaml.js';
import { resetElanWorldCache, startElan, type ElanDeps } from './elan-life.js';
import { createElanLedger } from './elan-ledger.js';
import { minimalWorld } from './world.js';

const root = resolve(import.meta.dir, '../../..');
const push503 = 'git push origin HEAD: fatal: unable to access https://github.com/org/repo/: The requested URL returned error: 503';

async function run(results: { ok: boolean; summary: string }[], opts: { organBudget?: number; stopOnRetry?: boolean; stopInPause?: boolean; collectRefusal?: string; items?: string[]; checks?: string[]; judge?: ElanDeps['judge'] } = {}) {
  resetElanWorldCache();
  const dir = mkdtempSync(join(tmpdir(), 'elan-retry-test-'));
  let clock = Date.parse('2026-12-03T05:00:00Z');
  const now = () => new Date(clock);
  const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'), now);
  const times: number[] = [];
  const kinds: string[] = [];
  const cleaned: string[] = [];
  const stopped: string[] = [];
  let handleForStop: { stop(reason: string): void } | undefined;
  const logs: Array<{ event: string; data: any; time: number }> = [];
  const ledger = createElanLedger(join(dir, 'ledger'), now);
  const retryRows: ReturnType<typeof ledger.list> = [];
  const driver: FleetDriver = {
    id: 'subagent',
    async spawn(_input, policy, emit) {
      kinds.push(policy.id);
      const index = times.length;
      times.push(clock);
      const result = results[index] ?? results[results.length - 1]!;
      if (!opts.collectRefusal && !opts.stopInPause) setTimeout(() => emit({ kind: 'result', ...result }), 0);
      return { ref: `ref-${index}`, registryId: `organ:retry-${index}`, adopt: false };
    },
    async collect() {
      if (opts.collectRefusal) throw new Error(opts.collectRefusal);
      return {};
    },
    async stop(ref) { stopped.push(ref); return 'stopped'; },
    async cleanup(ref) { cleaned.push(ref); return { salvaged: [], removed: [ref], left: [] }; },
  };
  const parsed = lintAgentDir(join(root, 'graphs/loop-agents/_templates/land-repair-task'), { triggersDir: join(root, 'graphs/triggers') });
  expect(parsed.errors).toEqual([]);
  const t = parsed.compiled!;
  // One ordinary failure ends this isolated run; retry policy and tick cadence remain the real template's.
  const template = { ...t, task: { ...t.task!, selfDestruct: { maxFailures: 1 }, budget: { ...t.task!.budget, organs: opts.organBudget ?? t.task!.budget.organs } } };
  const deps: ElanDeps = {
    template, fleet: createWorkerFleet({ store, policy: loadWorkerFleetPolicy(), drivers: [driver] }),
    worldGuide: null,
    minimalWorld: () => ({
      ...minimalWorld({ stateRoot: join(dir, 'state'), localOrgan: 'subagent', cwd: join(dir, 'repo'), universe: 'sim', envKeep: ['PATH'] }),
      host: { hostname: 'sim-host', totalRamMb: 65_536, freeRamMb: 65_536, cpus: 16, load1: 0 },
      locations: { repo: join(dir, 'repo'), train: 'sim-train', gate: 'sim-gate' },
    }),
    memoryPort: () => null, secrets: () => null, skills: () => null, env: { PATH: '/bin' }, now,
    sleep: async ms => { if (opts.stopInPause && times.length) { setTimeout(() => handleForStop?.stop('the chat was stopped'), 5); return new Promise(() => {}); } if (opts.stopOnRetry && logs.some(l => l.event === 'elan.organ.retry')) handleForStop?.stop('test stop'); clock += ms; await new Promise(r => setTimeout(r, 1)); },
    ledger: () => ledger,
    log: (event, data) => { logs.push({ event, data, time: clock }); if (event === 'elan.organ.retry') retryRows.push(...ledger.list()); }, holder: 'test',
    judge: opts.judge ?? (async (_check, ctx) => ({ ok: ctx.result.ok, evidence: ctx.result.summary })),
  };
  try {
    const handle = await startElan({ goal: 'repair push', doneWhen: opts.checks ?? ['probe:pr-ready'], ...(opts.items ? { items: opts.items } : {}), owner: 'test' }, deps);
    if ('refused' in handle) throw new Error(handle.refused);
    handleForStop = handle;
    const result = await handle.done;
    return { result, times, logs, kinds, cleaned, stopped, retryRows, finalRow: ledger.get(handle.id), retryPolicy: t.task!.transientRetry };
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
}

test('life retries GitHub push 503 twice at template cadence, then fails', async () => {
  const { result, times, logs, kinds, cleaned } = await run([{ ok: false, summary: push503 }]);
  expect(times.length).toBe(3);
  const retries = logs.filter(l => l.event === 'elan.organ.retry');
  expect(retries.map(l => l.data.retry)).toEqual([1, 2]);
  // The retry log is emitted when collect observes the failed result, not at spawn.
  for (const [i, retry] of retries.entries()) expect(times[i + 1]! - retry.time).toBe(10000);
  expect(kinds).toEqual(['subagent', 'subagent', 'subagent']);
  expect(cleaned).toEqual(['ref-0', 'ref-1', 'ref-2']);
  expect(result.verdict).toBe('failed');
  expect(result.units[0]!.done).toBe(false);
});

test('transient_retry records blocked only after the YAML retry policy is exhausted', async () => {
  const { result, times, logs, retryRows, finalRow, retryPolicy } = await run([{ ok: false, summary: push503 }]);
  expect(retryPolicy).toBeDefined();
  const retries = logs.filter(l => l.event === 'elan.organ.retry');
  expect(times).toHaveLength(retryPolicy!.maxRetries + 1);
  expect(retries).toHaveLength(retryPolicy!.maxRetries);
  expect(retryRows).toHaveLength(retryPolicy!.maxRetries);
  for (const [i, row] of retryRows.entries()) {
    expect(row.id).toBe(result.id);
    expect(row.state).toBe('active');
    expect(row.outcome).not.toBe('blocked');
    expect(times[i + 1]! - retries[i]!.time).toBe(retryPolicy!.intervalSec * 1000);
  }
  expect(result.selfDestruct).toBe(false);
  expect(result.outcome).toBe('blocked');
  expect(finalRow?.outcome).toBe('blocked');
  expect(finalRow?.reason).toContain('transient retries exhausted');
  expect(logs.find(l => l.event === 'elan.end')?.data.outcome).toBe('blocked');
});

test('life succeeds after a transient GitHub push failure', async () => {
  const { result, times, logs } = await run([{ ok: false, summary: push503 }, { ok: true, summary: 'push and receipt ok' }]);
  expect(times.length).toBe(2);
  expect(times[1]! - logs.find(l => l.event === 'elan.organ.retry')!.time).toBe(10000);
  expect(result.verdict).toBe('done');
  expect(result.units[0]!.done).toBe(true);
});

test('life does not transient-retry a permanent GitHub push rejection', async () => {
  const { result, times, logs } = await run([{ ok: false, summary: 'git push: remote: Permission to org/repo denied (HTTP 403) for PR 503' }]);
  expect(times.length).toBe(1);
  expect(logs.filter(l => l.event === 'elan.organ.retry')).toEqual([]);
  expect(result.verdict).toBe('failed');
});


test('organ budget prevents a retry and leaves completed organ cleaned', async () => {
  const { result, times, cleaned } = await run([{ ok: false, summary: push503 }], { organBudget: 1 });
  expect(times).toHaveLength(1);
  expect(result.verdict).toBe('failed');
  expect(result.reason).toContain('budget: organs');
  expect(cleaned).toEqual(['ref-0']);
});

test('stop during retry wait prevents another spawn', async () => {
  const { result, times, cleaned } = await run([{ ok: false, summary: push503 }], { stopOnRetry: true });
  expect(times).toHaveLength(1);
  expect(result.verdict).toBe('failed');
  expect(result.reason).toContain('stopped: test stop');
  expect(cleaned).toEqual(['ref-0']);
});


test('transient_retry exhausts collect retries on the same organ before blocking', async () => {
  const { result, times, logs, retryRows, finalRow, retryPolicy, stopped } = await run([], { collectRefusal: push503 });
  const retries = logs.filter(l => l.event === 'elan.organ.retry');
  expect(times).toHaveLength(1);
  expect(retries).toHaveLength(retryPolicy!.maxRetries);
  expect(retryRows.every(row => row.state === 'active' && row.outcome !== 'blocked')).toBe(true);
  expect(retries.every(l => l.data.source === 'collect')).toBe(true);
  for (let i = 1; i < retries.length; i++) expect(retries[i]!.time - retries[i - 1]!.time).toBe(retryPolicy!.intervalSec * 1000);
  expect(result.selfDestruct).toBe(false);
  expect(result.outcome).toBe('blocked');
  expect(finalRow?.outcome).toBe('blocked');
  expect(stopped).toEqual(['ref-0']);
});

test('collect refusal stops the live organ and fails without retry for permanent error', async () => {
  const { result, times, stopped, cleaned, logs } = await run([], { collectRefusal: 'permission denied' });
  expect(times).toHaveLength(1);
  expect(stopped).toEqual(['ref-0']);
  expect(cleaned).toEqual(['ref-0']);
  expect(logs.filter(l => l.event === 'elan.organ.retry')).toEqual([]);
  expect(result.verdict).toBe('failed');
  expect(result.units[0]!.evidence).toContain('subagent collect: permission denied');
});


test('two parts retain their results and each done-when judgment in one envelope', async () => {
  const seen: string[] = [];
  const { result } = await run([{ ok: true, summary: 'first output' }, { ok: true, summary: 'second output' }], {
    items: ['first', 'second'], checks: ['condition A', 'condition B'],
    judge: async (check, ctx) => { seen.push(`${ctx.unit}:${check}`); return { ok: true, evidence: `checked ${check} for ${ctx.unit}` }; },
  });
  expect(result.verdict).toBe('done');
  expect(seen).toEqual(['first:condition A', 'first:condition B', 'second:condition A', 'second:condition B']);
  expect(result.units).toEqual([
    { unit: 'first', done: true, evidence: 'checked condition A for first · checked condition B for first', result: 'first output', checks: [
      { check: 'condition A', ok: true, evidence: 'checked condition A for first' }, { check: 'condition B', ok: true, evidence: 'checked condition B for first' }] },
    { unit: 'second', done: true, evidence: 'checked condition A for second · checked condition B for second', result: 'second output', checks: [
      { check: 'condition A', ok: true, evidence: 'checked condition A for second' }, { check: 'condition B', ok: true, evidence: 'checked condition B for second' }] },
  ]);
});

test('judge exceptions do not stop later checks or turn unknown into success', async () => {
  const { result } = await run([{ ok: true, summary: 'candidate' }], { checks: ['first', 'second'], judge: async check => {
    if (check === 'first') throw Error('checker unavailable');
    return { ok: true, evidence: 'second checked' };
  } });
  expect(result.verdict).toBe('failed');
  expect(result.units[0]!.checks).toEqual([
    { check: 'first', ok: null, evidence: 'judge failed: Error: checker unavailable' },
    { check: 'second', ok: true, evidence: 'second checked' },
  ]);
});

test('a stop does not wait for the end of a pause, and the body that runs is stopped', async () => {
  const { result, times, stopped } = await run([], { stopInPause: true });
  expect(times).toHaveLength(1);
  expect(stopped).toEqual(['ref-0']);
  expect(result.verdict).toBe('failed');
  expect(result.reason).toContain('stopped: the chat was stopped');
});
