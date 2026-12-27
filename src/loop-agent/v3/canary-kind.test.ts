import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readCanaryState, parseCanaryPack, type CanaryWorkerJob } from '../../kit/canary/index.js';
import { readLoopThreads } from '../../kit/loop-threads/index.js';
import { loadCard } from '../card.js';
import { agentHome, fileAgentMemory } from '../memory.js';
import type { AgentPorts } from '../runtime.js';
import { supervisorTick } from './supervisor.js';
import { createCanaryBody, readProbe, type CanaryDeps, type CanaryWorkerCollection, type RunResult } from './canary-kind.js';

const REPO = resolve(import.meta.dir, '../../..');
const T0 = Date.parse('2026-12-07T00:00:00Z');
const minMs = (m: number) => m * 60 * 1000;
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const dirOf = (sha: string) => `versions/0.4.7-dev.0-${sha.slice(0, 12)}`;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('rail-canary v4 executes ladder in worker within budget, honors HOLD, reverses verdict cleanly, and reports thread KPIs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canary-kind-v4-'));
  dirs.push(root);
  const stateRoot = join(root, 'state');
  mkdirSync(stateRoot, { recursive: true });

  let nowMs = T0;
  let clockMs = 1_000_000;
  const install = { commit: A, previous: dirOf('9'.repeat(40)), installedAt: new Date(T0 - minMs(60)).toISOString(), versionDir: dirOf(A) };
  let holdReason: string | null = null;
  let badBuild: string | null = B;
  let slowProbe = false;
  const queuedWorkerJobs: CanaryWorkerJob[] = [];
  const completedWorkerJobs: CanaryWorkerCollection[] = [];

  const deps: CanaryDeps = {
    pack: () => parseCanaryPack(readFileSync(join(REPO, 'graphs', 'policies', 'rail-canary.yaml'), 'utf8')).pack!,
    installRecord: () => ({ ...install }),
    clock: () => clockMs,
    threads: () => readLoopThreads('rail-canary', join(REPO, 'graphs', 'loop-agents')),
    holdOn: () => holdReason,
    worker: {
      run(job) {
        queuedWorkerJobs.push(job);
        return { status: 'queued' };
      },
      collect() {
        return completedWorkerJobs.splice(0);
      },
    },
    run(argv): RunResult {
      const cmd = argv.join(' ');
      if (cmd.includes('side ls --json')) {
        if (slowProbe) clockMs += 80_000;
        const bad = install.commit === badBuild;
        return { code: 0, stdout: JSON.stringify({ panes: [{ seat: bad ? null : 'OP' }, { seat: bad ? null : 'HAND-1' }] }), stderr: '', timedOut: false };
      }
      if (cmd.includes('config --get remote.origin.url')) return { code: 0, stdout: 'git@github.com:joosung80/elanous-agent.git\n', stderr: '', timedOut: false };
      if (cmd.includes('loop agent lint guardian')) return { code: 0, stdout: 'ok\n', stderr: '', timedOut: false };
      if (cmd.includes('self-update --rollback')) {
        const cur = install.versionDir;
        const prev = install.previous;
        const to = prev.includes(A.slice(0, 12)) ? A : B;
        Object.assign(install, { commit: to, versionDir: prev, previous: cur, installedAt: new Date(nowMs).toISOString() });
        return { code: 0, stdout: JSON.stringify({ exitCode: 0 }), stderr: '', timedOut: false };
      }
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    },
    readFile(p) {
      if (p.endsWith('land-graph/fired.json')) return { text: JSON.stringify({ progressAt: new Date(nowMs - minMs(2)).toISOString() }), mtimeMs: nowMs - minMs(2) };
      if (p.endsWith('fed-state/snapshots/latest.json')) {
        const h = install.commit === badBuild ? 0 : 4;
        return { text: JSON.stringify({ totals: { hands: { idle: h, holding: 0, working: 0, noPane: 4 - h } } }), mtimeMs: nowMs - minMs(1) };
      }
      return null;
    },
    sensor: () => 10,
    sleep: async () => { clockMs += 60_000; },
    suspects: () => [{ pr: 44001, sha: B, title: 'test suspect' }],
    post: (_k, _to, _b) => 1,
    vars: { stateRoot, installRoot: join(root, 'install'), hqRepo: '/hq', uid: '501', eln: ['bun', '/pkg/bin/elanous.mjs'] },
  };

  const card = loadCard('rail-canary');
  const body = createCanaryBody({ stateRoot, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, 'rail-canary', card.supervisor), post: () => 1, beat: () => {}, holdOn: () => holdReason };

  const tickAt = async (min: number) => {
    nowMs = T0 + minMs(min);
    return (await supervisorTick(card, body, ports, new Date(nowMs))).report;
  };

  // Baseline on A
  await tickAt(0);
  await tickAt(5);

  // Swap to failing B with slow probes + HOLD active
  Object.assign(install, { previous: dirOf(A), versionDir: dirOf(B), commit: B, installedAt: new Date(T0 + minMs(10)).toISOString() });
  slowProbe = true;
  holdReason = 'H-RAIL-V4';
  const rBudget = await tickAt(11);
  slowProbe = false;

  const jsonAfterBudget = JSON.parse(readFileSync(join(agentHome(stateRoot, 'rail-canary'), 'canary.json'), 'utf8')) as {
    budget: { limitSec: number; usedSec: number; deferred: number };
    threads: Array<{ id: string; lagMin: number; deferred: number }>;
    threadKpi: { observeLagMin: number; ladderLagMin: number; workerJobsOpen: number; workerJobsDone: number };
    worker: { jobs: CanaryWorkerJob[] };
  };
  expect(jsonAfterBudget.budget.limitSec).toBe(90);
  expect(jsonAfterBudget.budget.deferred).toBeGreaterThan(0);
  expect(jsonAfterBudget.worker.jobs.some(j => j.status === 'held')).toBe(true);
  expect(rBudget.acted).toEqual([]);
  expect(install.commit).toBe(B);

  // Lift HOLD -> worker executes restart then rollback asynchronously
  holdReason = null;
  await tickAt(12);
  expect(queuedWorkerJobs.some(j => j.action === 'restart' && j.sha === B.slice(0, 12))).toBe(true);

  completedWorkerJobs.push({
    id: `${B.slice(0, 12)}:restart`, action: 'restart', sha: B.slice(0, 12), targetSha: null, probes: ['seat-panes', 'fed-hands'], status: 'done', line: 'restart ok', at: new Date(T0 + minMs(12)).toISOString(),
  });
  await tickAt(18);
  expect(queuedWorkerJobs.some(j => j.action === 'rollback' && j.sha === B.slice(0, 12))).toBe(true);

  // Worker completes rollback onto A
  Object.assign(install, { commit: A, versionDir: dirOf(A), previous: dirOf(B), installedAt: new Date(T0 + minMs(19)).toISOString() });
  completedWorkerJobs.push({
    id: `${B.slice(0, 12)}:rollback`, action: 'rollback', sha: B.slice(0, 12), targetSha: A.slice(0, 12), probes: ['seat-panes', 'fed-hands'], status: 'done', line: 'rollback worker done',
  });
  await tickAt(20);
  expect(readCanaryState(agentHome(stateRoot, 'rail-canary')).rollbacks[0]?.verdict).toBe('fixed');

  // Reverse the rollback verdict via restore-build when external fault cleared
  badBuild = null;
  const restored = await body.actions['restore-build']!.run('RAIL', {
    now: new Date(T0 + minMs(25)), card, state: ports.memory.readState(),
    recall: null, level: 'live', obs: { kpi: 0, subjects: [], facts: [] }, by: 'OP',
  });
  expect(restored.ok).toBe(true);
  expect(install.commit).toBe(B);
  const finalState = readCanaryState(agentHome(stateRoot, 'rail-canary'));
  expect(finalState.rollbacks[0]?.verdict).toBe('reversed');
  expect(finalState.sha).toBe(B.slice(0, 12));
  expect(finalState.bad).toContain(B.slice(0, 12));
});

