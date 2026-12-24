import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGraphRun } from '../../../graph-runner/runner.js';
import { budget, withTickBudget } from '../../../kit/tick-clock/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, TickReport } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

const WATCH_UNIT = 'verb-watch';

export function watchWorld(root: string) {
  const card = loadCard('train-manager');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports = { memory, verbWatchRoot: root, post: () => null, beat: () => {} };
  const now = new Date('2026-12-20T09:00:00.000Z');
  const observation = { kpi: 1, subjects: [], facts: [] };
  const tick = async (observe: AgentBody['observe'] = () => observation) => {
    const { report } = await supervisorTick(card, { observe, plan: () => [], actions: {} }, ports, now, root);
    return report;
  };
  const runs = () => readdirSync(join(root, 'graph-runs', WATCH_UNIT)).filter(name => name.endsWith('.json'));
  const receipt = (report: TickReport) => {
    const watch = report.verbWatch;
    if (!watch?.ok) throw new Error(`expected a successful verb-watch child call, observed ${JSON.stringify(watch ?? null)}`);
    if (!existsSync(join(root, 'graph-runs', WATCH_UNIT, `${watch.runId}.json`))) throw new Error(`expected receipt ${watch.runId}.json, observed missing file`);
    const child = readGraphRun(WATCH_UNIT, watch.runId, root);
    const raw = child.nodes[0].output;
    if (typeof raw !== 'string') throw new Error(`expected a string watch output, observed ${JSON.stringify(raw ?? null)}`);
    const output = JSON.parse(raw);
    if (child.runId !== watch.runId || child.graphId !== watch.graphId || child.status !== watch.outcome ||
        output.result.met !== watch.met || output.outcome !== watch.outcome) throw new Error(`expected receipt to match watch ${JSON.stringify(watch)}, observed child=${JSON.stringify({ runId: child.runId, graphId: child.graphId, status: child.status, output })}`);
    return watch;
  };
  return { tick, memory, runs, receipt, observation };
}

export async function exerciseWatch(root: string) {
  const { tick, memory, runs, receipt } = watchWorld(root);
  const green = receipt(await tick());
  const red = receipt(await tick(() => { throw new Error('observation stalled'); }));
  memory.setLevel('shadow', 'sim', 'verify exclusion');
  const shadow = await tick();
  const files = runs();
  return { green, red, shadow: shadow.level === 'shadow' && !shadow.verbWatch,
    exact: green.runId !== red.runId && files.length === 2 && [green, red].every(w => files.includes(`${w.runId}.json`)) };
}

async function exerciseFailedAction(root: string) {
  const card = loadCard('train-manager');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports = { memory, verbWatchRoot: root, post: () => null, beat: () => {} };
  const body: AgentBody = {
    observe: () => ({ kpi: 1, subjects: [], facts: [] }),
    plan: () => [{ action: 'apply-pin', target: 'failed-pin', why: 'external pin failed' }],
    actions: { 'apply-pin': { describe: 'external pin', run: () => ({ ok: false, line: 'pin unavailable' }) } },
  };
  const { report } = await supervisorTick(card, body, ports, new Date('2026-12-20T09:00:00.000Z'), root);
  if (report.error || !report.failed.includes('apply-pin:failed-pin')) {
    throw new Error(`failed action tick expected failed=[apply-pin:failed-pin] and no tick error, observed failed=${JSON.stringify(report.failed)} error=${JSON.stringify(report.error ?? null)}`);
  }
  if (report.level !== 'live' || !report.verbWatch?.ok || report.verbWatch.met !== false ||
      report.verbWatch.outcome !== 'failed' || report.verbWatch.graphId !== WATCH_UNIT) {
    throw new Error(`failed action tick expected live verb-watch met=false outcome=failed, observed level=${report.level} watch=${JSON.stringify(report.verbWatch ?? null)}`);
  }
  const world = watchWorld(root);
  const watch = world.receipt(report);
  const files = world.runs();
  if (files.length !== 1 || files[0] !== `${watch.runId}.json`) {
    throw new Error(`failed action tick expected one child receipt ${watch.runId}.json, observed ${JSON.stringify(files)}`);
  }
  return watch;
}

