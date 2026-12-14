// ELAN-SIM-FED-SWEEP — findings → one ledger row per (elan · shape) per sweep · repeats fold · new shapes become cells ·
// one folded mail to COS (정본 내부 문서 `ELAN-SIM` §12d). Pure except `appendRows` / `readRows` (the ledger file).
// No layer pages a person (대표 12-05 «웬만한 것 띄우지 말고 자생 해결» · 카드 남발 금지): the board cell is the hand-off, the
// mail is information to the one door (COS), never a card.
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ChecklistAddInput } from '../../../release-loop/checklist.js';
import { SEVERITIES, type Severity, type SweepPolicy } from './policy.js';

export const SWEEP_FINDING_SCHEMA = 'elan-sim-sweep-finding@1';
export type FindingSource = 'scene' | 'live' | 'tui' | 'replay' | 'directive';
export interface Finding {
  /** the Elan (address) the shape belongs to */
  readonly elan: string;
  /** scene-fail · tick-no-action · tui-stall-suspect … (every shape has a severity row in the policy) */
  readonly shape: string;
  /** what inside the Elan (scene id · pane · actor list · file) */
  readonly subject: string;
  readonly evidence: string;
  readonly severity: Severity;
  readonly source: FindingSource;
}
export interface FindingRow extends Finding {
  readonly schema: typeof SWEEP_FINDING_SCHEMA;
  readonly at: string;
  readonly sweep: string;
  readonly key: string;
  /** sweeps that saw this key (this one included) */
  readonly seen: number;
  readonly firstSeen: string;
  /** true = the first sweep that saw this key */
  readonly fresh: boolean;
  /** the board cell this key became (once) */
  readonly cell: string | null;
  /** directive rows only: sweeps in a row that saw this key (a sweep without it — ok or unmeasured — resets it to 1 next time) */
  readonly streak?: number;
}

/** The layer that observes a shape (scene-* · tui-* · replay-* · else live). */
export const layerOfShape = (shape: string): FindingSource => (shape.startsWith('scene-') ? 'scene' : shape.startsWith('tui-') ? 'tui' : shape.startsWith('replay-') ? 'replay' : shape.startsWith('directive-') ? 'directive' : 'live');
// a directive breach is keyed per directive (two directives of one owner are two cells, not one folded row)
export const findingKey = (x: Pick<Finding, 'elan' | 'shape'> & { readonly subject?: string; readonly source?: FindingSource }): string =>
  x.source === 'directive' && x.subject ? `${x.elan}|${x.shape}|${x.subject}` : `${x.elan}|${x.shape}`;
const rank = (s: Severity): number => SEVERITIES.indexOf(s);

export const ledgerPaths = (stateRoot: string, p: SweepPolicy) => {
  const dir = join(stateRoot, p.ledgerDir);
  return { dir, findings: join(dir, 'findings.jsonl'), state: join(dir, 'state.json'), run: join(dir, 'run') };
};

export function readRows(file: string): FindingRow[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(l => { try { const r = JSON.parse(l) as FindingRow; return r.schema === SWEEP_FINDING_SCHEMA ? [r] : []; } catch { return []; } });
}
export function appendRows(file: string, rows: readonly FindingRow[]): void {
  if (!rows.length) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}

/** Same (elan · shape) many times in one sweep (two panes · two files) → one finding, subjects and evidence joined. */
export function foldSweep(findings: readonly Finding[]): Finding[] {
  const by = new Map<string, Finding[]>();
  for (const x of findings) (by.get(findingKey(x)) ?? by.set(findingKey(x), []).get(findingKey(x))!).push(x);
  return [...by.values()].map(g => g.length === 1 ? g[0]! : {
    ...g[0]!, subject: [...new Set(g.map(x => x.subject))].join(','),
    evidence: g.map(x => x.evidence).join(' / ').slice(0, 400),
    severity: g.map(x => x.severity).sort((a, b) => rank(a) - rank(b))[0]!,
  }).sort((a, b) => rank(a.severity) - rank(b.severity) || findingKey(a).localeCompare(findingKey(b)));
}

/** Pure: this sweep's findings ⊕ the ledger so far → the rows to append (seen · firstSeen · fresh · cell carried). */
/** `lastDirectiveSweep` = when the directive layer last ran (state.json · ok, partial or skipped) — a directive streak continues only from a
 *  row of exactly that sweep, so breach → ok → breach or breach → unmeasured → breach starts again at 1. */
