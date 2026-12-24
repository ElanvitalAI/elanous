import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { productReader } from '../ux-sim/sim-world/product-files.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from '../ux-sim/sim-world/graph/weave-human-door-apply-lint.js';
import { createSimWorldRecorder } from '../ux-sim/sim-world/recorder.js';
import { applyCanvasEdit } from './author/apply-history.js';
import { lowerGraphV2 } from './lower.js';
import {
  checkSchemaParserParity,
  generateSchemaSampleGraphYaml,
  loadGraphV2Schema,
  parseGraphV2Schema,
  validateGraphV2AgainstSchema,
} from './schema.js';

describe('GRAPH-YAML-SCHEMA (GAP row 21)', () => {
  test('loads canonical graphs/_schema/graph.v2.schema.yaml and rejects malformed schemas', () => {
    const schema = loadGraphV2Schema();
    expect(schema.apiVersion).toBe('elanous.dev/graph-schema/v2');
    expect(schema.targetApiVersion).toBe('elanous.dev/graph/v2');
    expect(schema.capLevels).toEqual(['L0', 'L1', 'L2', 'L3']);
    expect(() => parseGraphV2Schema(null)).toThrow();
    expect(() => parseGraphV2Schema({ apiVersion: 'bad' })).toThrow();
  });

  test('canonical schema carries the grow top-level word', () => {
    const schema = loadGraphV2Schema();
    expect(schema.topLevelFields.optional).toContain('grow');
    const yaml = `apiVersion: elanous.dev/graph/v2\ngraph: { id: grow-test, version: 1.0.0, layer: flow, purpose: test }\ngrow: {}\nentry: start\nnodes: [{ id: start, type: gate }]\nedges: [{ from: start, to: done }]\nterminal: [done]\n`;
    expect(validateGraphV2AgainstSchema(yaml, schema).issues.filter(issue => issue.path === 'grow')).toEqual([]);
    expect(lowerGraphV2(yaml).errors.filter(issue => issue.path.endsWith('/grow'))).toEqual([]);
  });

  test('schema == parser parity holds across runtime vocabularies and release-graph.schema.yaml superset', () => {
    const schema = loadGraphV2Schema();
    const report = checkSchemaParserParity(schema);
    expect(report.mismatches).toEqual([]);
    expect(report.ok).toBe(true);
  });

  for (const verb of loadGraphV2Schema().builtinVerbs) {
    test(`generative parity: verb ${verb} passes both schema validator and lowerGraphV2`, () => {
      const schema = loadGraphV2Schema();
      const spec = { id: `gen-verb-${verb}`, layer: 'flow' as const, nodeType: verb, cap: 'L1' };
      const yaml = generateSchemaSampleGraphYaml(spec, schema);
      const schemaRes = validateGraphV2AgainstSchema(yaml, schema);
      const lowerRes = lowerGraphV2(yaml, { label: spec.id });
      expect(schemaRes.issues).toEqual([]);
      expect(lowerRes.errors).toEqual([]);
      expect(schemaRes.ok).toBe(lowerRes.errors.length === 0);
    });
  }

  test('generative parity: valid capability, memory, and core graphs pass both schema validator and lowerGraphV2', () => {
    const schema = loadGraphV2Schema();
    const cases: Array<{ id: string; layer: 'flow' | 'unit'; nodeType: string; cap?: string }> = [
      ...schema.builtinCapabilities.map((capName) => ({
        id: `gen-cap-${capName}`,
        layer: 'unit' as const,
        nodeType: capName,
        cap: 'L2',
      })),
      ...schema.memoryActions.map((act) => ({
        id: `gen-mem-${act}`,
        layer: 'flow' as const,
        nodeType: `memory.${act}`,
        cap: 'L0',
      })),
      { id: 'gen-core-gate', layer: 'flow', nodeType: 'gate', cap: 'L0' },
      { id: 'gen-core-hitl', layer: 'flow', nodeType: 'hitl', cap: 'L1' },
      { id: 'gen-core-prompt', layer: 'flow', nodeType: 'prompt', cap: 'L2' },
    ];

    for (const spec of cases) {
      const yaml = generateSchemaSampleGraphYaml(spec, schema);
      const schemaRes = validateGraphV2AgainstSchema(yaml, schema);
      const lowerRes = lowerGraphV2(yaml, { label: spec.id });
      expect(schemaRes.issues).toEqual([]);
      expect(lowerRes.errors).toEqual([]);
      expect(schemaRes.ok).toBe(lowerRes.errors.length === 0);
    }
  });

  test('generative negative parity: invalid graphs fail both schema validator and lowerGraphV2', () => {
    const schema = loadGraphV2Schema();
    const badSamples: string[] = [
      // Wrong apiVersion
      `apiVersion: elanous.dev/graph/v99\ngraph:\n  id: bad-api\n  version: 1.0.0\n  layer: flow\n  purpose: bad\nentry: a\nnodes:\n  - id: a\n    type: gate\nedges:\n  - from: a\n    to: done\n`,
      // Invalid cap level
      `apiVersion: elanous.dev/graph/v2\ngraph:\n  id: bad-cap\n  version: 1.0.0\n  layer: flow\n  purpose: bad\ncap: L9\nentry: a\nnodes:\n  - id: a\n    type: gate\nedges:\n  - from: a\n    to: done\n`,
      // Unknown node type
      `apiVersion: elanous.dev/graph/v2\ngraph:\n  id: bad-type\n  version: 1.0.0\n  layer: flow\n  purpose: bad\nentry: a\nnodes:\n  - id: a\n    type: completely_unknown_kind\nedges:\n  - from: a\n    to: done\n`,
      // Invalid layer
      `apiVersion: elanous.dev/graph/v2\ngraph:\n  id: bad-layer\n  version: 1.0.0\n  layer: magic\n  purpose: bad\nentry: a\nnodes:\n  - id: a\n    type: gate\nedges:\n  - from: a\n    to: done\n`,
    ];

    for (const yaml of badSamples) {
      const schemaRes = validateGraphV2AgainstSchema(yaml, schema);
      const lowerRes = lowerGraphV2(yaml, { label: 'bad-sample' });
      expect(schemaRes.ok).toBe(false);
      expect(lowerRes.errors.length === 0).toBe(false);
    }
  });
});

