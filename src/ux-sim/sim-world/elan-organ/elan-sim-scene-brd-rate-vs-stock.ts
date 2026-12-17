import { join } from 'node:path';
import { loadRights } from '../../../kit/agent-rights/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { emptyAgentState, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { createRightsTurnBody, flowPolicyCard, rightsTurnSpecOf } from '../../../loop-agent/v3/rights-turn-kind.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const now = new Date('2026-12-11T11:50:00Z');
const noAction = JSON.stringify({ summary: '52 cells are ready. No action.', commands: [] });

async function tick(ctx: SimWorldScenarioContext, flow: number, breachSince: string | null) {
  const root = join(ctx.universeRoot, String(flow));
  const card = flowPolicyCard(loadCard('brd'));
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  if (breachSince) memory.writeState({ ...emptyAgentState(), kpiOk: false, lastKpi: flow, breachSince });

  // Isolate the brain turn from the independent supply pull, which can also mail DSP.
  const { pull: _pull, ...spec } = rightsTurnSpecOf('brd');
  const prompts: string[] = [];
  const effects: string[] = [];
  const mail: Array<{ to: string; body: string }> = [];
  const body = createRightsTurnBody({ stateRoot: root, card }, {
    spec: () => spec,
    table: loadRights,
    measure: key => key === 'readyToClaimPerH' ? flow : key === 'readyCells' ? 52 : null,
    boards: () => ({ current: '0.4.13', next: null }),
    readyOn: () => [{ id: 'READY-CELL-A', priority: 'P0' }],
    situation: () => '',
    tabLive: () => false,
    context: () => null,
    llm: () => ({
      async complete(_system, user) {
        prompts.push(user);
        effects.push('brain');
        return { text: noAction, model: '' };
      },
    }),
    ports: {
      record(_kind, subject) {
        effects.push(subject);
        return 'case:sim';
      },
      receipt: () => true,
      mail(to, body) {
        mail.push({ to, body });
        effects.push('mail');
        return 1;
      },
      eln() {
        effects.push('command');
        return { ok: false, out: 'Unexpected command' };
      },
    },
    post: () => 1,
  });
  const report = await tickAgent(card, body, { memory, post: () => 1, beat: () => {}, llm: null },
    now, { policies: card.policies });
  ctx.recorder.event('brd.tick', { flow, stock: 52, breachSince, kpiOk: report.kpiOk, acted: report.acted, effects, mail });
  return { report, prompts, effects, mail };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-SCENE-BRD-RATE-VS-STOCK',
  title: 'BRD rejects no action when flow is below target despite ready stock',
  async run(ctx) {
    const below = await tick(ctx, 11, '2026-12-09T17:50:00Z');
    if (below.report.kpi !== 11 || below.report.kpiOk !== false || below.report.breach !== 'ongoing'
      || below.prompts.length !== 2 || !below.prompts[0]?.includes('= 11 칸/h · 목표 ≥ 50 칸/h · 위반')
      || !below.prompts[0]?.includes('= 52 · 흐름 아님') || !below.prompts[1]?.includes('## 직전 답 거부')) {
      return { ok: false, reason: 'Initial no-action response was not rejected and retried',
        diff: JSON.stringify({ kpi: below.report.kpi, breach: below.report.breach, prompts: below.prompts }) };
    }
    if (below.report.acted.length !== 1 || below.effects.slice(0, 2).join(',') !== 'brain,brain'
      || below.effects.includes('command') || !below.effects.includes('no-action-refused ready_to_claim_per_hour')
      || below.mail.length !== 1 || below.mail[0]?.to !== 'DSP'
      || !below.mail[0]?.body.includes('[BRD · 배정 요청] READY-CELL-A 준비됨')) {
      return { ok: false, reason: 'Expected one fallback ask-dsp after the retry',
        diff: JSON.stringify({ acted: below.report.acted, effects: below.effects, mail: below.mail }) };
    }

    const met = await tick(ctx, 50, null);
    if (met.report.kpi !== 50 || met.report.kpiOk !== true || met.report.acted.length !== 0 || met.effects.length !== 0) {
      return { ok: false, reason: 'Expected zero actions at the flow target',
        diff: JSON.stringify({ kpi: met.report.kpi, acted: met.report.acted, effects: met.effects }) };
    }
    return { ok: true };
  },
}];