export function toRows(findings: readonly Finding[], history: readonly FindingRow[], at: string, lastDirectiveSweep: string | null = null): FindingRow[] {
  const last = new Map<string, FindingRow>();
  for (const r of history) last.set(r.key, r);
  return foldSweep(findings).map(x => {
    const key = findingKey(x);
    const prev = last.get(key);
    const streak = x.source === 'directive' ? { streak: prev && prev.at === lastDirectiveSweep ? (prev.streak ?? 1) + 1 : 1 } : {};
    return { schema: SWEEP_FINDING_SCHEMA, at, sweep: at.slice(0, 16), key, ...x, seen: (prev?.seen ?? 0) + 1, firstSeen: prev?.firstSeen ?? at, fresh: !prev, cell: prev?.cell ?? null, ...streak };
  });
}

// ── cells: a shape seen repeat_before_cell sweeps, at or above min_severity, with no cell yet → one board cell ─────────
export interface CellBoard {
  has(id: string): boolean;
  add(cell: ChecklistAddInput): void;
}
/** A directive breach cell: <directives.prefix><OWNER>-<hash of the directive id> (ids like ts:… or memory:… are not cell-safe). */
export const directiveCellId = (p: SweepPolicy, x: Pick<Finding, 'elan' | 'subject'>): string =>
  `${p.directives.prefix}${x.elan.toUpperCase().replace(/[^A-Z0-9]+/gu, '-').slice(0, 24)}-${createHash('sha256').update(x.subject).digest('hex').slice(0, 8).toUpperCase()}`;
export const cellIdOf = (p: SweepPolicy, x: Pick<Finding, 'elan' | 'shape'>): string => {
  const slug = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/gu, '-').replace(/^-+|-+$/gu, '');
  const base = `${p.cells.prefix}${slug(x.elan).slice(0, 24)}-${slug(x.shape).slice(0, 24)}`;
  // a pair (A↔B) or a long id keeps a short hash so two different keys never share a cell id
  return /[^A-Z0-9-]/u.test(x.elan) || x.elan.length > 24 ? `${base}-${createHash('sha256').update(findingKey(x)).digest('hex').slice(0, 6).toUpperCase()}` : base;
};

function sweepContract(id: string, x: Finding): NonNullable<ChecklistAddInput['contract']> {
  const scene = { kind: 'sim' as const, ref: `elan/${id}`, status: 'new' as const };
  return {
    contract: 'goal-contract@1' as const,
    core: [{ id: 'C1', claim: `${x.elan} no longer shows «${x.shape}» — the elan sim patrol finds 0 rows of ${findingKey(x)} after the fix lands`, security4: 'none' as const, proof: scene }],
    sim: { device: 'elan' as const, status: 'exists' as const },
    edges: [{ id: 'E1', case: `The same shape recurs (${x.evidence.slice(0, 120)})`, expect: 'pinned' as const, proof: scene }],
    universe: [{ id: 'U1', universe: 'test' as const, event: `A synthetic ${x.source} reading with the ${x.shape} shape of ${x.elan} — the scene expects the fixed behaviour (known_defect until then)`, proof: scene }],
  } as unknown as NonNullable<ChecklistAddInput['contract']>;
}

