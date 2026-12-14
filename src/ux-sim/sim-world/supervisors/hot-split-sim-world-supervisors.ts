// SIM-WORLD supervisors · HOT-FILE-SPLIT-SIM-WORLD-SUPERVISORS-2CF625 (0.4.13 P2 · TC) — the supervisors world monolith
// (`worlds/sim-world-supervisors.yaml`) was the fleet's hottest file: every feature appended its rows to one list. Its rows now
// live in responsibility shards `worlds/packs/supervisors/<split_prefix><part>.yaml` (loaded by `loadSimWorldPack`). The scene
// proves the split is behaviour-preserving in a test universe: the one-file layout rebuilt from monolith ⊕ split shards and
// the split layout (shard load order shuffled per seed) load to the same id → module map; every split shard is non-empty and
// references neither another split shard nor the monolith (import graph acyclic). Paths come from the scene's pack fixtures.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadSimWorldPack } from '../pack-loader.js';
import type { SimWorldPack, SimWorldPackId, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const HOT_SPLIT_SUPERVISORS_CELL = 'HOT-FILE-SPLIT-SIM-WORLD-SUPERVISORS-2CF625';
const PACK_ROOT = resolve(import.meta.dir, '../../worlds');

export interface HotSplitSupervisorsFixture {
  readonly world: SimWorldPackId;
  readonly monolith: string;
  readonly split_prefix: string;
  readonly min_split_modules: number;
}

export function loadHotSplitSupervisorsFixture(packRoot = PACK_ROOT): HotSplitSupervisorsFixture {
  const doc = parse(readFileSync(join(packRoot, 'packs/supervisors/hot-split-sim-world-supervisors.yaml'), 'utf8')) as { fixtures: HotSplitSupervisorsFixture };
  return doc.fixtures;
}

export interface HotSplitSupervisorsReceipt {
  readonly monolithRows: number;
  readonly splitModules: readonly { readonly file: string; readonly rows: number }[];
  readonly totalRows: number;
}

type Rows = SimWorldPack['scenarios'][number][];
const rowsOf = (path: string): Rows => ((parse(readFileSync(path, 'utf8')) as { scenarios?: Rows } | null)?.scenarios ?? []);
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const mapOf = (pack: SimWorldPack): Map<string, string> => new Map(pack.scenarios.map(row => [row.id, row.module]));

/** Check the split on `packRoot` inside `universeDir` (a scratch dir) · `random` shuffles the split layout's shard load order. */
export function checkSupervisorsSplit(
  packRoot: string,
  universeDir: string,
  random: () => number,
  fixture: HotSplitSupervisorsFixture = loadHotSplitSupervisorsFixture(packRoot),
): { outcome: SimWorldScenarioOutcome; receipt?: HotSplitSupervisorsReceipt } {
  const shardDir = join(packRoot, 'packs', fixture.world);
  const shardNames = readdirSync(shardDir).filter(name => name.endsWith('.yaml')).sort();
  const splitNames = shardNames.filter(name => name.startsWith(fixture.split_prefix));
  if (splitNames.length < fixture.min_split_modules) {
    return { outcome: fail('split-modules', `${splitNames.length} split shard(s) ${fixture.split_prefix}*.yaml under ${shardDir} · need ≥ ${fixture.min_split_modules}`) };
  }
  const monolithPath = join(packRoot, fixture.monolith);
  const monolithRows = rowsOf(monolithPath);
  const splitModules: { file: string; rows: number }[] = [];
  const splitRows: Rows = [];
  for (const name of splitNames) {
    const text = readFileSync(join(shardDir, name), 'utf8');
    const rows = rowsOf(join(shardDir, name));
    if (rows.length === 0) return { outcome: fail('split-empty', `${name} has no scenario rows`) };
    const body = text.split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n');
    if (body.includes(fixture.monolith) || body.includes(fixture.split_prefix)) {
      return { outcome: fail('split-cycle', `${name} references the monolith or another split shard`) };
    }
    splitModules.push({ file: name, rows: rows.length });
    splitRows.push(...rows);
  }
  const others = shardNames.filter(name => !name.startsWith(fixture.split_prefix));
  // before: the one-file layout (monolith ⊕ split rows in one list) ⊕ the other shards as they are.
  const beforeRoot = join(universeDir, 'before');
  mkdirSync(join(beforeRoot, 'packs', fixture.world), { recursive: true });
  writeFileSync(join(beforeRoot, `sim-world-${fixture.world}.yaml`), stringify({ schema: 1, world: fixture.world, scenarios: [...monolithRows, ...splitRows] }));
  for (const name of others) copyFileSync(join(shardDir, name), join(beforeRoot, 'packs', fixture.world, name));
  // after: the split layout as on disk, every shard renamed with a seed-random rank so the load order is shuffled.
  const afterRoot = join(universeDir, 'after');
  mkdirSync(join(afterRoot, 'packs', fixture.world), { recursive: true });
  copyFileSync(monolithPath, join(afterRoot, `sim-world-${fixture.world}.yaml`));
  const ranked = shardNames.map(name => ({ name, rank: random() })).sort((a, b) => a.rank - b.rank);
  ranked.forEach(({ name }, i) => copyFileSync(join(shardDir, name), join(afterRoot, 'packs', fixture.world, `${String(i).padStart(4, '0')}-${name}`)));
  let before: Map<string, string>;
  let after: Map<string, string>;
  try {
    before = mapOf(loadSimWorldPack(fixture.world, beforeRoot));
    after = mapOf(loadSimWorldPack(fixture.world, afterRoot));
  } catch (error) {
    return { outcome: fail('pack-load', error instanceof Error ? error.message : String(error)) };
  }
  const drift: string[] = [];
  for (const [id, module] of before) if (after.get(id) !== module) drift.push(`${id}: ${module} → ${after.get(id) ?? 'missing'}`);
  for (const id of after.keys()) if (!before.has(id)) drift.push(`${id}: only after`);
  if (drift.length > 0) return { outcome: fail('id-module-drift', `${drift.length} row(s) differ: ${drift.slice(0, 5).join(' · ')}`) };
  return { outcome: { ok: true }, receipt: { monolithRows: monolithRows.length, splitModules, totalRows: after.size } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: HOT_SPLIT_SUPERVISORS_CELL,
  title: 'Supervisors world monolith split into responsibility shards keeps every id → module row',
  run: async ({ universeRoot, seed, random, recorder }: SimWorldScenarioContext) => {
    const dir = join(universeRoot, `hot-split-s${seed}`);
    mkdirSync(dir, { recursive: true });
    const { outcome, receipt } = checkSupervisorsSplit(PACK_ROOT, dir, random);
    if (receipt) recorder.event('hot-split.receipt', { cell: HOT_SPLIT_SUPERVISORS_CELL, ...receipt });
    return outcome;
  },
}];