async function exerciseThrownAction(root: string) {
  const card = loadCard('train-manager');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports = { memory, verbWatchRoot: root, post: () => null, beat: () => {} };
  const body: AgentBody = {
    observe: () => ({ kpi: 1, subjects: [], facts: [] }),
    plan: () => [{ action: 'apply-pin', target: 'thrown-pin', why: 'external pin threw' }],
    actions: { 'apply-pin': { describe: 'external pin', run: () => { throw new Error('pin disconnected'); } } },
  };
  const { report } = await supervisorTick(card, body, ports, new Date('2026-12-20T09:00:00.000Z'), root);
  if (report.error || !report.failed.includes('apply-pin:thrown-pin')) {
    throw new Error(`thrown action expected failed=[apply-pin:thrown-pin] and no tick error, observed failed=${JSON.stringify(report.failed)} error=${JSON.stringify(report.error ?? null)}`);
  }
  if (report.level !== 'live' || !report.verbWatch?.ok || report.verbWatch.met !== false ||
      report.verbWatch.outcome !== 'failed' || report.verbWatch.graphId !== WATCH_UNIT) {
    throw new Error(`thrown action expected live verb-watch met=false outcome=failed graph=verb-watch, observed level=${report.level} watch=${JSON.stringify(report.verbWatch ?? null)}`);
  }
  const world = watchWorld(root);
  const watch = world.receipt(report);
  const files = world.runs();
  if (files.length !== 1 || files[0] !== `${watch.runId}.json`) {
    throw new Error(`thrown action expected one child receipt ${watch.runId}.json, observed ${JSON.stringify(files)}`);
  }
  return watch;
}

async function exercisePending(root: string) {
  const { tick, runs, receipt, observation } = watchWorld(root);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let entered = false;
  const result = withTickBudget(budget('tick_wall_budget_sec', { tick_wall_budget_sec: 1 }), () => tick(async () => {
    entered = true;
    await pending;
    return observation;
  }));
  let failedWhilePending = false;
  try {
    const until = Date.now() + 5000;
    while (Date.now() < until) {
      const file = existsSync(join(root, 'graph-runs', WATCH_UNIT)) && runs()[0];
      if (file && readGraphRun(WATCH_UNIT, file.slice(0, -5), root).status === 'failed') {
        failedWhilePending = true;
        break;
      }
      await Bun.sleep(20);
    }
  } finally {
    release();
  }
  const watch = receipt(await result);
  return { entered, failedWhilePending, outcome: watch.outcome, met: watch.met, runs: runs().length };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-WATCH-LIVE-CALLER',
  title: 'Live supervisor ticks record distinct verb-watch outcomes and skip shadow ticks',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'verb-watch-scene-'));
    try {
      const result = await exerciseWatch(root);
      const { green, red, shadow, exact } = result;
      ctx.recorder.event('verb-watch-live-caller', result);
      const pending = await exercisePending(join(root, 'pending'));
      ctx.recorder.event('verb-watch-pending', pending);
      const thrownAction = await exerciseThrownAction(join(root, 'thrown-action'));
      ctx.recorder.event('verb-watch-thrown-action', thrownAction);
      const failedAction = await exerciseFailedAction(join(root, 'failed-action'));
      ctx.recorder.event('verb-watch-failed-action', failedAction);
      return green.met && green.outcome === 'done' && !red.met && red.outcome === 'failed' && shadow && exact
        && pending.entered && pending.failedWhilePending && pending.outcome === 'failed' && !pending.met && pending.runs === 1
        ? { ok: true }
        : simWorldFailure(`expected live met/done, failed unmet, shadow excluded, distinct receipts and pending unmet, observed ${JSON.stringify({ result, pending })}`, 'verb-watch live caller met/unmet including pending tick');
    } catch (error) {
      return simWorldFailure(String(error), 'verb-watch receipt and pending tick');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
