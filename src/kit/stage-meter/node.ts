// TC STAGE METER — the cmd node of graphs/triggers/stage-meter.yaml (recipe stage-meter-node · operations: measure, situation).
// 대표 12-21 08:2x «병목 의사는 필요 없다 · TC 가 흡수»: the bottleneck doctor's prescription body retires; its measurement stays as
// TC's gauge (decision BD-MERGE-INTO-TC 12-19 «진단 = TC 감지 멤버 · 처방·사다리 = TC 하나»). One writer of the stage numbers:
// <stateRoot>/stage-meter/observations.jsonl (one row per tick: at · metrics · throughputAt · probes) ⊕ last-tick.json.
// Readers (capacity council · stage jam · terrain · OP organ view · pipeline council) read this file, never the doctor's.
// Measure = kit/bottleneck-doctor observe() with followUps:false (no doctor state lock · no Rx). No shadow mode.
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { acquireTickLock } from '../tick-lock/index.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { loadDoctor, observe, type Config, type ObserveIo } from '../bottleneck-doctor/live.js';
import type { Facts } from '../bottleneck-doctor/index.js';

import { situationDir } from '../liaison/live.js';
import { liveOutput } from '../stage-capacity/output.js';
import { stageMeterHome, stageMeterLogPath } from './paths.js';
export { STAGE_METER_LOG, stageMeterHome, stageMeterLogPath } from './paths.js';

export interface MeterRow { at: string; metrics: Facts['metrics']; throughputAt: string | null; probes?: Facts['probes'] }

type Observe = (root: string, now: number, config: Config, io: ObserveIo) => Promise<Facts>;

