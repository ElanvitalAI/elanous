// The federation adapter on THIS repo's sources (no federation.yaml in a tmp universe · pipeline.yaml optional): the mapping file
// graphs/policies/world-guide.yaml must keep resolving against today's liaison-map ⊕ decision-routing (a renamed decision kind or
// rnr domain shows up here, not in production). Owners are not asserted — they are the org's to change.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateWorldModel } from '../model.js';
import { buildFederationModel, readFederationSources } from './federation.js';

test('V5-RECEPTOR-10 the repo sources build a valid world model and every signal row names where it was read', () => {
  const root = mkdtempSync(join(tmpdir(), 'v5-receptor-repo-'));
  try {
    const { model, errors } = buildFederationModel(readFederationSources(root));
    expect(errors).toEqual([]);
    expect(model).not.toBeNull();
    expect(validateWorldModel(model)).toEqual([]);
    for (const k of ['need.resource', 'need.capacity', 'health.stall', 'pr.ready', 'evidence.ready', 'proposal.over-cap', 'result.done'])
      expect(model!.signals[k as 'need.resource'].basis).not.toMatch(/missing/);
    expect(model!.coordinator).toBe('OP');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('V5-RECEPTOR-11 the JSON Schema names the same seven signal kinds and five actor classes', () => {
  const s = JSON.parse(readFileSync(join(import.meta.dir, '../world-model.schema.json'), 'utf8')) as { properties: { signals: { required: string[] }; actors: { items: { properties: { class: { enum: string[] } } } } } };
  expect(s.properties.signals.required).toEqual(['need.resource', 'need.capacity', 'health.stall', 'pr.ready', 'evidence.ready', 'proposal.over-cap', 'result.done']);
  expect(s.properties.actors.items.properties.class.enum).toEqual(['person', 'agent', 'loop', 'service', 'elan']);
});
