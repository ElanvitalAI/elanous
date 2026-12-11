import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { runSimWorlds } from '../kernel.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { readPulseSnapshot } from '../../../guardian-agent/world.js';
import { renderKpiTable } from '../../../guardian-agent/subagents.js';
import { cpuByCategory, evaluateCpuBudget, parsePs, sampleCpuBudget } from '../../../kit/hq-cpu-budget/index.js';

test('adding the CPU row preserves the existing guardian KPI rows', () => {
  const cpu = { agent: 'hq-cpu-budget', name: 'HQ CPU', kpi: 'hq_cpu_s_per_h{category}', value: 'fixture', ok: true, lastSpawn: '2026-12-11T00:00:00Z', why: 'measured' };
  const without = renderKpiTable([]);
  const withCpu = renderKpiTable([cpu]);
  expect(withCpu.slice(0, without.length)).toBe(without);
  expect(withCpu.slice(without.length)).toContain('HQ CPU — fixture');
});

test('parses ps headers, minute, hour and day CPU counters', () => {
  expect(parsePs('  PID  PPID TIME COMMAND\n 10 1 01:02.50 run-launch --job a\n 11 10 02:03:04 git status\n 12 1 1-02:03:04 daemon\n malformed')).toEqual([
    { pid: 10, ppid: 1, seconds: 62.5, command: 'run-launch --job a' },
    { pid: 11, ppid: 10, seconds: 7384, command: 'git status' },
    { pid: 12, ppid: 1, seconds: 93784, command: 'daemon' },
  ]);
});

test('registered CPU budget calculation scene runs for three seeds', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'cpu-budget-sim-'));
  try {
    for (const seed of [1, 2, 3]) {
      const summary = await runSimWorlds({ worldId: 'guardian', stateRoot, runId: `cpu-${seed}`, seed, engine: 'legacy', only: 'HQ-CPU-BUDGET-KPI', isolate: 'inline', expectBaseFile: null });
      expect(summary.scenarios).toHaveLength(1);
      expect(summary.scenarios[0]).toMatchObject({ actual: 'pass', expected: 'green' });
      expect(summary.ok).toBe(true);
    }
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 20_000);

test('attributes CPU deltas and git children to the owning category', () => {
  const before = [
    { pid: 10, ppid: 1, seconds: 2, command: 'run-launch' },
    { pid: 11, ppid: 10, seconds: 1, command: 'git status' },
    { pid: 12, ppid: 1, seconds: 3, command: 'unclassified' },
  ];
  const after = [
    { ...before[0]!, seconds: 5 },
    { ...before[1]!, seconds: 3 },
    { ...before[2]!, seconds: 4 },
  ];
  expect(cpuByCategory(before, after, [{ category: 'loop', pattern: 'run-launch' }], 'other')).toEqual({ loop: 5, other: 1 });
});

