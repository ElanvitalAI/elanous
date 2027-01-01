// A promotion without any simulation success must not activate an Elan.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readElanTemplate } from '../../../loop-agent/v3/hire-checks.js';
import { loadWeavePromotePolicy, promoteWeave, weaveSignature } from '../../../loop-agent/v3/weave-promote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const weave = `apiVersion: elanous.dev/graph/v2
graph: { id: digest, version: 1.0.0, layer: flow, purpose: digest }
entry: fetch
nodes:
  - { id: fetch, type: gate }
  - { id: publish, type: gate }
edges:
  - { from: fetch, to: publish }
  - { from: publish, to: done }
terminal: [done, failed]
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-HIRE-WIZARD-GATE',
  title: 'Promotion requires simulation success',
  async run(ctx) {
    const signature = weaveSignature(weave);
    if ('error' in signature) return simWorldFailure('fixture invalid', signature.error);
    const policy = loadWeavePromotePolicy();
    const runs = Array.from({ length: policy.minSameSignatureRuns }, (_, i) => ({
      runId: `run-${i}`, graphId: signature.graphId, versionHash: signature.hash,
      outcome: 'done' as const, endedAt: `2026-12-01T00:00:${String(i).padStart(2, '0')}.000Z`,
    }));
    const templatesRoot = join(ctx.universeRoot, 'templates');
    const out = promoteWeave({ weaveYaml: weave, runs, policy, template: readElanTemplate(policy.baseTemplate),
      space: { kind: 'personal', owner: 'owner', actor: 'owner' },
      elan: { id: 'digest-keeper', title: 'Digest keeper', soul: 'Keep the digest going.' },
      draftsRoot: join(ctx.universeRoot, 'drafts'), templatesRoot, now: () => '2026-12-01T00:00:00.000Z' });
    const activatedTemplates = existsSync(join(templatesRoot, 'digest-keeper')) ? 1 : 0;
    ctx.recorder.event('hire.missing-simulation', { status: out.status, reason: out.reason, activatedTemplates });
    if (out.status !== 'refused' || activatedTemplates !== 0) {
      return simWorldFailure(`expected refused and 0 activated templates; got ${out.status} and ${activatedTemplates}`, 'promotion without simulation was applied');
    }
    if (!out.reason || /[\r\n]/u.test(out.reason)) return simWorldFailure('promotion refusal has no one-line reason', JSON.stringify(out.reason));
    return { ok: true };
  },
}];
