import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadSimWorldPack } from './pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, discoverSimWorldIds } from './world-registry.js';

// SIM-RUN-ALL-PRECHECK-DUP-87: a meta-run keeps one scenario id in two packs apart (<run>/<world>/<scn> · kernel precheck 5), so a
// shared id is no longer a run failure. What stays red is a goal contract whose sim proof names a scene that two packs register —
// the cell's proof then has two homes (12-17: HQ-MISSION-LINT-MARKER · SEATS-READ-SANITIZE re-exported from desktop into ops).
// The reserved C0 «build sim device <d>» row (BUILD-SIM-DEVICE, one per device world by design) is not a proof scene.
const REPO_ROOT = resolve(import.meta.dir, '../../..');
const GOALS = join(REPO_ROOT, 'docs', 'goals');

type Row = { id?: string; proof?: { kind?: string; ref?: string } };

describe('goal contract sim proofs have one pack', () => {
  test('no contract proof ref names a scene registered in two or more packs', () => {
    const owners = new Map<string, string[]>();
    for (const world of discoverSimWorldIds())
      for (const row of loadSimWorldPack(world, DEFAULT_SIM_WORLD_PACK_ROOT).scenarios) owners.set(row.id, [...(owners.get(row.id) ?? []), world]);
    const offenders: string[] = [];
    for (const file of readdirSync(GOALS).filter((name) => name.endsWith('.contract.yaml')).sort()) {
      let contract: Record<string, unknown> | null;
      try { contract = parseYaml(readFileSync(join(GOALS, file), 'utf8')) as Record<string, unknown> | null; } catch { continue; }
      for (const key of ['core', 'edges', 'universe']) {
        const rows = Array.isArray(contract?.[key]) ? contract![key] as Row[] : [];
        for (const row of rows) {
          if (row?.proof?.kind !== 'sim' || typeof row.proof.ref !== 'string') continue;
          const scene = row.proof.ref.split('/')[1];
          if (!scene || (row.id === 'C0' && scene === 'BUILD-SIM-DEVICE')) continue;
          const packs = owners.get(scene) ?? [];
          if (packs.length > 1) offenders.push(`${file} ${row.id} ${row.proof.ref} → ${packs.join(', ')}`);
        }
      }
    }
    expect([...new Set(offenders)]).toEqual([]);
  });
});
