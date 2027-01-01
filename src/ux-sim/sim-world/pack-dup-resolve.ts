// SIM-DUP-SCENE-DRAFT-SUPERSEDE (0.4.20) — the repair lane's machine form for «changed sim registrations have a single owner».
// S: 12-18 17:3x 79 of 142 draft rules-and-ratchets REDs (56 %) were this one ratchet — 78/79 a PR's new scene YAML registering a
//    scene id main already owns in another pack with other content. The ratchet said «keep one registration» and nothing more, so
//    every repair capsule re-derived (or guessed) which side to keep.
// Q: which of the two is the PR's, and is it a redo of the same cell (close the draft) or another cell that picked a taken id?
// A: pure, over the pack tree the ratchet already reads: the PR side = the touched registration · each side's cell = its world's
//    expect shard `greenSince` tag («<date> <CELL>» — the convention every scene shard carries) ·
//      same module on both sides          → drop-registration (the PR re-registered main's scene: delete its pack row)
//      same cell on both sides            → supersede (the PR redoes a cell main already proves: draft-supersede candidate · close list)
//      another cell (or the PR's unknown) → rename (suggested id = GOAL-<PR cell>-PROOF when the PR cell is known)
//    Policy-free: no number, no literal cell. The ratchet prints the verdict next to the old message.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { simPackCollisions, type SimPackCollision } from './pack-loader.js';

export type DupVerdict = 'drop-registration' | 'supersede' | 'rename';
export interface DupResolution {
  readonly id: string; readonly verdict: DupVerdict;
  readonly main: { readonly world: string; readonly source: string; readonly cell: string | null; readonly module: string | null };
  readonly pr: { readonly world: string; readonly source: string; readonly cell: string | null; readonly module: string | null };
  readonly suggestedId?: string;
}

const CELL = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/u;
/** «2026-12-19 CELL-ID» (or a bare CELL-ID) → CELL-ID · anything else → null. Pure. */
export function cellOfGreenSince(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const words = v.trim().split(/\s+/u);
  const w = /^\d{4}-\d{2}-\d{2}$/u.test(words[0] ?? '') ? words[1] : words[0];
  return w && CELL.test(w) ? w : null;
}

/** The cell a world's expect shard names for a scene (null = no shard · no tag). */
export function shardCell(packRoot: string, world: string, id: string): string | null {
  const exactPath = join(packRoot, 'expect', world, `${id}.json`);
  const path = existsSync(exactPath) ? exactPath : join(packRoot, 'expect', world, `${id.toLowerCase()}.json`);
  if (!existsSync(path)) return null;
  try {
    const doc = JSON.parse(readFileSync(path, 'utf8')) as { entries?: Record<string, { greenSince?: unknown }> };
    const key = `${world}/${id}`;
    const engineCells = [`${key}@legacy`, `${key}@graph`]
      .map(entryKey => cellOfGreenSince(doc.entries?.[entryKey]?.greenSince))
      .filter((cell): cell is string => cell !== null);
    if (engineCells.length && engineCells.every(cell => cell === engineCells[0])) return engineCells[0];
    if (engineCells.length) return null;
    return cellOfGreenSince(doc.entries?.[key]?.greenSince);
  } catch { return null; }
}

/** The module a registration points at: the auto-discovered one, or the pack row's. */
function moduleOf(side: SimPackCollision['kept'], id: string): string | null {
  if (side.module) return side.module;
  try {
    const doc = parseYaml(readFileSync(side.source, 'utf8')) as { scenarios?: Array<{ id?: unknown; module?: unknown }> } | null;
    const row = doc?.scenarios?.find(r => r?.id === id);
    return typeof row?.module === 'string' ? row.module : null;
  } catch { return null; }
}

/** Pure decision over one collision whose sides are already read. */
export function decideDup(id: string, main: DupResolution['main'], pr: DupResolution['pr']): DupResolution {
  if (main.module && main.module === pr.module) return { id, verdict: 'drop-registration', main, pr };
  if (main.cell && main.cell === pr.cell) return { id, verdict: 'supersede', main, pr };
  const suggested = pr.cell ? `GOAL-${pr.cell}-PROOF` : null;
  return { id, verdict: 'rename', main, pr, ...(suggested && suggested !== id ? { suggestedId: suggested } : {}) };
}

/** Every collision a changed registration takes part in, resolved. The PR side is the touched one (main's = the untouched one). */
export function resolveDupScenes(packRoot: string, changed?: ReadonlySet<string>): DupResolution[] {
  const resolutions = simPackCollisions(packRoot, changed).map(c => {
    const [mainSide, prSide] = c.added.touched || !c.kept.touched ? [c.kept, c.added] : [c.added, c.kept];
    const side = (s: SimPackCollision['kept']) => ({ world: s.world, source: s.source, cell: shardCell(packRoot, s.world, c.id), module: moduleOf(s, c.id) });
    return decideDup(c.id, side(mainSide), side(prSide));
  });
  // A shared implementation may be registered by two world packs as one alias when both expect shards prove the same cell.
  // Keep the stricter verdict for same-world duplicates and same-module registrations that represent different cells.
  return resolutions.filter(r => !(r.verdict === 'drop-registration'
    && r.main.world !== r.pr.world
    && r.main.cell !== null
    && r.main.cell === r.pr.cell));
}

/** The ratchet line: the old message (readers grep «Duplicate sim scene») ⊕ the verdict and the one action it implies. */
export function formatDupResolution(r: DupResolution): string {
  const head = `Duplicate sim scene ${r.id} in ${r.main.source} and ${r.pr.source}; keep one registration`;
  if (r.verdict === 'drop-registration') return `${head} → drop-registration: both register ${r.main.module} — delete the row in ${r.pr.source}`;
  if (r.verdict === 'supersede') return `${head} → supersede: cell ${r.main.cell} is already registered on main (${r.main.world}/${r.id}) — this PR is a draft-supersede candidate (close list)`;
  return `${head} → rename: main's ${r.main.world}/${r.id} belongs to ${r.main.cell ?? 'an untagged scene'}, this PR's to ${r.pr.cell ?? 'an untagged scene'} — rename the PR's id${r.suggestedId ? ` to ${r.suggestedId}` : ''}`;
}
