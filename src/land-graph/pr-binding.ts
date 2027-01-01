/**
 * JUDGE-GREEN-PR-BINDING — the ONE «which merged PR counts for a cell» for both green lanes (kit · plugin-first):
 *   green-triage (src/release-loop/green-triage.ts — every live lane) and the judge butler (src/judge-butler/done-when.ts).
 * Both build a PR's binding with {@link bindingOf} from the same facts — the PR's cached title/body/branch (the butler's
 * merged-PR cache · gh pr view once per PR), its post-merge sweep rows (land-graph cell-link.jsonl), the cells' evidence
 * trail (features.sqlite events) — and split a cell's cited PRs with {@link boundPrs}. Words and bases:
 * graphs/policies/pr-binding.yaml ({@link loadPrBindingPolicy} · built-in fallback below, kept in step).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChecklistItem } from '../release-loop/checklist.js';
import { bindsCell, boardIds, ownEvidenceCite, prCellBinding, type BindingBasis, type BoardIds, type CellTrail, type OwnAuthorRole, type OwnCell, type OwnEvidencePolicy, type PrCellBinding } from './cell-link.js';

export { PR_BINDING_FALLBACK, PR_BINDING_POLICY, loadPrBindingPolicy, parsePrBindingPolicy, prBindingPolicyPath, type PrBindingPolicy } from './pr-binding-policy.js';
import { PR_BINDING_POLICY, type PrBindingPolicy } from './pr-binding-policy.js';
import { BINDING_UNKNOWN_WHY } from './binding-unknown.js';

export { BINDING_UNKNOWN_WHY } from './binding-unknown.js';

/** What a PR's binding is built from. `body` undefined = not read yet (→ binding unknown) · null = the PR has no body. */
export interface PrMetaIn { readonly title?: string; readonly body?: string | null; readonly headRef?: string | null }
export interface BindingContext {
  /** The release's cells (ids for «칸»/title/branch · `source` «PR #N» = registered from it · evidence/owner for own-evidence). */
  readonly cells: ReadonlyArray<OwnCell & { readonly source?: string; readonly body?: string; readonly contract?: ChecklistItem['contract'] }>;
  /** Cells the PR's own post-merge sweep bound it to (cell-link.jsonl · pipelineCellsByPr). */
  readonly pipeline?: (pr: number) => readonly string[];
  /** Evidence writes ⊕ the seats that held a cell (features.sqlite · every release). Absent → no own-evidence basis. */
  readonly trail?: (cellId: string) => CellTrail | undefined;
  readonly policy?: PrBindingPolicy;
}

/** BOARD-READ-ONCE: the board as {@link bindingOf} asks for it, worked out once per list of cells (it was every cell again for every PR).
 *  By the list, not the context: the judge-butler builds a context for each PR around the one list it read. */
interface BoardIndex { readonly size: number; readonly board: BoardIds;
  /** A whole run of digits in the evidence → its cells, in board order. {@link ownEvidenceCite} only ever cites a whole run. */
  readonly cites: ReadonlyMap<string, BindingContext['cells'][number][]>; readonly sources: ReadonlyMap<string, string[]>;
  /** The names the board's cells had before, asked once for each ledger snapshot (`trail`): it was every cell again for every PR
   *  (12-29: 4,258 PRs against 7,000 cells, 39 s of the judge's round). */
  former?: { readonly trail: NonNullable<BindingContext['trail']>; readonly names: FormerNames | null } }
interface FormerNames { readonly aliases: ReadonlyMap<string, string>; readonly names: ReadonlyArray<BindingContext['cells'][number] | { readonly id: string }>; readonly board: BoardIds }
const indexes = new WeakMap<BindingContext['cells'], BoardIndex>();
function indexOf(cells: BindingContext['cells']): BoardIndex {
  const kept = indexes.get(cells);
  if (kept?.size === cells.length) return kept;
  const cites = new Map<string, BindingContext['cells'][number][]>(); const sources = new Map<string, string[]>();
  const push = <T>(m: Map<string, T[]>, k: string, v: T): void => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
  for (const c of cells) {
    for (const n of new Set((c.evidence ?? '').match(/\d+/gu) ?? [])) push(cites, n, c);
    if (c.source) push(sources, c.source, c.id);
  }
  const made: BoardIndex = { size: cells.length, board: boardIds(cells), cites, sources };
  indexes.set(cells, made);
  return made;
}

/** Former name → the cell's name now, with the board that knows both. null = no cell was renamed. */
function formerNames(index: BoardIndex, cells: BindingContext['cells'], trail: BindingContext['trail']): FormerNames | null {
  if (!trail) return null;
  if (index.former?.trail === trail) return index.former.names;
  const aliases = new Map<string, string>();
  for (const cell of cells) for (const oldId of trail(cell.id)?.previousIds ?? []) aliases.set(oldId, cell.id);
  const names = [...cells, ...Array.from(aliases.keys(), id => ({ id }))];
  index.former = { trail, names: aliases.size ? { aliases, names, board: boardIds(names) } : null };
  return index.former.names;
}