export interface CellPlan { readonly key: string; readonly id: string; readonly owner: string; readonly input: ChecklistAddInput }
/** Pure: which rows become cells this sweep (per_sweep_max · per_day_max left today). */
export function planCells(rows: readonly FindingRow[], p: SweepPolicy, ownerOf: (elan: string) => string | null, cellsToday: number, board: Pick<CellBoard, 'has'>): CellPlan[] {
  if (!p.cells.enabled) return [];
  const room = Math.max(0, Math.min(p.cells.perSweepMax, p.cells.perDayMax - cellsToday));
  const out: CellPlan[] = [];
  for (const r of rows) {
    if (out.length >= room) break;
    // a directive breach is the directive owner's own cell (not its liaison up) at the directive layer's priority and repeat
    const directive = r.source === 'directive';
    if (r.cell || (directive ? (r.streak ?? 1) : r.seen) < (directive ? p.directives.repeatBeforeCell : p.cells.repeatBeforeCell) || rank(r.severity) > rank(p.cells.minSeverity)) continue;
    const id = directive ? directiveCellId(p, r) : cellIdOf(p, r);
    if (board.has(id)) continue;
    const owner = directive ? r.elan : ownerOf(r.elan) ?? p.cells.ownerFallback;
    out.push({
      key: r.key, id, owner,
      input: {
        id, title: directive ? `지시 위반 — ${r.subject} · ${r.elan} (${r.seen}회 · 순찰)` : `엘란 시뮬 순찰 — ${r.elan}: ${r.shape} (${r.seen}회 · ${r.source})`, owner, dispatchKind: 'code', priority: (directive ? p.directives.priority : p.cells.priority) as ChecklistAddInput['priority'],
        refs: directive ? ['docs/conductor/ELAN-SIM.md', 'graphs/policies/directive-conformance.yaml'] : ['docs/conductor/ELAN-SIM.md'],
        body: `순찰(ELAN-SIM-FED-SWEEP)이 ${r.firstSeen.slice(0, 16)}Z 부터 ${r.seen}회 본 꼴. 근거: ${r.evidence}\n대상: ${r.elan} 의 선언(agent.yaml · 정책 YAML) 또는 공용 실행기 — 엘란별 TS 금지.\n장면: src/ux-sim/elan-sim/scenes/<agent>/ 에 이 꼴을 재현하는 장면(고치기 전 known_defect) 하나.`,
        doneCriterion: `장면 elan/${id} 가 고친 행동을 단언하고, 착지 뒤 순찰 원장에 ${r.key} 행이 더 생기지 않는다.`,
        source: `elan-sim sweep · ${r.key} · ${r.seen}× · ${r.evidence}`.slice(0, 600),
        doneProof: { universe: 'test', command: `eln sim elan-sweep --only ${r.source === 'tui' ? 'live,tui' : r.source} --expect-clear '${r.key}'` },
        contract: sweepContract(id, r),
        origin: { by: 'generator', generator: 'elan-sim-sweep', purpose: 'work' },
      } as ChecklistAddInput,
    });
  }
  return out;
}

// ── the one folded mail to COS ──────────────────────────────────────────────────────────────────────────────────
export interface SweepSummary {
  readonly at: string;
  readonly rows: readonly FindingRow[];
  readonly cells: readonly { readonly id: string; readonly owner: string; readonly key: string }[];
  readonly layers: Readonly<Record<FindingSource, string>>;
}
/** null = nothing new and no cell (a quiet hour stays quiet when only_when_new). */
export function mailBody(s: SweepSummary, p: SweepPolicy, ledgerFile: string): string | null {
  const fresh = s.rows.filter(r => r.fresh);
  if (p.mail.onlyWhenNew && !fresh.length && !s.cells.length) return null;
  const by = (sev: Severity) => s.rows.filter(r => r.severity === sev).length;
  const head = `[엘란 시뮬 순찰 ${s.at.slice(0, 16)}Z · 정보 · 회신 불필요] 발견 ${s.rows.length}(높음 ${by('high')} · 중간 ${by('medium')} · 낮음 ${by('low')}) · 새 꼴 ${fresh.length} · 반복 ${s.rows.length - fresh.length} · 칸 ${s.cells.length}`;
  const layers = `층: ${(Object.entries(s.layers) as [FindingSource, string][]).map(([k, v]) => `${k} ${v}`).join(' · ')}`;
  const lines = [...fresh, ...s.rows.filter(r => !r.fresh)].slice(0, p.mail.linesMax).map(r => `- ${r.fresh ? '새' : `${r.seen}회`} ${r.severity} ${r.elan} ${r.shape}: ${r.evidence.slice(0, 160)}`);
  const cells = s.cells.map(c => `- 칸 ${c.id} → ${c.owner}`);
  return [head, layers, ...lines, ...cells, `원장: ${ledgerFile}`].join('\n');
}

// ── sweep state (file sizes · screens · cells today) ───────────────────────────────────────────────────────────────
export interface SweepState {
  readonly lastSweepAt: string | null;
  readonly sizes: Record<string, { bytes: number; at: string }>;
  readonly screens: Record<string, { hash: string; since: string }>;
  readonly cellsDay: string | null;
  readonly cellsToday: number;
  /** a COS mail the door refused — sent (with the next one) on the next sweep, never dropped */
  readonly mailPending?: string | null;
  /** when the directive layer last ran (ok, partial or skipped) — the directive streak clock (DIRECTIVE-CONFORMANCE-LEDGER) */
  readonly directiveSweepAt?: string | null;
}
export const emptySweepState = (): SweepState => ({ lastSweepAt: null, sizes: {}, screens: {}, cellsDay: null, cellsToday: 0, mailPending: null });
export function readSweepState(file: string): SweepState {
  try { return { ...emptySweepState(), ...(JSON.parse(readFileSync(file, 'utf8')) as Partial<SweepState>) }; } catch { return emptySweepState(); }
}
export function writeSweepState(file: string, s: SweepState): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(s, null, 1));
}
