// SIM-WORLD supervisors · LOOP-AGENT-PATTERNS-ADOPT (0.4.2 P1 · OP):
// Verifies end-to-end across seeds 1-5 & both engines (legacy + graph):
//   ② 4-verb proposal inbox (approve · edit · reply · ignore)
//   ③ Maker ≠ Checker enforcement (same actor / same model refused; distinct model & judge-butler accepted)
//   ④ Falsifiable hypothesis + KPI measurement window + auto-rollback overlay rm & policy restore on regression
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import {
  createEvolutionProposal,
  decideEvolutionProposal,
  fileEvolutionProposalStore,
  loadLoopAgentPatternsPolicy,
  measureActiveProposals,
  verifyEvolutionProposal,
} from '../../../loop-agent/v3/evolution-patterns.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function makeSimCard(seed: number): AgentCard {
  return {
    id: `sim-steward-${seed}`,
    name: `Sim Steward ${seed}`,
    address: `loop:sim-steward-${seed}`,
    role: 'steward',
    temperament: 'steady',
    values: ['safety'],
    subject: 'queue',
    supervisor: 'TC',
    goal: 'Maintain queue throughput',
    kpi: { name: 'lands_per_hour', unit: 'pr/h', target: 10, dir: 'at_least' },
    doneWhen: ['lands_per_hour >= 10'],
    rights: { actions: ['refresh', 'pregate'], neverAuto: ['force-push'], maxPerTick: 4, cooldownMin: 15 }, // 출처: 내부 문서 `LOOP-AGENT`
    wake: { events: ['tick'], maxWaitMin: 10 }, // 출처: 내부 문서 `LOOP-AGENT`
    heartbeatEveryMin: 30,
    voice: { perHourMax: 10, role: 'steward' },
    escalateAfterMin: 60,
    soulText: '',
    focus: '',
    startLevel: 'live',
  };
}

async function runLoopAgentPatternsAdopt(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), `sim-loop-patterns-${ctx.engine}-s${ctx.seed}-`));
  try {
    const policy = loadLoopAgentPatternsPolicy();
    const card = makeSimCard(ctx.seed);
    const mem = fileAgentMemory(root, card.id, card.supervisor);
    const store = fileEvolutionProposalStore(agentHome(root, card.id));
    mem.writePolicy({ values: { 'rights.cooldown_min': 15 }, disabled: [], focus: '' });

    const t0 = new Date(Date.UTC(2026, 11, 1, ctx.seed, 0, 0));

    // 1. Create proposal with falsifiable hypothesis
    const p1 = createEvolutionProposal(
      store,
      {
        agent: card.id,
        card,
        currentPolicy: mem.policy(),
        proposer: { actor: card.address, model: `maker-model-${ctx.seed}` },
        title: `Lower cooldown (${ctx.engine} s${ctx.seed})`,
        overlay: { key: 'rights.cooldown_min', value: 6 },
        hypothesis: {
          claim: 'Lower cooldown raises lands_per_hour by +2',
          kpi: 'lands_per_hour',
          direction: 'at_least',
          baseline: 8,
          expectedDelta: 2,
          regressionLimit: 1,
          windowMin: 60,
          minSamples: 2, // 출처: 내부 문서 `LOOP-AGENT`
        },
        now: t0,
      },
      policy,
    );
    if (!p1.ok) return fail('create-failed', p1.why);

    // 2. ② reply & edit verbs
    const rep = decideEvolutionProposal(
      store,
      mem,
      card,
      p1.proposal.id,
      { verb: 'reply', by: 'TC', replyText: 'try 8m instead of 6m' },
      t0,
      policy,
    );
    if (!rep.ok || rep.proposal.status !== 'replied') return fail('reply-verb-failed', rep);

    const ed = decideEvolutionProposal(
      store,
      mem,
      card,
      p1.proposal.id,
      { verb: 'edit', by: 'TC', overlay: { key: 'rights.cooldown_min', value: 8 } },
      t0,
      policy,
    );
    if (!ed.ok || ed.proposal.overlay.value !== 8) return fail('edit-verb-failed', ed);

    // 3. ③ maker≠checker blocks same-actor and same-model, allows judge-butler
    const selfCheck = verifyEvolutionProposal(
      store,
      p1.proposal.id,
      { checker: { actor: card.address, model: 'other-model' }, passed: true, reason: 'self', now: t0 },
      policy,
    );
    if (selfCheck.ok) return fail('self-actor-not-blocked', selfCheck);

    const sameModelCheck = verifyEvolutionProposal(
      store,
      p1.proposal.id,
      { checker: { actor: 'loop:peer', model: `maker-model-${ctx.seed}` }, passed: true, reason: 'same-model', now: t0 },
      policy,
    );
    if (sameModelCheck.ok) return fail('same-model-not-blocked', sameModelCheck);

    const butlerCheck = verifyEvolutionProposal(
      store,
      p1.proposal.id,
      { checker: { actor: 'judge-butler', role: 'judge-butler' }, passed: true, reason: 'butler-ok', now: t0 },
      policy,
    );
    if (!butlerCheck.ok) return fail('butler-check-failed', butlerCheck.why);

    // 4. ② approve activates overlay
    const app = decideEvolutionProposal(
      store,
      mem,
      card,
      p1.proposal.id,
      { verb: 'approve', by: 'TC' },
      t0,
      policy,
    );
    if (!app.ok || !app.proposal.overlayPath || !existsSync(app.proposal.overlayPath)) {
      return fail('approve-overlay-missing', app);
    }

    // 5. ④ KPI regression auto-removes overlay and restores prior policy (15)
    measureActiveProposals(store, mem, card, { lands_per_hour: 5 }, new Date(t0.getTime() + 10 * 60_000), policy);
    const rb = measureActiveProposals(store, mem, card, { lands_per_hour: 5 }, new Date(t0.getTime() + 20 * 60_000), policy);
    if (!rb.rolledBack.includes(p1.proposal.id)) return fail('auto-rollback-did-not-fire', rb);
    if (existsSync(app.proposal.overlayPath)) return fail('overlay-file-not-removed', app.proposal.overlayPath);
    if (mem.policy().values['rights.cooldown_min'] !== 15) {
      return fail('prior-policy-not-restored', mem.policy());
    }

    // 6. ② ignore verb mutes a second proposal cleanly
    const p2 = createEvolutionProposal(
      store,
      {
        agent: card.id,
        card,
        currentPolicy: mem.policy(),
        proposer: { actor: card.address, model: `maker-model-${ctx.seed}` },
        title: 'Ignore candidate',
        overlay: { key: 'voice.per_hour_max', value: 20 },
        hypothesis: {
          claim: 'Extra voice turns help',
          kpi: 'lands_per_hour',
          direction: 'at_least',
          baseline: 8,
          expectedDelta: 1,
          regressionLimit: 1,
          windowMin: 60,
          minSamples: 2, // 출처: 내부 문서 `LOOP-AGENT`
        },
        now: t0,
      },
      policy,
    );
    if (!p2.ok) return fail('create-p2-failed', p2.why);
    const ign = decideEvolutionProposal(store, mem, card, p2.proposal.id, { verb: 'ignore', by: 'TC' }, t0, policy);
    if (!ign.ok || ign.proposal.status !== 'ignored') return fail('ignore-verb-failed', ign);

    return { ok: true };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LOOP-AGENT-PATTERNS-ADOPT-LIFECYCLE',
    title: 'Loop-agent v3 proposal 4-verb inbox (approve/edit/reply/ignore), maker≠checker enforcement, and KPI-regression auto-rollback overlay rm',
    run: runLoopAgentPatternsAdopt,
  },
];