/** Measure once and append one row · the last-tick stamp is replaced atomically. */
export async function meterOnce(root: string, now: number, io: { observe: Observe; output?: ObserveIo['output'] } = { observe, output: liveOutput }, config: Config = loadDoctor()): Promise<MeterRow> {
  const home = stageMeterHome(root);
  mkdirSync(home, { recursive: true });
  const lock = acquireTickLock(home, new Date(now), { fileName: 'measure.lock', staleMs: Infinity });
  if (lock.held) throw new Error('Stage meter observation is already running');
  const pendingPath = join(home, 'observation-pending.json');
  const atomic = (path: string, value: unknown) => {
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(value) + '\n');
    renameSync(tmp, path);
  };
  const failure = (pending: { id: string; at: string }) => {
    let log = '';
    try { log = readFileSync(stageMeterLogPath(root), 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    const rows = log.split('\n').filter(Boolean).map(line => JSON.parse(line) as { tick_id?: string });
    if (!rows.some(row => row.tick_id === pending.id)) appendFileSync(stageMeterLogPath(root), JSON.stringify({
      at: pending.at, tick_id: pending.id, event: 'observation-failure', outcome: 'unmeasured', cause: null, metrics: null, throughputAt: null,
    }) + '\n');
  };
  try {
    let pending: { id: string; at: string } | null = null;
    try { pending = JSON.parse(readFileSync(pendingPath, 'utf8')); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    if (pending) failure(pending);
    const current = { id: randomUUID(), at: new Date(now).toISOString() };
    atomic(pendingPath, current);
    atomic(join(home, 'last-tick.json'), { at: current.at, outcome: 'unmeasured', cause: null, degraded: 'tick-incomplete' });
    try {
      const facts = await io.observe(root, now, config, { followUps: false, ...(io.output ? { output: io.output } : {}) });
      const row: MeterRow = { at: new Date(facts.at).toISOString(), metrics: facts.metrics, throughputAt: facts.throughputAt, ...(facts.probes ? { probes: facts.probes } : {}) };
      appendFileSync(stageMeterLogPath(root), JSON.stringify({ ...row, tick_id: current.id }) + '\n');
      atomic(join(home, 'last-tick.json'), { at: row.at, metrics: Object.keys(row.metrics).length });
      atomic(pendingPath, null);
      return row;
    } catch (error) {
      failure(current);
      atomic(pendingPath, null);
      throw error;
    }
  } finally { lock.release(); }
}

/** Rewrite the situation file only when it is older than refresh_min (declared on the trigger node): BRD and other readers
 *  refuse it after 30 minutes, one write takes about 15 s, and the meter runs every 5 minutes. */
export interface SituationIo { writtenAt: (root: string) => number | null; write: (root: string, now: Date, readBudgetMs?: number) => Promise<void> }

const liveSituation: SituationIo = {
  writtenAt: root => {
    try { const at = Date.parse(JSON.parse(readFileSync(join(situationDir(root), 'situation.json'), 'utf8')).at); return Number.isFinite(at) ? at : null; } catch { return null; }
  },
  write: async (root, now, readBudgetMs) => {
    const seatState = (await import('../../loops/trigger-cli.js')).seatStateRoot();
    await (await import('../../loops/throughput-controller-live.js')).writeSituationNow({ stateRoot: root, seatState }, now, readBudgetMs);
  },
};

export function situationDue(at: number | null, now: number, refreshMin: number): boolean {
  return at === null || now - at >= refreshMin * 60_000;
}

/** SITUATION-WRITER-LOST: the retired op-pulse (12-18) was the only schedule that wrote situation.json, so BRD judged from
 *  whatever someone's hand had last refreshed. A write that leaves the file old is an error, never a quiet ok. */
export async function refreshSituation(root: string, now: number, refreshMin: number, io: SituationIo = liveSituation, readBudgetMs?: number): Promise<{ outcome: 'ok'; situation: 'fresh' | 'written' }> {
  const old = (at: number | null) => situationDue(at, now, refreshMin);
  if (!old(io.writtenAt(root))) return { outcome: 'ok', situation: 'fresh' };
  await io.write(root, new Date(now), readBudgetMs);
  if (old(io.writtenAt(root))) throw new Error('situation.json is still old after its write');
  return { outcome: 'ok', situation: 'written' };
}

interface Context { input?: { vars?: { stateRoot?: string } }; nodeInput: { operation: string; refresh_min?: number; read_budget_ms?: number } }

export async function runStageMeterNode(context: Context, io?: { observe?: Observe; situation?: Partial<SituationIo> }): Promise<{ outcome: 'ok' | 'due'; at: string; metrics: number } | { outcome: 'ok'; situation: 'fresh' | 'written' }> {
  const root = context.input?.vars?.stateRoot ?? elanousStateRoot();
  if (context.nodeInput.operation !== 'situation' && context.nodeInput.operation !== 'measure') throw new Error(`Unknown stage meter node ${context.nodeInput.operation}`);
  const refreshMin = context.nodeInput.refresh_min;
  if (typeof refreshMin !== 'number' || !Number.isFinite(refreshMin) || refreshMin <= 0) throw new Error('stage meter node requires positive refresh_min');
  if (context.nodeInput.operation === 'situation') {
    const budget = context.nodeInput.read_budget_ms;
    if (budget !== undefined && (!Number.isFinite(budget) || budget <= 0 || budget > 60_000)) throw new Error('stage meter read_budget_ms must be between 0 and 60000');
    return refreshSituation(root, Date.now(), refreshMin, { ...liveSituation, ...io?.situation }, budget);
  }
  const row = await meterOnce(root, Date.now(), io?.observe ? { observe: io.observe } : undefined);
  return { outcome: situationDue((io?.situation?.writtenAt ?? liveSituation.writtenAt)(root), Date.now(), refreshMin) ? 'due' : 'ok', at: row.at, metrics: Object.keys(row.metrics).length };
}

if (import.meta.main) {
  try {
    const path = process.env.ELANOUS_GRAPH_CONTEXT;
    if (!path) throw new Error('stage meter requires graph context');
    console.log(JSON.stringify(await runStageMeterNode(JSON.parse(readFileSync(path, 'utf8')) as Context)));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
    process.exitCode = 1;
  }
  process.exit();
}
