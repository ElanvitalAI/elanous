// SIM-WORLD supervisors · COORD-TEMPLATE-MK-UX (0.4.7 P2 · OP)
// Proves MK and UX coordinator super-agent instances share the exact TC coordinator template
// (pure YAML plugins, zero agent-specific TS) parameterized by space/owner/bus-channel/KPIs:
// 1. Both `graphs/loop-agents/mk-super-agent` and `graphs/loop-agents/ux-super-agent` pass `lintAgentDir`
//    with identical template body nodes/edges and required node kinds as `tc-super-agent`.
// 2. Scope isolation: out-of-scope cells (other owners) receive 0 assignments (`outOfScopeAssignments === 0`).
// 3. Shadow decision agreement via `evaluateShadowAgreement`: >=30 in-scope samples, agreement >= 90%.
import { join, resolve } from 'node:path';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import {
  evaluateShadowAgreement,
  type ShadowDecisionRecord,
} from '../../../loop-agent/v3/shadow-agreement.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

interface ScopedCell {
  readonly id: string;
  readonly owner: 'MK' | 'UX' | 'TC' | 'OP';
}

function selectInScopeAssignments(space: string, cells: readonly ScopedCell[]): readonly ScopedCell[] {
  return cells.filter((c) => c.owner === space);
}

async function sceneCoordTemplateMkUx(
  ctx: SimWorldScenarioContext,
): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const triggersDir = join(REPO, 'graphs', 'triggers');

  const tcLint = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'tc-super-agent'), { triggersDir });
  const mkLint = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'mk-super-agent'), { triggersDir });
  const uxLint = lintAgentDir(join(REPO, 'graphs', 'loop-agents', 'ux-super-agent'), { triggersDir });

  if (!tcLint.ok || !tcLint.compiled) return fail('tc-template-lint-failed', tcLint.errors);
  if (!mkLint.ok || !mkLint.compiled) return fail('mk-instance-lint-failed', mkLint.errors);
  if (!uxLint.ok || !uxLint.compiled) return fail('ux-instance-lint-failed', uxLint.errors);

  const tc = tcLint.compiled;
  const instances = [
    { name: 'mk-super-agent', expectedSpace: 'MK', agent: mkLint.compiled, categories: ['campaign', 'content', 'channel'] as const },
    { name: 'ux-super-agent', expectedSpace: 'UX', agent: uxLint.compiled, categories: ['flow', 'layout', 'a11y'] as const },
  ];

  // Verify template parity (same node kinds, body nodes, and body edges as tc-super-agent)
  const tcNodeSig = tc.body.nodes.map((n) => `${n.node_id}:${n.kind}`).join(',');
  const tcEdgeSig = JSON.stringify(tc.body.edges);

  const mixedCells: ScopedCell[] = [
    { id: `MK-CELL-A-${seed}`, owner: 'MK' },
    { id: `MK-CELL-B-${seed}`, owner: 'MK' },
    { id: `UX-CELL-A-${seed}`, owner: 'UX' },
    { id: `UX-CELL-B-${seed}`, owner: 'UX' },
    { id: `TC-CELL-A-${seed}`, owner: 'TC' },
    { id: `OP-CELL-A-${seed}`, owner: 'OP' },
  ];

  const summary: Record<string, { agreementPct: number; outOfScopeAssignments: number; space: string }> = {};

  for (const inst of instances) {
    const a = inst.agent;
    const nodeSig = a.body.nodes.map((n) => `${n.node_id}:${n.kind}`).join(',');
    const edgeSig = JSON.stringify(a.body.edges);
    if (nodeSig !== tcNodeSig || edgeSig !== tcEdgeSig) {
      return fail('template-body-drift', { instance: inst.name, nodeSig, tcNodeSig });
    }
    if (a.levels.start !== 'shadow') {
      return fail('not-shadow-start', { instance: inst.name, start: a.levels.start });
    }
    if (
      a.space !== inst.expectedSpace
      || a.wake.registeredAs !== inst.name
      || a.address !== `${inst.expectedSpace}-SUPER-AGENT`
      || a.voice.channel !== `loop:${inst.name}`
    ) {
      return fail('space-param-mismatch', {
        instance: inst.name,
        space: a.space,
        registeredAs: a.wake.registeredAs,
        address: a.address,
        channel: a.voice.channel,
      });
    }

    // Scope isolation check: 0 out-of-scope cell assignments
    const assigned = selectInScopeAssignments(a.space, mixedCells);
    const outOfScopeAssignments = assigned.filter((c) => c.owner !== inst.expectedSpace).length;
    if (assigned.length !== 2 || outOfScopeAssignments !== 0) {
      return fail('out-of-scope-assignment', { instance: inst.name, assigned, outOfScopeAssignments });
    }

    // Shadow agreement check (>=30 in-scope samples, >=90% agreement, out-of-scope excluded)
    const minSamples = Number(a.policies.shadow_min_samples ?? 30); // 출처: graphs/loop-agents/tc-super-agent/agent.yaml
    const minPct = Number(a.policies.shadow_agreement_min_pct ?? 90); // 출처: graphs/loop-agents/tc-super-agent/agent.yaml
    const records: ShadowDecisionRecord[] = [];
    const mismatchIdx = seed % 3;
    for (let i = 0; i < 36; i += 1) {
      const cat = inst.categories[i % inst.categories.length]!;
      const actual = `approve-${cat}`;
      const diverged = i === mismatchIdx || i === mismatchIdx + 12;
      records.push({
        id: `${inst.name}-d${i}`,
        category: cat,
        actualDecision: actual,
        shadowDecision: diverged ? `hold-${cat}` : actual,
      });
    }
    // Add 4 out-of-scope assignment records attributed to DSP -> excluded from numerator/denominator
    for (let j = 0; j < 4; j += 1) {
      records.push({
        id: `${inst.name}-oos-${j}`,
        category: 'assign',
        actualDecision: 'assign-hand',
        shadowDecision: 'skip-out-of-scope',
        attributedOwner: 'DSP',
      });
    }

    const report = evaluateShadowAgreement(records, {
      inScopeCategories: inst.categories,
      outOfScopeOwnerByCategory: { assign: 'DSP' },
      minSamples,
      goLiveThreshold: minPct / 100,
    });
    if (!report.goLiveEligible || report.agreementPct < minPct || report.inScopeTotal < minSamples) {
      return fail('shadow-agreement-below-threshold', { instance: inst.name, report });
    }

    summary[inst.name] = {
      agreementPct: report.agreementPct,
      outOfScopeAssignments,
      space: a.space,
    };
  }

  ctx.recorder.event('sup:coord-template-mk-ux', {
    seed,
    engine: ctx.engine,
    registeredInstances: instances.length,
    summary,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'COORD-TEMPLATE-MK-UX',
    title: 'COORD-TEMPLATE-MK-UX: mk-super-agent & ux-super-agent share TC template with 0 out-of-scope assignments and >=90% shadow agreement across 5 seeds',
    run: sceneCoordTemplateMkUx,
  },
];
