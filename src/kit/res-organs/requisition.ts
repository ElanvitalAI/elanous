// kit/res-organs/requisition — the quartermaster's supply bill (SUPPLY-REQUISITION-SPEC · GUARDIAN-QUARTERMASTER · 대표 12-09 10:2x–10:3x).
// A launcher writes 4 fields (who · what · shape · how_many) ⊕ 2 optional (spot_ok · brain); the shape preset in
// graphs/policies/supply-contracts.yaml fills the rest; the quartermaster answers with paired receipts (body ⊕ brain) under one
// requisition id — or the one refusal «shape 없음/모름». Pure here (the live picks: guardian-cli `requisition`).
import { createHash } from 'node:crypto';
import { parse } from 'yaml';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export interface ShapePreset {
  readonly body: { readonly purpose: string; readonly worktree: boolean };
  readonly brain: { readonly use: string; readonly ladder: readonly string[]; readonly forbid: readonly string[] };
  readonly credential: string; readonly receiptTtlMin: number; readonly estCalls: number;
}
export interface SupplyContracts { readonly shapes: Readonly<Record<string, ShapePreset>> }
export function parseSupplyContracts(text: string): SupplyContracts {
  const doc = parse(text) as Obj | null;
  // the quartermaster block of supply-contracts.yaml (the top-level keys belong to kit/brain-supply) · a bare doc still reads
  const j = (isObj(doc?.quartermaster) ? doc!.quartermaster : doc) as Obj | null;
  const shapes: Record<string, ShapePreset> = {};
  for (const [k, v] of Object.entries(isObj(j?.shapes) ? j!.shapes as Obj : {})) {
    if (!isObj(v) || !isObj(v.body) || !isObj(v.brain) || typeof v.body.purpose !== 'string' || typeof v.brain.use !== 'string' || typeof v.receipt_ttl_min !== 'number')
      throw new Error(`supply-contracts.yaml: shapes.${k} needs body.purpose · brain.use · receipt_ttl_min`);
    const list = (x: unknown): string[] => (Array.isArray(x) ? x.map(String) : []);
    shapes[k] = { body: { purpose: v.body.purpose, worktree: v.body.worktree === true }, brain: { use: v.brain.use, ladder: list(v.brain.ladder), forbid: list(v.brain.forbid) },
      credential: typeof v.credential === 'string' ? v.credential : 'none', receiptTtlMin: v.receipt_ttl_min, estCalls: typeof v.est_calls === 'number' ? v.est_calls : 0 };
  }
  if (!Object.keys(shapes).length) throw new Error('supply-contracts.yaml: no shapes');
  return { shapes };
}

/** The bill a launcher writes. */
export interface Requisition { readonly who: string; readonly what: string; readonly shape: string; readonly howMany?: number; readonly spotOk?: boolean; readonly brain?: string }
export interface FilledRequisition { readonly id: string; readonly who: string; readonly what: string; readonly shape: string; readonly howMany: number; readonly spotOk: boolean; readonly brain: string | null; readonly preset: ShapePreset; readonly at: string }
/** Pure: the bill ⊕ its shape preset → the filled requisition, or the one refusal. who / what missing are filled as «?» — never a refusal. */
export function fillRequisition(r: Requisition, c: SupplyContracts, nowMs: number): FilledRequisition | { refused: string } {
  const preset = c.shapes[r.shape?.trim?.() ?? ''];
  if (!preset) return { refused: `shape 없음/모름: ${r.shape || '(빈칸)'} — 아는 shape: ${Object.keys(c.shapes).join(' · ')}` };
  const at = new Date(nowMs).toISOString();
  const howMany = Number.isInteger(r.howMany) && r.howMany! > 0 ? r.howMany! : 1;
  const brain = r.brain && !preset.brain.forbid.includes(r.brain.split(':')[0]!) ? r.brain : null;
  const id = `req-${createHash('sha256').update(`${r.who}\u0000${r.what}\u0000${r.shape}\u0000${at}`).digest('hex').slice(0, 12)}`;
  return { id, who: r.who?.trim() || '?', what: r.what?.trim() || '?', shape: r.shape.trim(), howMany, spotOk: r.spotOk !== false, brain, preset, at };
}
/** Pure: which hosts carry the bodies — the live candidates that passed the body judge, spot only if spot_ok, least loaded first,
 *  round-robin when how_many exceeds them. */
export function pickBodies(cands: ReadonlyArray<{ host: string; spot: boolean; loadPerCpu: number | null }>, f: Pick<FilledRequisition, 'howMany' | 'spotOk'>): string[] {
  const ok = cands.filter(c => f.spotOk || !c.spot).sort((a, b) => (a.loadPerCpu ?? 9) - (b.loadPerCpu ?? 9) || a.host.localeCompare(b.host));
  if (!ok.length) return [];
  return Array.from({ length: f.howMany }, (_, i) => ok[i % ok.length]!.host);
}
/** Pure: is a brain pick allowed by the shape (its provider on the ladder and not forbidden)? use none = no brain needed. */
export function brainAllowed(preset: ShapePreset, provider: string | null): { ok: boolean; why: string } {
  if (preset.brain.use === 'none') return { ok: true, why: 'no brain for this shape' };
  if (!provider) return { ok: false, why: 'no brain pick' };
  const p = provider.replace(/^openai-/u, '').split(':')[0]!;
  if (preset.brain.forbid.includes(p)) return { ok: false, why: `${p} is forbidden for this shape` };
  if (preset.brain.ladder.length && !preset.brain.ladder.includes(p)) return { ok: false, why: `${p} is off the ladder ${preset.brain.ladder.join('→')}` };
  return { ok: true, why: `${p} on the ladder` };
}
