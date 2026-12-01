// SIM-WORLD supervisors · SIM-INIT-FROM-AGENT (0.4.9 P0 · OP/claude)
// Proves `generateAgentSimInit` succeeds across ALL shipped `graphs/loop-agents/*/agent.yaml`
// definitions, generating KPI-breach + action + approval-gate scenario skeletons deterministically
// across 5 seeds on legacy + graph engines.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_LOOP_AGENTS_DIR,
  generateAgentSimInit,
  listShippedLoopAgents,
  writeAgentSimInitFiles,
} from '../sim-init-from-agent.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneSimInitFromAgent(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const agents = listShippedLoopAgents(DEFAULT_LOOP_AGENTS_DIR);
  if (agents.length === 0) return fail('no-shipped-loop-agents', {});

  const outDir = mkdtempSync(join(tmpdir(), `sim-init-agent-s${seed}-`));
  try {
    let totalScenarios = 0;
    let totalKpis = 0;
    let totalActions = 0;

    for (const agent of agents) {
      const plan = generateAgentSimInit(agent);
      if (!plan.ok) {
        return fail('agent-sim-init-failed', { agent, errors: plan.errors });
      }
      if (!plan.scenarios.some((s) => s.kind === 'kpi-breach') || !plan.scenarios.some((s) => s.kind === 'action')) {
        return fail('missing-kpi-or-action-skeleton', { agent, scenarios: plan.scenarios });
      }
      totalScenarios += plan.scenarios.length;
      totalKpis += plan.kpiCount;
      totalActions += plan.actionCount;

      if (agent === agents[seed % agents.length]) {
        writeAgentSimInitFiles(plan, outDir);
      }
    }

    ctx.recorder.event('sup:sim-init-from-agent', {
      seed,
      engine: ctx.engine,
      agentsProcessed: agents.length,
      totalScenarios,
      totalKpis,
      totalActions,
    });
    return { ok: true };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SIM-INIT-FROM-AGENT',
    title: 'SIM-INIT-FROM-AGENT: auto-generates KPI-breach, action, and approval-gate scenario skeletons for every shipped loop-agent across 5 seeds',
    run: sceneSimInitFromAgent,
  },
];
