import { resolve } from 'node:path';
import { elanBrain, liveRouteLookup, loadBrainFamilies } from '../../../kit/elan-organ/brain.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { agentVoiceSteps, loopVoicePolicy } from '../../../loop-agent/role-llm.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-ORGAN-V0-DECLARATION',
  title: 'Live design organ resolves using existing templates and codex-only brains',
  async run(ctx) {
    const organ = loadOrgans(REPO).find((entry) => entry.name === 'elanous-design');
    if (!organ?.spec || organ.errors.length > 0) {
      return {
        ok: false,
        reason: 'elanous-design organ failed to load',
        diff: JSON.stringify(organ?.errors ?? ['missing elanous-design']),
      };
    }

    const unresolvedMembers = organ.members.filter((m) => !m.resolved);
    const unresolvedVerbs = organ.verbs.filter((v) => !v.resolved);
    if (organ.spec.level !== 'live' || unresolvedMembers.length > 0 || unresolvedVerbs.length > 0) {
      return {
        ok: false,
        reason: 'elanous-design has unresolved members/verbs or non-live level',
        diff: JSON.stringify({ level: organ.spec.level, unresolvedMembers, unresolvedVerbs }),
      };
    }

    const taskMembers = organ.spec.members.filter((m) => m.kind === 'task');
    const policy = loopVoicePolicy();
    const routes = liveRouteLookup();
    const families = loadBrainFamilies();
    const resolvedBrains: Array<{ role: string; route: string; family: string }> = [];

    for (const member of taskMembers) {
      const voice = agentVoiceSteps(member.template!, member.brain, policy);
      if (voice.steps.some((step) => step.includes('claude'))) {
        return {
          ok: false,
          reason: `task member ${member.role} retains a Claude step`,
          diff: JSON.stringify(voice),
        };
      }
      const brain = elanBrain({ member: member.brain ?? null, template: null, agent: member.template! }, policy, routes, families);
      if ('refused' in brain || brain.family !== 'codex' || brain.channel !== 'native') {
        return {
          ok: false,
          reason: `task member ${member.role} did not resolve through codex-only`,
          diff: JSON.stringify(brain),
        };
      }
      resolvedBrains.push({ role: member.role, route: brain.route, family: brain.family });
    }

    // literal expectation: three task members (planner · canvas · reviewer), each on the codex luna-default route — an
    // empty member list or another route is a failure, never a vacuous pass
    const expected = [
      { role: 'planner', route: 'luna-default', family: 'codex' },
      { role: 'canvas', route: 'luna-default', family: 'codex' },
      { role: 'reviewer', route: 'luna-default', family: 'codex' },
    ];
    if (JSON.stringify(resolvedBrains) !== JSON.stringify(expected)) {
      return { ok: false, reason: 'task members do not resolve to the expected codex routes', diff: JSON.stringify({ expected, got: resolvedBrains }) };
    }

    ctx.recorder.event('elan-organ.design-declaration', {
      organ: organ.name,
      level: organ.spec.level,
      members: organ.members.length,
      verbs: organ.verbs.length,
      resolvedBrains,
    });
    return { ok: true };
  },
}];