test('resident pulse publishes actual sampled CPU KPI into its snapshot', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'cpu-budget-pulse-'));
  const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
  const posts: string[] = [];
  try {
    const pulse = (minute: string, time: string) => {
      const now = new Date(`2026-12-11T00:${minute}:00Z`);
      const deps: PulseDeps = {
        stateRoot, now, memory, probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [],
        post: key => { posts.push(key); return posts.length; }, beat: () => {},
        heavy: () => { throw new Error('no host probe in test universe'); },
        hqCpuBudget: post => sampleCpuBudget({ stateRoot, now, post, ps: () => `PID PPID TIME COMMAND\n10 1 ${time} run-launch` }),
      };
      return runResidentPulse(deps);
    };
    pulse('00', '00:00');
    const result = pulse('01', '01:10');
    expect(result.def).toBe('agent.yaml');
    const agent = parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/loop-agents/guardian/agent.yaml'), 'utf8'));
    const declared = agent.kpis.find((row: { name: string }) => row.name === 'hq_cpu_s_per_h');
    expect(declared).toMatchObject({ consumer: 'GUARDIAN', at_most: '$policies.hq_cpu_budget_seconds_per_hour', unit: 'CPU-s/h' });
    expect(agent.policies.hq_cpu_budget_loop_runs).toBe(3600);
    expect(agent.hq_cpu_budget.rules.find((rule: { category: string }) => rule.category === 'loop_runs').owner).toBe('RUN-DOCTOR');
    expect(result.kpi.find(row => row.agent === 'hq-cpu-budget')?.kpi).toBe(`${declared.name}{category}`);
    expect(result.kpi.find(row => row.agent === 'hq-cpu-budget')?.value).toContain('hq_cpu_s_per_h{category="loop_runs"} 4200');
    expect(readPulseSnapshot(stateRoot)?.kpi.find(row => row.agent === 'hq-cpu-budget')?.value).toContain('hq_cpu_s_per_h{category="loop_runs"} 4200');
    const repeated = pulse('02', '02:20');
    expect(repeated.kpi.find(row => row.agent === 'hq-cpu-budget')?.ok).toBe(false);
    expect(posts.filter(key => key.startsWith('hq-cpu-budget:'))).toHaveLength(1);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('guardian pulse reads the configured category budget before publishing and handing off', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'cpu-budget-policy-'));
  try {
    const source = readFileSync(resolve(import.meta.dir, '../../../../graphs/loop-agents/guardian/agent.yaml'), 'utf8');
    const agentFile = join(stateRoot, 'agent.yaml');
    const memory = fileMemory(stateRoot, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const posts: string[] = [];
    const pulse = (minute: string, time: string) => {
      const now = new Date(`2026-12-11T00:${minute}:00Z`);
      const deps: PulseDeps = {
        stateRoot, now, memory, probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], beat: () => {},
        post: key => { posts.push(key); return posts.length; },
        heavy: () => { throw new Error('no host probe in test universe'); },
        hqCpuBudget: post => sampleCpuBudget({ stateRoot, now, post, agentFile, ps: () => `PID PPID TIME COMMAND\n10 1 ${time} run-launch` }),
      };
      return runResidentPulse(deps);
    };
    writeFileSync(agentFile, source.replace('hq_cpu_budget_loop_runs: 3600', 'hq_cpu_budget_loop_runs: 5000'));
    pulse('00', '00:00');
    const below = pulse('01', '01:10');
    expect(below.kpi.find(row => row.agent === 'hq-cpu-budget')?.ok).toBe(true);
    expect(posts.filter(key => key.startsWith('hq-cpu-budget:'))).toHaveLength(0);
    writeFileSync(agentFile, source);
    const above = pulse('02', '02:20');
    expect(above.kpi.find(row => row.agent === 'hq-cpu-budget')?.ok).toBe(false);
    expect(readPulseSnapshot(stateRoot)?.kpi.find(row => row.agent === 'hq-cpu-budget')?.value).toContain('hq_cpu_s_per_h{category="loop_runs"} 4200');
    expect(posts.filter(key => key.startsWith('hq-cpu-budget:'))).toHaveLength(1);
    writeFileSync(agentFile, source.replace('name: hq_cpu_s_per_h,', 'name: removed_cpu_kpi,'));
    const undeclared = pulse('03', '03:30');
    expect(undeclared.kpi.find(row => row.agent === 'hq-cpu-budget')).toMatchObject({ ok: null, why: 'sampling failed; retry next pulse' });
    expect(undeclared.kpi.find(row => row.agent === 'hq-cpu-budget')?.value).toContain('HQ CPU KPI is not declared');
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('git CPU inherits a recognized parent even when git has its own rule', () => {
  const before = [{ pid: 10, ppid: 1, seconds: 0, command: 'run-launch' }, { pid: 11, ppid: 10, seconds: 0, command: 'git status' }];
  const after = before.map(row => ({ ...row, seconds: 2 }));
  expect(cpuByCategory(before, after, [{ category: 'loop', pattern: 'run-launch' }, { category: 'git', pattern: '^git ', inherit: true }], 'other')).toEqual({ loop: 4, git: 0, other: 0 });
});

test('real policy attributes all seven categories without storing command arguments', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'cpu-budget-table-'));
  try {
    const commands = ['run-launch --token=fixture-secret', 'eln --provider sample', 'eln job status', 'self review', 'git status', 'nexus daemon', 'unknown'];
    const ps = (offset: number) => 'PID PPID TIME COMMAND\n' + commands.map((command, i) => `${i + 10} 1 00:${String(offset ? i + 1 : 0).padStart(2, '0')} ${command}`).join('\n');
    const run = (minute: string, offset: number) => sampleCpuBudget({ stateRoot, now: new Date(`2026-12-11T00:${minute}:00Z`), post: () => 1, ps: () => ps(offset) });
    run('00', 0);
    expect(readFileSync(join(stateRoot, 'loop-agents/guardian/hq-cpu-budget.json'), 'utf8')).not.toContain('fixture-secret');
    expect(run('01', 1).totals).toEqual({ review: 240, polling: 180, seat_tuis: 120, loop_runs: 60, daemons: 360, git: 300, other: 420 });
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('retries a card that the delivery port rejected', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'cpu-budget-retry-'));
  try {
    let calls = 0;
    const post = () => { calls++; return calls === 1 ? null : calls; };
    const run = (minute: string, time: string) => sampleCpuBudget({ stateRoot, now: new Date(`2026-12-11T00:${minute}:00Z`), post, ps: () => `PID PPID TIME COMMAND\n10 1 ${time} run-launch` });
    run('00', '00:00');
    run('01', '01:10');
    run('02', '02:20');
    run('03', '03:30');
    expect(calls).toBe(2);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('emits an hourly KPI and one owner card per window', () => {
  const rules = [{ category: 'loop', pattern: 'run-launch', owner: 'TEST-OWNER', budget: 200 }];
  const process = { pid: 10, ppid: 1, seconds: 0, command: 'run-launch' };
  const baseline = evaluateCpuBudget({ previous: null, at: 0, window: 'first', processes: [process], rules, other: 'other' });
  const measured = evaluateCpuBudget({ previous: baseline.state, at: 60_000, window: 'first', processes: [{ ...process, seconds: 5 }], rules, other: 'other' });
  expect(measured.totals).toEqual({ loop: 300, other: 0 });
  expect(measured.lines).toEqual(['hq_cpu_s_per_h{category="loop"} 300', 'hq_cpu_s_per_h{category="other"} 0']);
  expect(measured.cards).toEqual([{ category: 'loop', owner: 'TEST-OWNER', value: 300, budget: 200 }]);
  const again = evaluateCpuBudget({ previous: measured.state, at: 120_000, window: 'first', processes: [{ ...process, seconds: 10 }], rules, other: 'other' });
  expect(again.cards).toEqual([]);
  const next = evaluateCpuBudget({ previous: again.state, at: 180_000, window: 'next', processes: [{ ...process, seconds: 15 }], rules, other: 'other' });
  expect(next.cards).toHaveLength(1);
  const invalid = evaluateCpuBudget({ previous: next.state, at: 180_000, window: 'next', processes: [], rules, other: 'other' });
  expect(invalid.status).toBe('invalid-time');
  expect(invalid.state).toBe(next.state);
});

test('does not charge new or reused process counters', () => {
  expect(cpuByCategory([{ pid: 10, ppid: 1, seconds: 3, command: 'old' }], [
    { pid: 10, ppid: 1, seconds: 9, command: 'new' },
    { pid: 11, ppid: 1, seconds: 2, command: 'new' },
  ], [], 'other')).toEqual({ other: 0 });
});
