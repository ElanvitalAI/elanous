// NO-AUTO-PAPER-CELLS ② — the caps of the code paths that still register board cells on their own (graphs/policies/generator-caps.yaml).
// One reader for both generators (CELLLESS-PR-AUTO-CELL · SIM-EDGE-CREATOR nightly) — the values live in the YAML, not here.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

export interface GeneratorCaps {
  readonly celllessAutoCell: { readonly perDay: number; readonly mergeSameShape: boolean };
  readonly edgeCreatorNightly: { readonly maxNewCellsPerRun: number };
}
/** YAML-FIRST: no cap number lives in TS — an unreadable / missing value reads as 0 (no new cell · fail toward fewer cells). */
const unreadable: GeneratorCaps = { celllessAutoCell: { perDay: 0, mergeSameShape: true }, edgeCreatorNightly: { maxNewCellsPerRun: 0 } };
export const generatorCapsPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'generator-caps.yaml');
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const count = (v: unknown, d: number): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : d);

export function parseGeneratorCaps(text: string): GeneratorCaps {
  const y = rec(parse(text));
  const a = rec(y.cellless_auto_cell); const e = rec(y.edge_creator_nightly); const d = unreadable;
  return {
    celllessAutoCell: { perDay: count(a.per_day, d.celllessAutoCell.perDay), mergeSameShape: a.merge_same_shape !== false },
    edgeCreatorNightly: { maxNewCellsPerRun: count(e.max_new_cells_per_run, d.edgeCreatorNightly.maxNewCellsPerRun) },
  };
}
export function loadGeneratorCaps(path = generatorCapsPath()): { caps: GeneratorCaps; source: 'yaml' | 'default'; error?: string } {
  try { return { caps: parseGeneratorCaps(readFileSync(path, 'utf8')), source: 'yaml' }; }
  catch (e) { return { caps: unreadable, source: 'default', error: e instanceof Error ? e.message : String(e) }; }
}
