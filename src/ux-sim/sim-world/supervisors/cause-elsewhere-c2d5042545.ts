// CAUSE-ELSEWHERE-C2D5042545 — Verifier fixture returns a valid success verdict in AGENT-PATTERNS-ONE-CONTRACT
import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { runPattern } from '../../../kit/union-spec/run.js';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import { simWorldScenarios as oneContractScenarios } from '../fleet/AGENT-PATTERNS-ONE-CONTRACT.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-C2D5042545',
    title: 'Verifier fixture returns a valid success verdict in AGENT-PATTERNS-ONE-CONTRACT',
    async run(ctx) {
      // C1 + E1: AGENT-PATTERNS-ONE-CONTRACT runs cleanly with its existing checks plus a valid verifier verdict.
      const contractResult = await oneContractScenarios[0]!.run(ctx);
      assert.deepEqual(contractResult, { ok: true });

      const yamlDoc = stringify({
        apiVersion: 'elanous/v1',
        kind: 'Union',
        metadata: { name: 'verify-verdict' },
        spec: {
          goal: 'test',
          bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
          topology: { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 },
          failure: { retry: 0 },
        },
      });
      const spec = parseUnionSpec(yamlDoc);
      assert.ok(!Array.isArray(spec));

      // Non-verdict text from the verifier must never be treated as success.
      const nonVerdict = await runPattern(spec, {
        now: () => 0,
        record() {},
        async check() { return { status: 'passed', evidence: 'exit 0' }; },
        async launch() { return { ok: true, output: 'synthetic' }; },
      });
      assert.equal(nonVerdict.endReason, 'failed');
      assert.equal(nonVerdict.detail?.status, 'not checked');
      assert.equal(nonVerdict.detail?.openChecks?.[0]?.evidence, 'the verifier gave no verdict');

      // U1: Through the shipped entry (runUnionDocument), a valid success verdict ends done.
      const shipped = await runUnionDocument(yamlDoc, {
        now: () => 0,
        record() {},
        async check() { return { status: 'passed', evidence: 'exit 0' }; },
        async launch({ task }) {
          return { ok: true, output: JSON.parse(task.prompt).role ? '{"pass":true}' : 'synthetic' };
        },
      });
      assert.equal(shipped.record.endReason, 'done');
      assert.equal(shipped.record.detail?.status, 'done');

      ctx.recorder.event('cause-elsewhere-c2d5042545', { seed: ctx.seed, status: shipped.record.detail?.status });
      return { ok: true };
    },
  },
];
