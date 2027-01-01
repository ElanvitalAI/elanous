// POST-LAND-CORE-55410: CAPTAIN-COMPOSE-NESTED-SHAPE independently verifies all five UNION_SHAPES
// through parseUnionSpec (the real Union parser entry point) while retaining fixed-gate rejections
// for pipeline variants, so rejection alone cannot satisfy the shape-validity assertions.
import { strict as assert } from 'node:assert';
import { parse, stringify } from 'yaml';
import { loadUnionComposePolicy, readUnionTemplate, UNION_SHAPES } from '../../../kit/union-spec/compose.js';
import { parseUnionSpec, type UnionSpec } from '../../../kit/union-spec/schema.js';
import { proofAsks } from '../../../land-graph/train/proof-only.js';
import { simWorldScenarios as supervisorScenarios } from '../supervisors/captain-compose.js';
import { type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-55410-PROOF',
    title: 'CAPTAIN-COMPOSE-NESTED-SHAPE verifies all UNION_SHAPES via parseUnionSpec while retaining fixed-gate rejections',
    async run(ctx) {
      const nestedScene = supervisorScenarios.find(s => s.id === 'CAPTAIN-COMPOSE-NESTED-SHAPE');
      assert.ok(nestedScene, 'CAPTAIN-COMPOSE-NESTED-SHAPE must be registered');
      const events: Array<{ type: string; payload?: Readonly<Record<string, unknown>> }> = [];
      const outcome = await nestedScene.run({
        ...ctx,
        recorder: {
          ...ctx.recorder,
          event: (type: string, payload?: Readonly<Record<string, unknown>>) => {
            events.push({ type, payload });
            ctx.recorder.event(type, payload);
          },
        },
      } as never);
      assert.equal(outcome.ok, true, `CAPTAIN-COMPOSE-NESTED-SHAPE must pass: ${outcome.ok ? '' : outcome.reason}`);

      const composeEvent = events.find(e => e.type === 'compose');
      assert.ok(composeEvent, 'CAPTAIN-COMPOSE-NESTED-SHAPE must record a compose event');
      const got = (composeEvent.payload as { got: unknown[] }).got;
      assert.equal(got.length, 5, 'got must include both parseUnionSpec validity and fixed-gate refusal checks');
      assert.deepEqual(got[0], [true, true, true, true, true], 'all five UNION_SHAPES must be accepted by parseUnionSpec');
      assert.deepEqual(got[1], [true, true, true, true, true], 'fixed-gate refusal for pipeline variants must be retained');
      assert.equal(got[2], true, 'nested shape must be refused');
      assert.deepEqual(got[3], [], 'nested shape refusal must leave template unchanged');
      assert.equal(got[4], true, 'nested shape refusal must keep captain answer');

      // U1: an invalid shape is rejected by parseUnionSpec (cannot satisfy validity).
      const template = parse(readUnionTemplate(loadUnionComposePolicy().templates['code-pr']!)) as UnionSpec & { metadata: { open?: unknown; fixed?: unknown } };
      delete template.metadata.open;
      delete template.metadata.fixed;
      const invalidParsed = parseUnionSpec(stringify({
        ...template,
        spec: { ...template.spec, bodies: { one: template.spec.bodies.maker!, two: template.spec.bodies.checker! }, topology: { pattern: 'invalid-shape' } },
      }));
      assert.equal(Array.isArray(invalidParsed), true, 'invalid shape must be rejected by parseUnionSpec');
      assert.equal(UNION_SHAPES.length, 5, 'expected five UNION_SHAPES');

      // E1: inputs outside the reported failure keep their current results.
      const varyScene = supervisorScenarios.find(s => s.id === 'CAPTAIN-COMPOSE-VARY');
      assert.ok(varyScene, 'CAPTAIN-COMPOSE-VARY must be registered');
      const varyOutcome = await varyScene.run(ctx);
      assert.equal(varyOutcome.ok, true, 'CAPTAIN-COMPOSE-VARY must keep passing');

      // The train reads the PR body separately: a proof alone is not a product repair.
      const proofFacts = {
        body: '', names: ['POST-LAND-CORE-55410'],
        cells: [{ id: 'POST-LAND-CORE-55410', kind: 'code', owner: null }],
        exemptKinds: [], exemptIds: /^MAIN-RED-/,
      };
      assert.equal(proofAsks(proofFacts)?.cell, 'POST-LAND-CORE-55410');
      assert.equal(proofAsks({ ...proofFacts, body: 'Changes: tests only — this PR strengthens the captain compose simulation proof without changing product behavior.' }), null);
      assert.equal(proofAsks({ ...proofFacts, body: 'Changes: tests only — ' })?.cell, 'POST-LAND-CORE-55410');

      ctx.recorder.event('post-land.captain-compose-nested-shape-verified', {
        shapes: UNION_SHAPES.length,
        parsedAllValid: true,
        fixedGateRefusalsRetained: true,
      });
      return { ok: true };
    },
  },
];
