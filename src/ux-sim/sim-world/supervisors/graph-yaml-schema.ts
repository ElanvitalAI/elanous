import { lowerGraphV2 } from '../../../graph-v2/lower.js';
import {
  checkSchemaParserParity,
  generateSchemaSampleGraphYaml,
  loadGraphV2Schema,
  validateGraphV2AgainstSchema,
} from '../../../graph-v2/schema.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function runGraphYamlSchemaSim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const schema = loadGraphV2Schema();
  const parity = checkSchemaParserParity(schema);
  if (!parity.ok) {
    return { ok: false, reason: 'schema-parser-parity-mismatch', diff: JSON.stringify(parity.mismatches) };
  }

  const verb = schema.builtinVerbs[(seed - 1) % schema.builtinVerbs.length]!;
  const capName = schema.builtinCapabilities[(seed - 1) % schema.builtinCapabilities.length]!;
  const capLevel = schema.capLevels[(seed - 1) % schema.capLevels.length]!;

  for (const spec of [
    { id: `sim-verb-s${seed}`, layer: 'flow' as const, nodeType: verb, cap: capLevel },
    { id: `sim-cap-s${seed}`, layer: 'unit' as const, nodeType: capName, cap: capLevel },
  ]) {
    const yaml = generateSchemaSampleGraphYaml(spec, schema);
    const sRes = validateGraphV2AgainstSchema(yaml, schema);
    const lRes = lowerGraphV2(yaml, { label: spec.id });
    if (!sRes.ok || lRes.errors.length !== 0) {
      return {
        ok: false,
        reason: `valid-sample-failed:${spec.id}`,
        diff: JSON.stringify({ schemaIssues: sRes.issues, lowerErrors: lRes.errors }),
      };
    }
  }

  const badYaml = generateSchemaSampleGraphYaml(
    { id: `sim-bad-s${seed}`, layer: 'flow', nodeType: `bogus_type_${seed}` },
    schema,
  );
  const badSchema = validateGraphV2AgainstSchema(badYaml, schema);
  const badLower = lowerGraphV2(badYaml, { label: `sim-bad-s${seed}` });
  if (badSchema.ok || badLower.errors.length === 0) {
    return {
      ok: false,
      reason: 'invalid-sample-not-rejected',
      diff: JSON.stringify({ badSchema, badLowerErrors: badLower.errors }),
    };
  }

  ctx.recorder.event('sup:graph-yaml-schema', { seed, verb, capName, capLevel });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'SUP-GRAPH-YAML-SCHEMA',
    title: 'GRAPH-YAML-SCHEMA: schema/parser parity and generative validation on valid and invalid v2 graphs',
    run: runGraphYamlSchemaSim,
  },
];
