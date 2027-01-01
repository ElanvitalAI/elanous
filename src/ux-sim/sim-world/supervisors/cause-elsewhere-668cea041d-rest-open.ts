// Exercise the existing landing scene, the incident ledger and the shipped train graph.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { kpiDropIncidentIo, kpiDropOpen, syncKpiDrop } from '../../../kit/kpi-drop/live.js';
import { livePorts } from '../../../land-graph/train/live.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { coordinatorKpi } from '../../../loop-agent/v3/tick-kpi.js';
import { simWorldScenarios as landingScenes } from './land-kpi-target-from-targets.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-668CEA041D-REST-OPEN',
  title: 'Refusal KPI tier and existing landing checks',
  async run(ctx) {
    const card = parse(readFileSync(join(repo, 'graphs/loop-agents/train-manager/agent.yaml'), 'utf8'));
    const tier = card.kpis.find((k: { name: string }) => k.name === 'land_refusal_top1_cleared_1h')?.tier;
    if (tier !== 'primary') return simWorldFailure(`refusal KPI tier=${tier ?? 'missing'}; expected primary`, 'refusal KPI tier mismatch');
    const previous = await landingScenes[0]!.run(ctx);
    if (!previous.ok) return previous;
    const root = join(ctx.universeRoot, `cause-elsewhere-${ctx.engine}-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    try {
      const now = new Date();
      const io = kpiDropIncidentIo(root, 1, () => 1);
      const rows = [{ at: now.toISOString(), lands: 1, greens: 1 }, { at: now.toISOString(), lands: 1, greens: 1 }];
      const facts = { slots: null, idleHands: null };
      const opened = syncKpiDrop(root, facts, now, { targets: { landsPerH: 20, greensPerH: 10 }, rows, io, refusals: [] });
      const before = kpiDropOpen(root);
      const unknown = syncKpiDrop(root, facts, now, { targets: null, rows, io });
      const after = kpiDropOpen(root);
      if (opened !== 'opened' || !before?.open || !before.since || unknown !== 'none' || !after?.open || after.since !== before.since)
        return simWorldFailure(JSON.stringify({ opened, before, unknown, after }), 'unreadable target must preserve the already open incident');

      const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
      const ports = livePorts(policy, { stateRoot: root, seatState: root, repo: root, tools: root, ledgerFile: join(root, 'train.jsonl'), landLock: join(root, 'land.lk'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'lessons.md') });
      ports.now = () => now.getTime();
      ports.supervise!.post = () => 'fake-signal';
      ports.supervise!.act = async () => {}; // Outside action device: no real repair or messaging.
      ports.supervise!.remedy = undefined;
      ports.knobs = undefined;
      const refusalRows = Array.from({ length: 40 }, (_, i) => ({
        // source: src/ux-sim/sim-world/supervisors/land-kpi-target-from-targets.ts — two hourly windows
        at: new Date(now.getTime() - (i < 20 ? 30 : 90) * 60_000).toISOString(),
        event: 'receipt.security-repair', pr: 1000 + i, head: `head${i}`,
      }));
      writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), refusalRows.map(row => JSON.stringify(row)).join('\n') + '\n');
      const result = await runLandTrain([], ports, policy);
      const flow = coordinatorKpi('train-manager', 'TRAIN-MANAGER', root, new Date());
      if (!result.path.includes('adapt') || flow?.name !== 'land_refusal_top1_cleared_1h' || flow.value !== 0 || flow.ok !== false)
        return simWorldFailure(JSON.stringify({ status: result.status, path: result.path, flow }), 'train graph must write and expose the refusal KPI violation');
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