/** The PR's binding to the release's cells, or null when its body was not read yet. Pure (over the context). */
export function bindingOf(pr: number, meta: PrMetaIn | null | undefined, ctx: BindingContext): PrCellBinding | null {
  if (!meta || meta.body === undefined) return null;
  const policy = ctx.policy ?? PR_BINDING_POLICY;
  const index = indexOf(ctx.cells);
  const evidence: string[] = [];
  if (policy.bases.includes('own-evidence') && ctx.trail) {
    for (const c of index.cites.get(String(pr)) ?? []) {
      const v = ownEvidenceCite(c, pr, ctx.trail(c.id), policy.ownEvidence);
      if (v.kind === 'cites') evidence.push(c.id);
    }
  }
  // Landed PR text and sweep rows are immutable. Match their original names, then
  // resolve each basis to the current ID using the same ledger snapshot as the evidence.
  const former = formerNames(index, ctx.cells, ctx.trail);
  const binding = prCellBinding({ title: meta.title ?? '', body: meta.body, headRef: meta.headRef ?? null }, former?.names ?? ctx.cells,
    [...(ctx.pipeline?.(pr) ?? []), ...(index.sources.get(`PR #${pr}`) ?? [])], evidence, former?.board ?? index.board);
  if (!former) return binding;
  const current = (ids: readonly string[]) => [...new Set(ids.map(id => former.aliases.get(id) ?? id))];
  return { ...binding, declared: current(binding.declared), title: current(binding.title),
    branch: current(binding.branch), pipeline: current(binding.pipeline) };
}

export interface BoundPrs { readonly bound: number[]; readonly notMine: string[] }
/** Split the merged PRs a cell cites: bound (judged) · not this cell's (named with the reason, never judged). Pure. */
export function boundPrs(cellId: string, prs: readonly number[], binding: (pr: number) => PrCellBinding | null, accept: readonly BindingBasis[] = PR_BINDING_POLICY.bases): BoundPrs {
  const out: { bound: number[]; notMine: string[] } = { bound: [], notMine: [] };
  for (const pr of prs) {
    const b = binding(pr);
    const v = b ? bindsCell(b, cellId, accept) : { ok: false as const, why: BINDING_UNKNOWN_WHY };
    if (v.ok) out.bound.push(pr); else out.notMine.push(`#${pr} ${v.why}`);
  }
  return out;
}

/** JUDGE-SIM-RECEIPT (대표 11-28 15:2x): a receipt named «<pr>-<head12>…» (the pregate receipt dir form · a sim world `--run-id`)
 *  belongs to PR `pr` at `head` — `pattern` is judging.yaml sim_evidence.run_id_binding («{pr}-{head12}»). Pure. */
export function receiptNameBindsPrHead(name: string, pr: number, head: string | null, pattern = '{pr}-{head12}'): boolean {
  if (!head || !/^[0-9a-f]{12,40}$/iu.test(head)) return false;
  const prefix = pattern.replaceAll('{pr}', String(pr)).replaceAll('{head12}', head.slice(0, 12).toLowerCase());
  return name === prefix || name.startsWith(`${prefix}-`);
}

/** SIM-RECEIPT-CARRY: the PR and head12 a receipt name carries («<pr>-<head12>…» per `pattern`) — null when it is not that
 *  shape. The head may differ from the landed head; whether that receipt still stands for it is the carry rule's
 *  (src/kit/smart-merge/delta.ts carryProof), never this parser's. Pure. */
export function receiptNameParts(name: string, pattern = '{pr}-{head12}'): { readonly pr: number; readonly head12: string } | null {
  const { re, order } = nameForm(pattern);
  const m = re.exec(name);
  if (!m || order.length !== 2) return null;
  const pr = Number(m[order.indexOf('pr') + 1]); const head12 = m[order.indexOf('head12') + 1]!.toLowerCase();
  return Number.isSafeInteger(pr) && pr > 0 ? { pr, head12 } : null;
}

const nameForms = new Map<string, { readonly re: RegExp; readonly order: ReadonlyArray<'pr' | 'head12'> }>();
/** A pattern is made into its regular expression once: the judge asks it of 16,000 run names for each cell (12-29). */
function nameForm(pattern: string) {
  const known = nameForms.get(pattern);
  if (known) return known;
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const parts = pattern.split(/(\{pr\}|\{head12\})/u);
  const order: Array<'pr' | 'head12'> = [];
  const re = parts.map(t => (t === '{pr}' ? (order.push('pr'), '(\\d+)') : t === '{head12}' ? (order.push('head12'), '([0-9a-f]{12})') : esc(t))).join('');
  const form = { re: new RegExp(`^${re}(?:-|$)`, 'iu'), order };
  nameForms.set(pattern, form);
  return form;
}

// ── live facts (read-only) — the same files the butler reads ────────────────────────────────────────────────────────────
/** The butler's merged-PR cache (src/judge-butler/collector.ts writes it · one gh pr view per merged PR, ever). */
export const prMetaCachePath = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'judge-butler', 'pr-meta.json');
export function readPrMetaCache(stateRoot: string): Record<string, PrMetaIn> {
  try { const p = prMetaCachePath(stateRoot); return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as Record<string, PrMetaIn> : {}; } catch { return {}; }
}
/** Live binding context for a release's cells: sweep rows ⊕ evidence trails (one ledger read) — fails open to «no facts». */
export function liveBindingContext(stateRoot: string, items: readonly ChecklistItem[], policy: PrBindingPolicy = PR_BINDING_POLICY): BindingContext {
  const sweep = require('./main-cell-link.js') as typeof import('./main-cell-link.js');
  const pipeline = (() => { try { return sweep.pipelineCellsByPr(sweep.readSweepRows(stateRoot)); } catch { return new Map<number, string[]>(); } })();
  const ids = items.filter(i => i.status === 'yellow' && /#\d{3,7}/u.test(i.evidence ?? '')).map(i => i.id);
  const trails = (() => {
    try { return (require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js')).checklistTrails(ids, stateRoot); } catch { return new Map<string, CellTrail>(); }
  })();
  return { cells: items, pipeline: pr => pipeline.get(pr) ?? [], trail: id => trails.get(id), policy };
}
