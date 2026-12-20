import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGraphRun } from '../../../graph-runner/runner.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, TickReport } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldFailure } from '../types.js';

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
  const runs = () => readdirSync(join(root, 'graph-runs', 'verb-watch')).filter(name => name.endsWith('.json'));
  const receipt = (report: TickReport) => {
    const watch = report.verbWatch;
    if (!watch?.ok) throw new Error(JSON.stringify(watch ?? 'missing verb-watch'));
    const child = readGraphRun('verb-watch', watch.runId, root);
    const raw = child.nodes[0].output;
    if (typeof raw !== 'string') throw new Error('missing watch output');
    const output = JSON.parse(raw);
    if (child.runId !== watch.runId || child.graphId !== watch.graphId || child.status !== watch.outcome ||
        output.result.met !== watch.met || output.outcome !== watch.outcome) throw new Error('wrong verb-watch receipt');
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

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VERB-WATCH-LIVE-CALLER',
  title: 'Live supervisor ticks record distinct verb-watch outcomes and skip shadow ticks',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'verb-watch-scene-'));
    try {
      const result = await exerciseWatch(root);
      const { green, red, shadow, exact } = result;
      ctx.recorder.event('verb-watch-live-caller', result);
      return green.met && green.outcome === 'done' && !red.met && red.outcome === 'failed' && shadow && exact
        ? { ok: true }
        : simWorldFailure(JSON.stringify(result), 'verb-watch live caller met/unmet');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
