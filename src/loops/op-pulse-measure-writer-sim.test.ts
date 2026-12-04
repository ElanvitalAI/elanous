/**
 * SCENE — OP-PULSE-MEASURE-WRITER (12-04 P0). On gcp1 HQ (load 80–90) the op-pulse measure step was killed at the
 * recipe's 120 s on every run from 02:58Z to 08:56Z. The hourly verdict row (loops/throughput-controller.jsonl) came last
 * in the chain and was lost each time: `eln fed kpi` read landed/h 0 and nothing said why.
 * Scenes (each says what a loaded or slow source does now):
 *   ① slow host — the step budget is already spent when the controller starts: the core reads (git lands · this board)
 *     still run, the verdict row is still written with the real lands count, and every skipped probe is named «(over budget)».
 *   ② the pulse is killed mid-measure — the controller ran first, so its row is on disk before the measure throws.
 *   ③ a slow measure eats the budget — the next-action planner is skipped and the pulse ledger names it (no silent stop).
 *   ④ a run that cannot measure leaves an UNMEASURED row — readers skip it (null), never read it as 0.
 * Expectations are literals (not the product's constants).
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { budgetMsOf, stepBudget } from './step-budget.js';
import { appendVerdictRow, runThroughputLive, unmeasuredVerdictRow } from './throughput-controller-live.js';
import { runPulse, type PulseExtra, type PulseProbes } from './op-pulse-run.js';
import { livePulseProbes } from './op-pulse-live.js';
import type { PulseMeasure } from './op-pulse.js';
import type { ThroughputActuators } from './throughput-controller.js';
import { kpiDropVerdict } from '../kit/kpi-drop/index.js';
import { measuredThroughput } from '../kit/stage-slots/live.js';
import { liveVerdicts } from '../kit/op-phase/live.js';

const RHYTHM = join(import.meta.dir, '../../graphs/triggers/op-pulse.rhythm.yaml');
const scratch = mkdtempSync(join(tmpdir(), 'pulse-writer-scene-'));
const savedEnv = { ELANOUS_REPO: process.env.ELANOUS_REPO, ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR };

function git(cwd: string, args: string[], date?: string): void {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(scratch, 'empty-gitconfig'),
    ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) };
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
}

beforeAll(() => {
  writeFileSync(join(scratch, 'empty-gitconfig'), '');
  const repo = join(scratch, 'repo'); mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  const recent = new Date(Date.now() - 10 * 60_000).toISOString();
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'feat(a): first landing (#101)'], recent);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'fix(b): second landing (#102)'], recent);
  git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  process.env.ELANOUS_REPO = repo;
  process.env.ELANOUS_STATE_DIR = join(scratch, 'universe');
});
afterAll(() => {
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  rmSync(scratch, { recursive: true, force: true });
});

const rowsOf = (stateRoot: string) => {
  const p = join(stateRoot, 'loops', 'throughput-controller.jsonl');
  return existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, unknown>) : [];
};

describe('step budget (graph YAML soft deadline)', () => {
  test('skips after the deadline, clamps child timeouts, slices never outlive the parent', () => {
    let t = 1_000;
    const b = stepBudget(500, () => t);
    const out: string[] = [];
    expect(b.skip('a', out)).toBe(false);
    expect(b.timeout(30_000)).toBe(500);
    const s = b.slice(200);
    t = 1_300;
    expect(s.skip('tp', out)).toBe(true);
    expect(b.skip('b', out)).toBe(false);
    t = 1_600;
    expect(b.skip('c', out)).toBe(true);
    expect(b.timeout(30_000)).toBe(1);
    expect(out).toEqual(['tp(over budget)', 'c(over budget)']);
    expect(stepBudget(null).skip('x', out)).toBe(false);
  });
  test('reads total_ms / throughput_ms from the node input; missing = unbounded', () => {
    expect(budgetMsOf({ budget: { total_ms: 70000, throughput_ms: 45000 } }, 'total_ms')).toBe(70000);
    expect(budgetMsOf({ budget: { total_ms: 70000 } }, 'throughput_ms')).toBe(null);
    expect(budgetMsOf({ rhythm: 'x.yaml' }, 'total_ms')).toBe(null);
    expect(budgetMsOf(undefined, 'total_ms')).toBe(null);
  });
  test('op-pulse.yaml declares the measure budget under the recipe hard kill', () => {
    const graph = readFileSync(join(import.meta.dir, '../../graphs/triggers/op-pulse.yaml'), 'utf8');
    expect(graph).toContain('total_ms: 70000');
    expect(graph).toContain('throughput_ms: 45000');
    expect(readFileSync(join(import.meta.dir, '../../graphs/triggers/recipes.yaml'), 'utf8')).toMatch(/trigger-pulse-measure:\n.*\n {2}timeout_ms: 120000/u);
  });
});

describe('SCENE ① slow host: the verdict row is still written', () => {
  test('budget spent before the controller starts → row with the real lands, skipped probes named, no slow source touched', async () => {
    const stateRoot = join(scratch, 'scene1-state'); const seatState = join(scratch, 'scene1-seat');
    let t = 0; const spent = stepBudget(1, () => t); t = 10;
    const cards: string[] = []; const recorded: unknown[] = [];
    const actuators: ThroughputActuators = { card: (to) => { cards.push(to); return String(cards.length); }, sentKeys: () => new Set(), record: (r) => { recorded.push(r); } };
    let poolCalls = 0; let paneCalls = 0;
    const started = Date.now();
    const out = await runThroughputLive({ stateRoot, seatState }, new Date(), 'live', { budget: spent, actuators,
      handPool: async () => { poolCalls++; await new Promise(r => setTimeout(r, 60_000)); return []; },
      panes: async () => { paneCalls++; await new Promise(r => setTimeout(r, 60_000)); return null; } });
    expect(Date.now() - started).toBeLessThan(20_000);
    expect(poolCalls).toBe(0);
    expect(paneCalls).toBe(0);
    const rows = rowsOf(stateRoot);
    expect(rows.length).toBe(1);
    expect(rows[0]!.lands).toBe(2);
    expect(typeof rows[0]!.verdict).toBe('string');
    const unmeasured = rows[0]!.unmeasured as string[];
    for (const probe of ['open-prs', 'hands', 'judges-idle', 'frozen']) expect(unmeasured).toContain(`${probe}(over budget)`);
    expect(out.block).toContain('예산 초과로 다음 박동에: situation(over budget) · hand-switch(over budget) · land-stall(over budget) · kpi-drop(over budget) · kpi-why(over budget)');
    expect(existsSync(join(seatState, 'OP', 'pulse', 'THROUGHPUT-NOW.md'))).toBe(true);
  }, 60_000);
});

describe('SCENE ① slow host: the live pulse measure returns instead of hanging', () => {
  test('spent budget → measure() resolves, optional probes named (no fetch · no hand pool · no usage · no world digest)', async () => {
    let t = 0; const spent = stepBudget(1, () => t); t = 10;
    let poolCalls = 0;
    const { measure: m } = await livePulseProbes({ budget: spent, handPool: async () => { poolCalls++; return []; } }).measure(new Date());
    expect(poolCalls).toBe(0);
    for (const probe of ['git fetch', 'hand-pool', 'budget', 'world']) expect(m.unmeasured).toContain(`${probe}(over budget)`);
    expect(m.world).toBe(null);
  }, 60_000);
});

const measure = (): PulseMeasure => ({ at: '2026-12-04T09:00:00.000Z', version: '0.4.5', landedPerH: 24, greenPerH: 12, judgeQueue: 0, judgeWaitMedianMin: null, budget: [], unmeasured: [],
  spaces: [{ space: 'TC', landedPerH: 24, greenPerH: 12, hands: 3, idleWithWork: 0, readyCells: 4, blockedCells: 0 }] });
const extra: PulseExtra = { landed3hPerH: 20, green3hPerH: null, readyBacklog: 4, openInScope: 4, demand: { newP0PerH: 0, baselineP0PerH: 1, activeRequirements: 1, readyBacklogGrowthPerH: 0 },
  gateWaitMin: null, reviewWaitMin: null, landQueue: null };

describe('SCENE ② ③ the pulse runner', () => {
  test('② killed mid-measure: the controller ran first, its row is already on disk', async () => {
    const stateRoot = join(scratch, 'scene2-state');
    const order: string[] = [];
    const p: PulseProbes = { now: () => new Date('2026-12-04T09:00:00Z'), localHour: () => 14, schedules: () => [], crownMails: () => [],
      throughput: async (now) => { order.push('throughput'); appendVerdictRow(stateRoot, { at: now.toISOString(), verdict: 'on-target', lever: 'none', lands: 21, greens: 11 }); return { block: 'tp', head: 'tp head' }; },
      measure: async () => { order.push('measure'); throw new Error('killed: timed out after 120000 ms'); } };
    await expect(runPulse(p, { rhythmPath: RHYTHM, seatState: join(scratch, 'scene2-seat'), stateRoot, window: '2026-12-04T09:00:00.000Z', stage: 'live' })).rejects.toThrow('killed');
    expect(order).toEqual(['throughput', 'measure']);
    expect(rowsOf(stateRoot).map(r => r.lands)).toEqual([21]);
  });
  test('③ a slow measure spends the budget: the planner is skipped and the pulse ledger names it', async () => {
    const stateRoot = join(scratch, 'scene3-state');
    let t = 0; const budget = stepBudget(1_000, () => t);
    let planned = 0;
    const p: PulseProbes = { now: () => new Date('2026-12-04T09:00:00Z'), localHour: () => 14, schedules: () => [], crownMails: () => [],
      throughput: async () => ({ block: '## 처리량 제어\nverdict on-target', head: 'head line' }),
      measure: async () => { t = 5_000; return { measure: measure(), extra }; },
      nextActionState: async () => { planned++; throw new Error('must not run'); } };
    const r = await runPulse(p, { rhythmPath: RHYTHM, seatState: join(scratch, 'scene3-seat'), stateRoot, window: '2026-12-04T09:00:00.000Z', stage: 'live', budget });
    expect(planned).toBe(0);
    const ledger = readFileSync(join(stateRoot, 'loops', 'op-pulse.jsonl'), 'utf8');
    expect(ledger).toContain('"skipped":["next-action(over budget)"]');
    expect(ledger).toContain('"window":"2026-12-04T09:00:00.000Z"');
    expect(readFileSync(r.tablePath, 'utf8')).toContain('예산 초과로 이번 박동 생략: next-action(over budget)');
  });
});

describe('SCENE ④ an UNMEASURED row is read as unknown, never 0', () => {
  test('kpi-drop · stage-slots · op-phase skip the null numbers', () => {
    const stateRoot = join(scratch, 'scene4-state');
    const now = Date.parse('2026-12-04T09:10:00Z');
    appendVerdictRow(stateRoot, { at: '2026-12-04T08:06:37.423Z', verdict: 'hot-file-churn', lever: 'L-HOT-LANE', lands: 5, greens: 5 });
    appendVerdictRow(stateRoot, unmeasuredVerdictRow('2026-12-04T09:06:26.228Z', 'snapshot failed: els down'));
    const row = rowsOf(stateRoot)[1]!;
    expect(row).toMatchObject({ verdict: 'unmeasured', lands: null, greens: null, unmeasured: ['snapshot failed: els down'] });
    expect(measuredThroughput(stateRoot, [], now)).toEqual({ lands: 5, greens: 5, from: 'pulse 08:06Z' });
    const v = liveVerdicts(stateRoot);
    expect(v.at(-1)).toEqual({ at: '2026-12-04T09:06:26.228Z', verdict: 'unmeasured', lands: null, greens: null });
    const drop = kpiDropVerdict(rowsOf(stateRoot) as never, { landsPerH: 20, greensPerH: 10 },
      { belowRatio: 0.5, consecutive: 2, severity: 'P1', mailPriority: 1, causeTop: 3, causeWindowMin: 60 } as never);
    expect(drop.open).toBe(false);
  });
});