test('apply rejects an unapproved app publish with the effect node id', () => {
  const yaml = generateSchemaSampleGraphYaml({ id: 'unchecked-publish', layer: 'flow', nodeType: 'app-publish' });
  const result = applyCanvasEdit({ baseYaml: yaml, nextYaml: yaml, by: 'test', why: 'apply event' });
  expect(result).toMatchObject({
    ok: false, error: 'checks_failed',
    issues: expect.arrayContaining([expect.objectContaining({ path: 'nodes.step_unchecked_publish', message: expect.stringContaining('human approval') })]),
  });
});

test('apply scene refuses all six unsafe paths and admits same-head landing across three seeds', async () => {
  const scenario = simWorldScenarios[0]!;
  for (const seed of [1, 2, 3]) {
    const universeRoot = mkdtempSync(join(tmpdir(), 'weave-human-door-'));
    try {
      const events: unknown[] = [];
      const world = 'graph';
      const engine = 'graph';
      const recorder = createSimWorldRecorder({ dir: universeRoot, world, scenario: scenario.id, engine, seed });
      expect(await scenario.run({
        seed, universeRoot, world, engine, scenarioId: scenario.id,
        recorder: { ...recorder, event: (_name, row) => { events.push(row); } },
        readProduct: productReader(process.cwd(), recorder, new Set()), random: () => 0.5,
        device: () => { throw new Error('No devices are registered for this scene'); },
      })).toEqual({ ok: true });
      expect(events).toHaveLength(7);
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }
}, 120_000);

// Browser ports are validated at the schema boundary as well as lowering.
test("schema rejects a default browser profile", () => {
  const source = `apiVersion: elanous.dev/graph/v2\ngraph: { id: x, version: 1.0.0, layer: flow, purpose: test }\nentry: x\nnodes: [{ id: x, type: store, browser: default }]\nedges: [{ from: x, on: outcome, map: { ok: done } }]\nterminal: [done]\n`;
  expect(validateGraphV2AgainstSchema(source).issues.map(issue => issue.path)).toContain("nodes[0].browser");
});
