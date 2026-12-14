// DIRECTIVE-CONFORMANCE-LEDGER (0.4.13 P0 · OP · 대표 12-13 08:4x «2주 동안 지시한 내용인데 시스템 구조로 정착이 안 된 게 이상하다»)
// — the patrol's fifth layer: the 대표 directive ledger (graphs/policies/directive-conformance.yaml) read every hour.
// S: directives closed on «구현했다» reports (12-07 «리뷰 코어/엣지» → 12-12 still 5~8 rounds) — nobody compared the running
//    federation with what was ordered.
// C: principles-lint guards the doors that write goals and cells; nothing watched the running numbers a directive is about.
// Q: what is the least that turns «a directive with a metric» into «a breach becomes the owner's cell»?
// A: this layer — each ledger row whose metric carries a `check` reads one value from the state root and compares it with
//    the bound (a number or a canonical policy key) → a breach is one finding (elan = the row's owner · shape
//    `directive-breach` · subject = directive id) → record() makes the owner's cell (P0 · elan-sim-sweep.yaml directives:).
//    A metric that cannot be read is not a finding — the layer says «partial» (미측정 ≠ 통과). Hole rows are counted, not found.
// 세 얼굴: 관측 = findings.jsonl directive-breach rows ⊕ layer seen (rows · settled · holes · checked · breached · unread) /
//          판단 근거 = graphs/policies/directive-conformance.yaml ⊕ the policy keys it points at / 수복과 인계 = the owner's P0 cell.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { REPO_ROOT } from '../policy.js';
import type { Finding } from './findings.js';
import { severityOf, type SweepPolicy } from './policy.js';
import type { LayerResult } from './sweep.js';

export const DIRECTIVE_SHAPE = 'directive-breach';
const HOLES = ['enforce', 'scene', 'metric'] as const;

export type Bound = number | { readonly policy: string; readonly path: readonly string[] };
export interface DirectiveCheck {
  readonly file: string;
  readonly path: readonly string[];
  readonly atMost?: Bound;
  readonly atLeast?: Bound;
}
export interface DirectiveRow {
  readonly id: string;
  readonly rule: string;
  readonly owner: string;
  readonly status: 'settled' | 'hole';
  readonly hole: readonly (typeof HOLES)[number][];
  readonly check: DirectiveCheck | null;
  readonly supersededBy: string | null;
}

const fail = (at: string, what: string): never => { throw new Error(`directive-conformance: ${at} ${what}`); };
const str = (v: unknown, at: string): string => (typeof v === 'string' && v.trim() ? v : fail(at, 'must be a non-empty string'));
const keyPath = (v: unknown, at: string): string[] => (Array.isArray(v) && v.length && v.every(x => typeof x === 'string' && x) ? v as string[] : fail(at, 'must be a non-empty key list'));
const rel = (v: unknown, at: string): string => { const s = str(v, at); return s.startsWith('/') || s.includes('..') ? fail(at, 'must be relative without ..') : s; };
function bound(v: unknown, at: string): Bound {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const o = v as { policy?: unknown; path?: unknown } | null;
  if (o && typeof o === 'object') return { policy: rel(o.policy, `${at}.policy`), path: keyPath(o.path, `${at}.path`) };
  return fail(at, 'must be a number or { policy, path }');
}

/** Parse the ledger text. Pure · throws on anything off (a broken ledger is loud, never «no directive»). */
export function parseDirectiveLedger(text: string): DirectiveRow[] {
  const d = parseYaml(text) as { schema?: unknown; directives?: unknown } | null;
  if (!d || d.schema !== 1) return fail('schema', '1 required');
  if (!Array.isArray(d.directives) || !d.directives.length) return fail('directives', 'must be a non-empty list');
  const seen = new Set<string>();
  return d.directives.map((r: any, i: number) => {
    const at = `directives[${i}]`;
    const id = str(r?.id, `${at}.id`);
    if (seen.has(id)) fail(`${at}.id`, `repeats ${id}`);
    seen.add(id);
    const status = r.status === 'settled' || r.status === 'hole' ? r.status as DirectiveRow['status'] : fail(`${at}.status`, 'must be settled|hole');
    const hole = (Array.isArray(r.hole) ? r.hole : fail(`${at}.hole`, 'must be a list')) as string[];
    for (const h of hole) if (!HOLES.includes(h as never)) fail(`${at}.hole`, `unknown ${h}`);
    // an absent enforce · scene · metric is always a hole; a present one may still be a hole when it contradicts the directive
    // (e.g. a KPI on an info tier · a literal that is not the canonical target) — then its entry carries the note. settled ⇔ no hole.
    const missing = HOLES.filter(h => (h === 'enforce' ? !(Array.isArray(r.enforce) && r.enforce.length) : !r[h]));
    const unlisted = missing.filter(h => !hole.includes(h));
    if (unlisted.length) fail(`${at}.hole`, `misses [${unlisted.join(',')}] — the row has none`);
    if ((status === 'settled') !== (hole.length === 0)) fail(`${at}.status`, `${status} contradicts hole [${hole.join(',')}]`);
    const c = r.metric?.check;
    let check: DirectiveCheck | null = null;
    if (c) {
      const atMost = c.at_most === undefined ? undefined : bound(c.at_most, `${at}.metric.check.at_most`);
      const atLeast = c.at_least === undefined ? undefined : bound(c.at_least, `${at}.metric.check.at_least`);
      if (atMost === undefined && atLeast === undefined) fail(`${at}.metric.check`, 'needs at_most or at_least');
      check = { file: rel(c.file, `${at}.metric.check.file`), path: keyPath(c.path, `${at}.metric.check.path`), ...(atMost !== undefined ? { atMost } : {}), ...(atLeast !== undefined ? { atLeast } : {}) };
    }
    return { id, rule: str(r.rule, `${at}.rule`), owner: str(r.owner, `${at}.owner`).toUpperCase(), status, hole: hole as DirectiveRow['hole'], check, supersededBy: typeof r.superseded_by === 'string' ? r.superseded_by : null };
  });
}