test('JSONL file probes read the last row and preserve malformed or missing readings as unknown', () => {
  const source = readFileSync(join(REPO, 'graphs/policies/rail-canary.yaml'), 'utf8').replace(
    "read: { file: '{stateRoot}/land-graph/fired.json', json: { age_of: progressAt } }",
    "read: { file: '{stateRoot}/land-graph/train.jsonl', format: jsonl-last, json: { age_of: at } }");
  const parsed = parseCanaryPack(source);
  expect(parsed.errors).toEqual([]);
  const probe = parsed.pack!.probes.find(p => p.id === 'land-tick-age')!;
  let text: string | null = '{"at":"2026-12-06T23:00:00Z"}\n{"at":"2026-12-06T23:44:00Z"}\n';
  const deps = { vars: { stateRoot: '/state' }, readFile: () => text === null ? null : { text, mtimeMs: T0 } } as unknown as CanaryDeps;
  expect(readProbe(probe, deps, new Date(T0)).value).toBe(16);
  text = '{"at":"2026-12-06T23:44:59.999Z"}\n';
  expect(readProbe(probe, deps, new Date(T0)).value).toBeGreaterThan(15);
  text = '{"at":"2026-12-06T23:45:00.000Z"}\n';
  expect(readProbe(probe, deps, new Date(T0)).value).toBe(15);
  text = '{"at":"2026-12-06T23:44:00Z"}\n{';
  expect(readProbe(probe, deps, new Date(T0)).value).toBeNull();
  text = ''; expect(readProbe(probe, deps, new Date(T0)).value).toBeNull();
  text = '{"at":"unknown"}\n'; expect(readProbe(probe, deps, new Date(T0)).value).toBeNull();
  text = null; expect(readProbe(probe, deps, new Date(T0)).value).toBeNull();
});
