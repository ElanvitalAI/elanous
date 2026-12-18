import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { ELAN_SIM_SCENE_SCHEMA, parseElanSimScene, type ElanSimScene, type SceneExpect } from './scene.js';

export type BehaviorExpect = Omit<SceneExpect, 'kind'> & { readonly kind: SceneExpect['kind'] | 'diagnosis' };

interface BehaviorRow {
  readonly id: string;
  readonly matches: (facts: Readonly<Record<string, number | null>>) => boolean;
  readonly expect: readonly BehaviorExpect[];
}

function mapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function behaviorRowId(scene: ElanSimScene): string | undefined {
  const id = scene.world?.behavior;
  if (id === undefined) return undefined;
  if (typeof id !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(id)) throw new Error('world.behavior must be a behavior row id');
  return id;
}

export function loadBehavior(cardsRoot: string, scene: ElanSimScene): ReadonlyMap<string, BehaviorRow> {
  const file = join(cardsRoot, scene.agent, 'behavior.yaml');
  const doc: unknown = parse(readFileSync(file, 'utf8'));
  if (!mapping(doc) || doc.apiVersion !== 'elanous.dev/elan-behavior/v1' || doc.agent !== scene.agent || !Array.isArray(doc.rows) || !doc.rows.length) {
    throw new Error('behavior.yaml: elan-behavior@1, matching agent and non-empty rows required');
  }
  const rows = new Map<string, BehaviorRow>();
  for (const row of doc.rows) {
    if (!mapping(row) || typeof row.id !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(row.id) || rows.has(row.id) || !mapping(row.when) || !Object.keys(row.when).length) {
      throw new Error('behavior.yaml: each row needs a unique id and at least one condition');
    }
    const conditions = Object.entries(row.when).map(([key, bound]) => {
      if (typeof bound === 'number' && Number.isFinite(bound)) return (facts: Readonly<Record<string, number | null>>) => facts[key] === bound;
      if (mapping(bound) && Object.keys(bound).length === 1 && typeof bound.above === 'number' && Number.isFinite(bound.above)) {
        const threshold = bound.above;
        return (facts: Readonly<Record<string, number | null>>) => {
          const value = facts[key];
          return typeof value === 'number' && value > threshold;
        };
      }
      throw new Error(`behavior.yaml: ${row.id} invalid condition ${key}`);
    });
    const expected = Array.isArray(row.expect) ? row.expect : [];
    const normalized = expected.map(e => mapping(e) && e.kind === 'diagnosis' ? { ...e, kind: 'acted' } : e);
    const checked = parseElanSimScene(stringify({
      schema: ELAN_SIM_SCENE_SCHEMA, id: scene.id, agent: scene.agent, start: scene.start, expect: normalized,
    }), `behavior.yaml:${row.id}`);
    if (!checked.scene) throw new Error(checked.errors.join(' · '));
    if (checked.scene.expect.some(e => e.tick !== null)) throw new Error(`behavior.yaml:${row.id} uses a scene-specific tick`);
    rows.set(row.id, {
      id: row.id,
      matches: facts => conditions.every(check => check(facts)),
      expect: checked.scene.expect.map((e, i) => {
        const original: unknown = expected[i];
        return mapping(original) && original.kind === 'diagnosis' ? { ...e, kind: 'diagnosis' } : e;
      }),
    });
  }
  return rows;
}