export const DIRECTIVE_LEDGER_FILE = 'graphs/policies/directive-conformance.yaml';
export const loadDirectiveLedger = (repoRoot = REPO_ROOT): DirectiveRow[] => parseDirectiveLedger(readFileSync(join(repoRoot, DIRECTIVE_LEDGER_FILE), 'utf8'));

const dig = (v: unknown, path: readonly string[]): unknown => path.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), v);

/** A bound's number — a policy key is read from the repo (YAML or JSON); unreadable = null (the check is not measured). */
function boundValue(b: Bound, repoRoot: string): number | null {
  if (typeof b === 'number') return b;
  try {
    const v = dig(parseYaml(readFileSync(join(repoRoot, b.policy), 'utf8')), b.path);
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  } catch { return null; }
}

export type CheckVerdict = { readonly kind: 'ok'; readonly value: number } | { readonly kind: 'breach'; readonly value: number; readonly why: string } | { readonly kind: 'unread'; readonly why: string };
/** One check against the state root. Pure apart from the two file reads. */
export function evaluateCheck(c: DirectiveCheck, o: { stateRoot: string; repoRoot: string }): CheckVerdict {
  const file = join(o.stateRoot, c.file);
  if (!existsSync(file)) return { kind: 'unread', why: `${c.file} 없음` };
  let value: unknown;
  try { value = dig(JSON.parse(readFileSync(file, 'utf8')), c.path); } catch (e) { return { kind: 'unread', why: `${c.file} 읽기 실패: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}` }; }
  if (typeof value !== 'number' || !Number.isFinite(value)) return { kind: 'unread', why: `${c.file} ${c.path.join('.')} 값 없음` };
  const name = `${c.file} ${c.path.join('.')}`;
  if (c.atMost !== undefined) {
    const b = boundValue(c.atMost, o.repoRoot);
    if (b === null) return { kind: 'unread', why: `문턱 못 읽음: ${JSON.stringify(c.atMost)}` };
    if (value > b) return { kind: 'breach', value, why: `${name} = ${value} > 상한 ${b}` };
  }
  if (c.atLeast !== undefined) {
    const b = boundValue(c.atLeast, o.repoRoot);
    if (b === null) return { kind: 'unread', why: `문턱 못 읽음: ${JSON.stringify(c.atLeast)}` };
    if (value < b) return { kind: 'breach', value, why: `${name} = ${value} < 하한 ${b}` };
  }
  return { kind: 'ok', value };
}

/** ⑤ directives — every ledger row with a metric check, against the state root. */
export function sweepDirectives(p: SweepPolicy, o: { stateRoot: string; repoRoot?: string; rows?: DirectiveRow[] }): LayerResult {
  const repoRoot = o.repoRoot ?? REPO_ROOT;
  let rows: DirectiveRow[];
  try { rows = o.rows ?? loadDirectiveLedger(repoRoot); }
  catch (e) { return { layer: 'directive', status: 'skipped', why: (e instanceof Error ? e.message : String(e)).slice(0, 300), findings: [], seen: { rows: 0 } }; }
  const live = rows.filter(r => !r.supersededBy);
  const findings: Finding[] = [];
  const unread: string[] = [];
  let checked = 0;
  for (const r of live) {
    if (!r.check) continue;
    checked += 1;
    const v = evaluateCheck(r.check, { stateRoot: o.stateRoot, repoRoot });
    if (v.kind === 'unread') { unread.push(`${r.id}(${v.why})`); continue; }
    if (v.kind === 'breach') findings.push({ elan: r.owner, shape: DIRECTIVE_SHAPE, subject: r.id, evidence: `지시 ${r.id} «${r.rule}» 위반 — ${v.why}`.slice(0, 400), severity: severityOf(p, DIRECTIVE_SHAPE), source: 'directive' });
  }
  const holes = live.filter(r => r.status === 'hole').length;
  return {
    layer: 'directive', status: unread.length ? 'partial' : 'ok', why: unread.length ? `미측정: ${unread.join(' · ')}`.slice(0, 400) : null, findings,
    seen: { rows: live.length, settled: live.length - holes, holes, checked, breached: findings.length, unread: unread.length },
  };
}
