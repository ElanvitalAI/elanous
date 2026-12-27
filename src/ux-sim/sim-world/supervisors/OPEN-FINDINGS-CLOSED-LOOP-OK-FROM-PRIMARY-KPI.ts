// OPEN-FINDINGS-CLOSED-LOOP-OK-FROM-PRIMARY-KPI — verifies that #57345's review finding is closed on main:
// real train-manager measurement inputs through runCoordinatorTickCli write last-tick.json with kpiOk: false
// when primary lands_per_hour < target while control hot_file_churn_refusals passes, and missing/damaged
// primary measurement inputs refuse to mark kpiOk: true (reporting flow unmeasured / null).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { createBody as createTrainManagerBody } from '../../../loop-agent/bodies/train-manager.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { SITUATION_FILE } from '../../../kit/liaison/index.js';
import { situationDir, writeSituation } from '../../../kit/liaison/live.js';
import { appendLedger, readLedger } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makePorts(stateRoot: string, now: Date): Partial<CoordinatorTickPorts> {
  return {
    stateRoot,
    now,
    agentPorts: async card => ({
      memory: fileAgentMemory(stateRoot, card.id, card.supervisor),
      llm: null,
      post: () => null,
      beat: () => {},
      close: () => {},
    }),
    loadBody: async (_id, env) => createTrainManagerBody(env, {
      readLedger: () => readLedger(stateRoot),
      listPrs: async () => [],
      policy: () => null,
      post: () => null,
    }),
    nodeRunners: () => ({}),
    replacedTab: () => null,
    inboxPass: async () => null,
    talkStore: () => null,
    flushSpeakers: async () => {},
    staleSec: () => undefined,
    mail: () => {},
    print: () => {},
    setExitCode: () => {},
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OPEN-FINDINGS-CLOSED-LOOP-OK-FROM-PRIMARY-KPI',
    title: 'Real train-manager coordinator tick writes last-tick.json with kpiOk: false when primary KPI misses',
    async run(ctx) {
      const baseMs = Date.parse('2026-12-13T10:00:00.000Z') + ((ctx.seed - 1) * 60_000);
      const now = new Date(baseMs);

      // C1: Isolated state with real train-manager measurement inputs (6 lands in the last hour < target 50,
      // 0 hot_file_churn_refusals <= 0) through the real coordinator tick write path (runCoordinatorTickCli -> runLockedTick -> last-tick.json).
      const realRoot = join(ctx.universeRoot, `real-tick-seed-${ctx.seed}`);
      for (let i = 1; i <= 6; i += 1) {
        const at = new Date(baseMs - i * 5 * 60_000).toISOString();
        appendLedger(realRoot, { pr: 40000 + ctx.seed * 100 + i, at, event: 'landed', head: `h-${ctx.seed}-${i}`, mode: 'live' });
      }
      const landsLastHour = readLedger(realRoot).filter(row =>
        row.event === 'landed' && !row.synthetic &&
        Date.parse(row.at) >= now.getTime() - 60 * 60_000 && Date.parse(row.at) <= now.getTime(),
      ).length;
      writeSituation(realRoot, {
        now: now.toISOString(),
        targets: { landsPerH: 50, greensPerH: 10 },
        landsLastHour,
        greensLastHour: 0,
        land: null,
        hands: null,
        frozen: null,
        readyCells: null,
        awaitingPregate: null,
      }, situationDir(realRoot), { resourceLedger: join(realRoot, 'empty-resource-ledger.jsonl') });

      await runCoordinatorTickCli({ id: 'train-manager' }, makePorts(realRoot, now));
      const realTickPath = join(agentHome(realRoot, 'train-manager'), 'last-tick.json');
      const realTick = JSON.parse(readFileSync(realTickPath, 'utf8')) as Record<string, unknown>;
      ctx.recorder.event('c1-real-last-tick', {
        kpi: realTick.kpi,
        kpiOk: realTick.kpiOk,
        flowKpiOk: realTick.flowKpiOk,
        controlKpiOk: realTick.controlKpiOk,
        kpiLine: realTick.kpiLine,
        controlKpiLine: realTick.controlKpiLine,
      });

      if (
        realTick.kpi !== 0 ||
        realTick.kpiOk !== false ||
        realTick.flowKpiOk !== false ||
        realTick.controlKpiOk !== true ||
        realTick.kpiLine !== 'lands_per_hour 6 /h (target ≥ 50)' ||
        !String(realTick.controlKpiLine).startsWith('hot_file_churn_refusals 0 ')
      ) {
        return simWorldFailure(
          `expected last-tick.json kpiOk=false, flowKpiOk=false, controlKpiOk=true, kpi=0, kpiLine='lands_per_hour 6 /h (target ≥ 50)'; observed ${JSON.stringify(realTick)}`,
          'real train-manager last-tick.json must record kpiOk: false from primary lands_per_hour=6 while control passes',
        );
      }

      // E1a: Missing situation.json (primary measurement input absent) — never upgrades kpiOk to true from passing control KPI;
      // marks flowKpiOk: null, kpiOk: null, and states 'flow unmeasured'.
      const missingRoot = join(ctx.universeRoot, `missing-input-seed-${ctx.seed}`);
      await runCoordinatorTickCli({ id: 'train-manager' }, makePorts(missingRoot, now));
      const missingTick = JSON.parse(readFileSync(join(agentHome(missingRoot, 'train-manager'), 'last-tick.json'), 'utf8')) as Record<string, unknown>;
      ctx.recorder.event('e1-missing-situation', {
        kpiOk: missingTick.kpiOk,
        flowKpiOk: missingTick.flowKpiOk,
        controlKpiOk: missingTick.controlKpiOk,
        kpiLine: missingTick.kpiLine,
      });
      if (
        missingTick.kpiOk !== null ||
        missingTick.flowKpiOk !== null ||
        missingTick.controlKpiOk !== true ||
        !String(missingTick.kpiLine).includes('flow unmeasured')
      ) {
        return simWorldFailure(
          `expected kpiOk=null, flowKpiOk=null, controlKpiOk=true, flow unmeasured; observed ${JSON.stringify(missingTick)}`,
          'missing primary measurement input must leave kpiOk=null with flow unmeasured reason',
        );
      }

      // E1b: Damaged situation.json (malformed JSON) — refused as unmeasured, never parsed as 0 or true.
      const damagedRoot = join(ctx.universeRoot, `damaged-input-seed-${ctx.seed}`);
      const damagedDir = situationDir(damagedRoot);
      mkdirSync(damagedDir, { recursive: true });
      writeFileSync(join(damagedDir, SITUATION_FILE), '{damaged-json');
      await runCoordinatorTickCli({ id: 'train-manager' }, makePorts(damagedRoot, now));
      const damagedTick = JSON.parse(readFileSync(join(agentHome(damagedRoot, 'train-manager'), 'last-tick.json'), 'utf8')) as Record<string, unknown>;
      ctx.recorder.event('e1-damaged-situation', {
        kpiOk: damagedTick.kpiOk,
        flowKpiOk: damagedTick.flowKpiOk,
        controlKpiOk: damagedTick.controlKpiOk,
        kpiLine: damagedTick.kpiLine,
      });
      if (
        damagedTick.kpiOk !== null ||
        damagedTick.flowKpiOk !== null ||
        damagedTick.controlKpiOk !== true ||
        !String(damagedTick.kpiLine).includes('flow unmeasured')
      ) {
        return simWorldFailure(
          `expected kpiOk=null, flowKpiOk=null, controlKpiOk=true, flow unmeasured on damaged input; observed ${JSON.stringify(damagedTick)}`,
          'damaged primary measurement input must leave kpiOk=null with flow unmeasured reason',
        );
      }

      // E1c: Missing agent card/id — refuses with its reason and writes no last-tick.json.
      const unknownAgentRoot = join(ctx.universeRoot, `missing-agent-seed-${ctx.seed}`);
      let refusedReason: string | null = null;
      try {
        await runCoordinatorTickCli({ id: 'missing-train-manager-agent' }, makePorts(unknownAgentRoot, now));
      } catch (err) {
        refusedReason = err instanceof Error ? err.message : String(err);
      }
      const wroteMissingAgentTick = existsSync(join(agentHome(unknownAgentRoot, 'missing-train-manager-agent'), 'last-tick.json'));
      ctx.recorder.event('e1-missing-agent', { refusedReason, wroteMissingAgentTick });
      if (!refusedReason || !refusedReason.includes('no v2 card') || wroteMissingAgentTick) {
        return simWorldFailure(
          `expected refusal with 'no v2 card' and no last-tick.json written; observed reason=${refusedReason}, wrote=${wroteMissingAgentTick}`,
          'missing agent must refuse with its reason and change nothing',
        );
      }

      return { ok: true };
    },
  },
];
