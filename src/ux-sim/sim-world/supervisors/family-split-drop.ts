// SIM-WORLD supervisors · FAMILY-SPLIT-DROP (0.4.7 P1) — unified seat-turn policy (400 · repeat 12 ·
// no forced exploration synthesis), member chat cap 24 (cap 12 forbidden), design-driven exemption for
// gpt & open-weight while keeping gemini & local tamed and provider wire guards intact.
import {
  assertNoForbiddenCap12,
  isUnmeasuredTamedFamily,
  loadFamilyToolPolicy,
  resolveUnifiedTurnPolicy,
} from '../../../llm/family-tool-policy.js';
import { getModelFamily } from '../../../models/prompts.js';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const supFamilySplitDrop: SimWorldScenario = {
  id: 'SUP-FAMILY-SPLIT-DROP',
  title: 'FAMILY-SPLIT-DROP: unified seat policy (400/repeat-12/no-exploration-cut), member chat cap 24 (cap 12 forbidden), design-driven exemption for gpt/open-weight, gemini/local + provider wire guards kept',
  async run(ctx) {
    const policy = loadFamilyToolPolicy();
    const measuredFamilies = ['claude', 'codex', 'grok', 'gpt', 'open-weight', 'other'] as const;
    const unmeasuredFamilies = ['gemini', 'local'] as const;

    const seatDecisions = measuredFamilies.map((f) => resolveUnifiedTurnPolicy({ mode: 'seat', modelFamily: f }));
    const memberDecisions = measuredFamilies.map((f) => resolveUnifiedTurnPolicy({ mode: 'member-chat', modelFamily: f }));
    const unmeasuredMember = unmeasuredFamilies.map((f) => resolveUnifiedTurnPolicy({ mode: 'member-chat', modelFamily: f }));
    const cap12Lifted = resolveUnifiedTurnPolicy({ mode: 'member-chat', modelFamily: 'open-weight', requestedMaxTurns: 12 });
    const models = [
      { model: catalogRouteModelId('terra'), expectedFamily: 'gpt' },
      { model: `openrouter/${catalogRouteModelId('or-glm')}`, expectedFamily: 'open-weight' },
    ].map(({ model, expectedFamily }) => {
      const family = getModelFamily(model);
      return {
        model, expectedFamily, family,
        seat: resolveUnifiedTurnPolicy({ mode: 'seat', modelFamily: family, policy }),
        member: resolveUnifiedTurnPolicy({ mode: 'member-chat', modelFamily: family, policy }),
        memberRequestedCap12: resolveUnifiedTurnPolicy({ mode: 'member-chat', modelFamily: family, requestedMaxTurns: 12, policy }),
      };
    });

    let cap12Rejected = false;
    try {
      assertNoForbiddenCap12(12, 'sim-check', policy);
    } catch {
      cap12Rejected = true;
    }

    ctx.recorder.event('family-split-drop', {
      seatMaxTurns: policy.seatTurn.maxTurns,
      seatRepeatStop: policy.seatTurn.repeatStopThreshold,
      memberMaxTurns: policy.memberChat.maxTurns,
      cap12Rejected,
      cap12LiftedTo: cap12Lifted.maxTurns,
      providerGuards: policy.providerRequiredGuards,
      seatExplorationForcedSynthesis: policy.seatTurn.explorationForcedSynthesis,
      models,
    });

    const ok =
      policy.seatTurn.maxTurns === 400
      && policy.seatTurn.repeatStopThreshold === 12
      && policy.seatTurn.explorationForcedSynthesis === false
      && policy.memberChat.maxTurns === 24
      && cap12Rejected === true
      && cap12Lifted.maxTurns === 24
      && cap12Lifted.finalSynthesisStartTurn === 22
      && models.every(({ family, expectedFamily, seat, member, memberRequestedCap12 }) =>
        family === expectedFamily
        && seat.maxTurns === 400 && seat.repeatStopThreshold === 12 && seat.finalSynthesisStartTurn === null
        && seat.explorationExempt && seat.inspectBudgetExempt && !seat.injectFamilyDiscipline
        && member.maxTurns === 24 && member.finalSynthesisStartTurn === member.maxTurns - 2
        && member.explorationExempt && member.inspectBudgetExempt
        && memberRequestedCap12.maxTurns === 24 && memberRequestedCap12.finalSynthesisStartTurn === 22)
      && measuredFamilies.every((f) => !isUnmeasuredTamedFamily(f, policy))
      && unmeasuredFamilies.every((f) => isUnmeasuredTamedFamily(f, policy))
      && seatDecisions.every((d) => d.maxTurns === 400 && d.repeatStopThreshold === 12 && d.explorationExempt && d.inspectBudgetExempt && !d.injectFamilyDiscipline)
      && memberDecisions.every((d) => d.maxTurns === 24 && d.finalSynthesisStartTurn === 22 && d.explorationExempt && d.inspectBudgetExempt)
      && unmeasuredMember.every((d) => d.tamingRetained && !d.explorationExempt && !d.inspectBudgetExempt)
      && policy.providerRequiredGuards.includes('anthropic-tool-name')
      && policy.providerRequiredGuards.includes('gemini-wire-schema')
      && policy.providerRequiredGuards.includes('tool-name-charset');

    if (ok) return { ok: true };
    return fail('family-split-drop invariant failed', JSON.stringify({ policy, models, seatDecisions, memberDecisions, unmeasuredMember, cap12Lifted, cap12Rejected }));
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [supFamilySplitDrop];
