// kit/principles-lint — the ONE checker of the crown's standing principles (PRINCIPLES-LINT · CEO 11-30 05:5x ⊕ 06:0x).
//
// S: «합성 = green» · «live 완료조건 최소» · «엣지 FU 금지» · «없는 자리 주소 금지» lived as prose; each generator and
//    supervisor re-judged them its own way (0.4.1: 140 of 216 cells were generator paper — E4 93 · edge FU 41).
// C: the board is a ledger, so a land ratchet never sees a cell. The doors that write goals and cells are where a principle
//    can be enforced — and they must share ONE checker, or the copies drift again.
// A: lintPrinciples(stage, subject) reads graphs/policies/principles-lint.yaml (baseline bundle · stage column · exceptions
//    with expiry) and judges STRUCTURE only: kind · dispatchKind · doneProof.universe · CellOrigin.purpose · the owner's
//    mail-door address row · goal REQUIRED EVIDENCE tags. Never the free text of a title or criterion (no regex grounding).
//    Callers: goal lint (goal-author lintGoalFile) · claim (work next) · cell door (release-loop/checklist store).
// 세 얼굴: 관측 = the finding (rule · stage · fix line) ⊕ debug 'principles-lint' · 판단 근거 = the policy row ⊕ the
//          subject's structured fields · 수복과 인계 = the refusal's fix line names the field to add or the exception row.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import type { ContractResult } from '../goal-contract/index.js';
import { checkCoreEdgeProof } from './core-edge-proof.js';

export type PrincipleStage = 'goal' | 'claim' | 'post-impl' | 'round' | 'split' | 'cell-door' | 'cell-add' | 'cell-set' | 'launch';
export type PrincipleLevel = 'refuse' | 'warn';
export type PrincipleCheck = 'live-wait-done' | 'auto-paper-cell' | 'owner-valid' | 'done-proof-required' | 'core-edge-proof' | 'machine-cell';
// cell-door = every cell write · cell-add = a new cell only · cell-set = a change of an existing cell (set · retitle)
const STAGES: readonly PrincipleStage[] = ['goal', 'claim', 'post-impl', 'round', 'split', 'cell-door', 'cell-add', 'cell-set', 'launch'];
const CHECKS: readonly PrincipleCheck[] = ['live-wait-done', 'auto-paper-cell', 'owner-valid', 'done-proof-required', 'core-edge-proof', 'machine-cell'];

/** How a cell proves done in a synthetic universe (E4): which universe and the one command that runs it. */
export interface DoneProof { readonly universe: string; readonly command: string }
/** Who is writing the cell. A generator names itself and what the cell is for; absent = a hand at the CLI. */
export type CellOrigin =
  | { readonly by: 'hand'; readonly via?: string }
  | { readonly by: 'generator'; readonly generator: string; readonly purpose: 'work' | 'edge-fu' | 'e4-paper' };

interface ContractContext { readonly goalText?: string; readonly repoRoot?: string; /** the main of `repoRoot` (a git ref) decides which proofs exist, not its files */ readonly mainRef?: string; readonly targetPaths?: readonly string[] }

export interface CellSubject extends ContractContext {
  readonly subject: 'cell';
  readonly id: string;
  readonly owner?: string;
  readonly kind?: string;
  readonly dispatchKind?: string;
  readonly doneProof?: DoneProof;
  readonly doneCriterion?: string;
  readonly contract?: unknown;
  readonly existingCard?: boolean;
  readonly body?: string;
  readonly origin?: CellOrigin;
}
export interface GoalSubject extends ContractContext { readonly subject: 'goal'; readonly id: string; readonly evidenceTags: readonly string[]; readonly contract?: ContractResult }
export type PrincipleSubject = CellSubject | GoalSubject;

export interface PrincipleRule {
  readonly name: string;
  readonly principle: string;
  readonly check?: PrincipleCheck;
  readonly enforcedBy?: string;
  readonly stages: Readonly<Partial<Record<PrincipleStage, PrincipleLevel>>>;
  readonly fix: string;
  readonly params: Readonly<Record<string, readonly string[]>>;
  readonly scalars?: Readonly<Record<string, string | number>>;
}
/** subject = cell/goal id · generator id · hand path (`via`) · `*` (every subject) · stage = only at that stage · effect warn = the
 *  finding stays a warning until `expires` (a time-boxed migration), otherwise the row silences it. Expired = refuse. */
export interface PrincipleException { readonly rule: string; readonly subject: string; readonly reason: string; readonly expires: string; readonly stage?: PrincipleStage; readonly effect?: 'warn' }
export interface PrinciplesPolicy { readonly rules: readonly PrincipleRule[]; readonly exceptions: readonly PrincipleException[]; readonly problems: readonly string[] }

export interface PrincipleFinding {
  readonly rule: string;
  readonly stage: PrincipleStage;
  readonly level: PrincipleLevel;
  readonly subject: string;
  /** what is wrong (structure named) */
  readonly message: string;
  /** one line: how to fix it */
  readonly fix: string;
}

/** The owner's answer row (mail-door) — null when the seat answers. */
export type OwnerAnswer = (seat: string) => { readonly guide: string; readonly forward?: string } | null;
export interface PrinciplesContext { readonly now: Date; readonly ownerAnswer?: OwnerAnswer }

// ── policy ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const principlesPolicyPath = (root = resolve(import.meta.dir, '../../..')): string => join(root, 'graphs', 'policies', 'principles-lint.yaml');
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Parse the policy document (pure). A malformed row is reported in `problems` and dropped — never opens a door by itself. */
export function parsePrinciplesPolicy(raw: unknown): PrinciplesPolicy {
  const problems: string[] = [];
  const o = isRecord(raw) ? raw : {};
  const rules: PrincipleRule[] = [];
  if (!isRecord(o.baseline) || Object.keys(o.baseline).length === 0) problems.push('baseline must be a non-empty map');
  for (const [name, value] of Object.entries(isRecord(o.baseline) ? o.baseline : {})) {
    if (!isRecord(value)) { problems.push(`baseline.${name}: not a map`); continue; }
    const check = typeof value.check === 'string' ? value.check : undefined;
    if (check !== undefined && !CHECKS.includes(check as PrincipleCheck)) { problems.push(`baseline.${name}: unknown check ${check}`); continue; }
    const stages: Partial<Record<PrincipleStage, PrincipleLevel>> = {};
    for (const [stage, level] of Object.entries(isRecord(value.stages) ? value.stages : {})) {
      if (!STAGES.includes(stage as PrincipleStage) || (level !== 'refuse' && level !== 'warn')) { problems.push(`baseline.${name}.stages.${stage}: ${String(level)}`); continue; }
      stages[stage as PrincipleStage] = level;
    }
    const params: Record<string, readonly string[]> = {};
    const scalars: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(value)) {
      if (Array.isArray(v) && v.every((x) => typeof x === 'string')) params[k] = (v as string[]).map((x) => x.trim().toLowerCase()).filter(Boolean);
      else if (typeof v === 'number' && Number.isFinite(v)) scalars[k] = v;
      else if (typeof v === 'string' && !['principle', 'check', 'enforced_by', 'fix'].includes(k)) scalars[k] = v.trim();
    }
    rules.push({
      name, principle: typeof value.principle === 'string' ? value.principle : name,
      ...(check ? { check: check as PrincipleCheck } : {}),
      ...(typeof value.enforced_by === 'string' ? { enforcedBy: value.enforced_by } : {}),
      stages, fix: typeof value.fix === 'string' ? value.fix : '', params,
      ...(Object.keys(scalars).length ? { scalars } : {}),
    });
  }
  const exceptions: PrincipleException[] = [];
  (Array.isArray(o.exceptions) ? o.exceptions : []).forEach((row, i) => {
    const r = isRecord(row) ? row : {};
    const rule = typeof r.rule === 'string' ? r.rule.trim() : '';
    const subject = typeof r.subject === 'string' ? r.subject.trim() : '';
    const reason = typeof r.reason === 'string' ? r.reason.trim() : '';
    const expires = typeof r.expires === 'string' ? r.expires.trim() : r.expires instanceof Date ? r.expires.toISOString().slice(0, 10) : '';
    if (!rule || !subject || !reason || !DATE.test(expires)) { problems.push(`exceptions[${i}]: needs rule · subject · reason · expires YYYY-MM-DD`); return; }
    const stage = typeof r.stage === 'string' ? r.stage.trim() : undefined;
    if (stage !== undefined && !STAGES.includes(stage as PrincipleStage)) { problems.push(`exceptions[${i}]: unknown stage ${stage}`); return; }
    if (r.effect !== undefined && r.effect !== 'warn') { problems.push(`exceptions[${i}]: effect is warn or absent`); return; }
    exceptions.push({ rule, subject, reason, expires, ...(stage ? { stage: stage as PrincipleStage } : {}), ...(r.effect === 'warn' ? { effect: 'warn' as const } : {}) });
  });
  return { rules, exceptions, problems };
}

const policyCache = new Map<string, { mtime: number; policy: PrinciplesPolicy }>();
/** The policy in force (cached on mtime). Unreadable = no rules ⊕ one problem (the door never throws on its own policy). */
export function loadPrinciplesPolicy(path = principlesPolicyPath()): PrinciplesPolicy {
  let mtime = -1;
  try { mtime = statSync(path).mtimeMs; } catch { return { rules: [], exceptions: [], problems: [`${path}: missing`] }; }
  const hit = policyCache.get(path);
  if (hit && hit.mtime === mtime) return hit.policy;
  let policy: PrinciplesPolicy;
  try { policy = parsePrinciplesPolicy(parse(readFileSync(path, 'utf8'))); }
  catch (e) { policy = { rules: [], exceptions: [], problems: [`${path}: ${e instanceof Error ? e.message : String(e)}`] }; }
  policyCache.set(path, { mtime, policy });
  return policy;
}

// ── checks (pure) ───────────────────────────────────────────────────────────────────────────────────────────────────────
const inList = (value: string | undefined, list: readonly string[] | undefined): boolean =>
  value !== undefined && (list ?? []).includes(value.trim().toLowerCase());

/** Live-wait class by structure: kind · dispatchKind · doneProof.universe. */
export function isLiveWaitCell(cell: Pick<CellSubject, 'kind' | 'dispatchKind' | 'doneProof'>, rule: Pick<PrincipleRule, 'params'>): boolean {
  return inList(cell.kind, rule.params.live_kinds) || inList(cell.dispatchKind, rule.params.live_dispatch_kinds)
    || inList(cell.doneProof?.universe, rule.params.live_universes);
}
/** A synthetic E4 proof: a synthetic universe and a non-empty command. */
export function hasSyntheticProof(cell: Pick<CellSubject, 'doneProof'>, rule: Pick<PrincipleRule, 'params'>): boolean {
  return inList(cell.doneProof?.universe, rule.params.synthetic_universes) && !!cell.doneProof?.command.trim();
}

/** What a machine left out of its cell, or null. The one place of this file that reads words: only the filler sentences of our own writers, listed in the
 *  policy, never what a cell is about. A card for a person (`decision`) is not asked what it says, but a maker whose cells ended makes no card either. */
export function machineCellLacks(cell: Pick<CellSubject, 'origin' | 'dispatchKind' | 'body' | 'doneCriterion'>, rule: Pick<PrincipleRule, 'params'>): string | null {
  if (cell.origin?.by !== 'generator') return null;
  const by = cell.origin.generator, has = (list: string, text: string) => (rule.params[list] ?? []).some(words => text.toLowerCase().includes(words));
  if (inList(by, rule.params.ended)) return `${by} makes no cells any more`;
  if (cell.dispatchKind === 'decision' || inList(by, rule.params.started_by_person)) return null;
  const said = (cell.body ?? '').split(/\r?\n/u).map(line => line.trim()).filter(line => line && !has('no_fault', line)).join(' ');
  if (!said) return `${by} does not say what was seen`;
  if (!cell.doneCriterion?.trim() || has('no_good_end', cell.doneCriterion)) return `${by} does not say what is true when it is good again`;
  return null;
}

function checkOne(rule: PrincipleRule, subject: PrincipleSubject, ctx: PrinciplesContext): string | null {
  if (rule.check === 'live-wait-done') {
    if (subject.subject === 'goal') {
      const tags = subject.evidenceTags.map((t) => t.trim().toLowerCase());
      const live = tags.filter((t) => (rule.params.goal_live_tags ?? []).includes(t));
      if (!live.length || tags.some((t) => (rule.params.goal_synthetic_tags ?? []).includes(t))) return null;
      return `REQUIRED EVIDENCE 가 live 증거만 요구한다 ([${live.join('] [')}]) — 합성 E4 태그가 없다`;
    }
    if (subject.doneProof && !inList(subject.doneProof.universe, rule.params.synthetic_universes) && !inList(subject.doneProof.universe, rule.params.live_universes))
      return `완료 증명 우주 «${subject.doneProof.universe}» 는 모른다 (${[...(rule.params.synthetic_universes ?? []), ...(rule.params.live_universes ?? [])].join('|')})`;
    if (subject.doneProof && inList(subject.doneProof.universe, rule.params.synthetic_universes) && !subject.doneProof.command.trim())
      return '합성 E4 에 명령이 없다';
    if (!isLiveWaitCell(subject, rule) || hasSyntheticProof(subject, rule)) return null;
    const why = [subject.kind && inList(subject.kind, rule.params.live_kinds) ? `kind=${subject.kind}` : '',
      subject.dispatchKind && inList(subject.dispatchKind, rule.params.live_dispatch_kinds) ? `dispatchKind=${subject.dispatchKind}` : '',
      subject.doneProof && inList(subject.doneProof.universe, rule.params.live_universes) ? `doneProof.universe=${subject.doneProof.universe}` : ''].filter(Boolean).join(' · ');
    return `live 대기 완료조건(${why}) — 합성 E4(우주 ${(rule.params.synthetic_universes ?? []).join('|')} · 명령)가 없다`;
  }
  if (rule.check === 'auto-paper-cell') {
    if (subject.subject !== 'cell' || subject.origin?.by !== 'generator') return null;
    if (!(rule.params.paper_purposes ?? []).includes(subject.origin.purpose)) return null;
    return `생성기 ${subject.origin.generator} 가 ${subject.origin.purpose} 칸을 만든다 — 서류 칸 자동 생성 금지`;
  }
  if (rule.check === 'machine-cell') return subject.subject === 'cell' ? machineCellLacks(subject, rule) : null;
  if (rule.check === 'done-proof-required') {
    // a declared writer (a hand at the CLI · an agent tool · a generator) — store calls without an origin are test/sim drivers
    if (subject.subject !== 'cell' || !subject.origin || subject.doneProof) return null;
    return '완료 증명(doneProof{universe, command})이 없다 — 새 칸은 완료를 재는 우주와 명령 한 줄을 갖는다';
  }
  if (rule.check === 'owner-valid') {
    if (subject.subject !== 'cell' || !subject.owner || !ctx.ownerAnswer) return null;
    const seat = subject.owner.split('/')[0]!.trim().toUpperCase();
    const row = ctx.ownerAnswer(seat);
    if (!row) return null;
    return row.forward ? `주인 ${seat} 는 옛 주소다 → ${row.forward}` : `주인 ${seat} 는 답하는 자리가 없다 — ${row.guide}`;
  }
  return null;
}

/** The subject keys an exception row may name: the cell/goal id, the writer (generator id · hand `via`), or `*`. */
const exceptionSubjects = (subject: PrincipleSubject): string[] => {
  const origin = subject.subject === 'cell' ? subject.origin : undefined;
  const writer = origin?.by === 'generator' ? origin.generator : origin?.by === 'hand' ? origin.via : undefined;
  return ['*', subject.id, ...(writer ? [writer] : [])];
};

/**
 * Judge one subject at one stage against the whole baseline bundle, checking proof references without executing them.
 * An unexpired exception row silences its finding; an expired row turns it into a refusal naming the expiry.
 */
export function lintPrinciples(stage: PrincipleStage, subject: PrincipleSubject, policy: PrinciplesPolicy, ctx: PrinciplesContext): PrincipleFinding[] {
  const today = ctx.now.toISOString().slice(0, 10);
  const out: PrincipleFinding[] = [];
  for (const rule of policy.rules) {
    const level = rule.stages[stage];
    if (!level || !rule.check) continue;
    const contract = rule.check === 'core-edge-proof' ? checkCoreEdgeProof(stage, subject) : undefined;
    if (contract?.suggestions?.length) out.push({
      rule: rule.name, stage, subject: subject.id, level: 'warn',
      message: `Consider lifecycle edges: ${contract.suggestions.join(', ')}`, fix: 'Record relevant cases in edges',
    });
    const message = contract?.error ?? checkOne(rule, subject, ctx);
    if (!message) continue;
    const keys = exceptionSubjects(subject);
    const rows = policy.exceptions.filter((e) => e.rule === rule.name && keys.includes(e.subject) && (!e.stage || e.stage === stage));
    const live = rows.find((e) => e.expires >= today);
    if (live && !live.effect) continue;
    if (live?.effect === 'warn') {
      out.push({ rule: rule.name, stage, subject: subject.id, level: 'warn', message: `${message} · 한시 경고 ~${live.expires} (${live.reason})`, fix: rule.fix });
      continue;
    }
    const row = rows[0];
    out.push({
      rule: rule.name, stage, subject: subject.id,
      level: row ? 'refuse' : level,
      message: row ? `${message} · 예외 만료 ${row.expires} (${row.reason})` : message,
      fix: row ? `예외를 새 이유로 갱신하거나 규칙을 채운다 — ${rule.fix}` : contract?.fix ?? rule.fix,
    });
  }
  return out;
}

/** One line per finding (the refusal text and the warn line share it). */
export const principleFindingLine = (f: PrincipleFinding): string => `principles-lint ${f.rule} @${f.stage} · ${f.subject}: ${f.message} → ${f.fix}`;

/** Deterministic evidence lines when the principles policy itself failed to load or had parse problems. */
export function principlesPolicyProblemLines(stage: PrincipleStage, subjectId: string, policy: PrinciplesPolicy): string[] {
  return policy.problems.map((p) => `principles-lint policy-unreadable @${stage} · ${subjectId}: ${p}`);
}

export interface StagePrinciplesLintResult {
  readonly findings: readonly PrincipleFinding[];
  readonly policyProblems: readonly string[];
  readonly lines: readonly string[];
}

/**
 * Shared stage entry point (PRINCIPLES-LINT-ONE-MIGRATE): runs `lintPrinciples` and surfaces any policy-read
 * problems as deterministic evidence lines so no stage silently passes on an unreadable policy.
 */
export function lintStage(
  stage: PrincipleStage,
  subject: PrincipleSubject,
  policy: PrinciplesPolicy = loadPrinciplesPolicy(),
  ctx: PrinciplesContext = { now: new Date() },
): StagePrinciplesLintResult {
  const findings = lintPrinciples(stage, subject, policy, ctx);
  const policyProblems = [...policy.problems];
  const lines = [
    ...principlesPolicyProblemLines(stage, subject.id, policy),
    ...findings.map(principleFindingLine),
  ];
  return { findings, policyProblems, lines };
}

/** Canonical synthetic-universe markers from `graphs/policies/principles-lint.yaml` (single policy SSOT). */
export function principlesSyntheticMarkers(policy: PrinciplesPolicy = loadPrinciplesPolicy()): readonly string[] {
  const rule = policy.rules.find((r) => r.name === 'live-wait-done');
  return rule?.params.synthetic_markers ?? [];
}

/** Canonical live-measurement markers from `graphs/policies/principles-lint.yaml` (single policy SSOT). */
export function principlesLiveMarkers(policy: PrinciplesPolicy = loadPrinciplesPolicy()): readonly string[] {
  const rule = policy.rules.find((r) => r.name === 'live-wait-done');
  return rule?.params.live_markers ?? [];
}

/** Canonical core/edge form from `graphs/policies/principles-lint.yaml` (replaces TS `SECTION_FORM.must_edge` copy). */
export function principlesCoreEdgeForm(policy: PrinciplesPolicy = loadPrinciplesPolicy()): {
  readonly mustItems: readonly string[];
  readonly edgeGuidance: string;
  readonly mustEdgePrompt: string;
} {
  const rule = policy.rules.find((r) => r.name === 'core-edge');
  const mustItems = rule?.params.must_items?.length
    ? rule.params.must_items
    : ['데이터 손실', '보안 4종', '멈춤', '대표 요구'];
  const edgeGuidance = typeof rule?.scalars?.edge_guidance === 'string' && rule.scalars.edge_guidance
    ? rule.scalars.edge_guidance
    : '독립해서 미룰 수 있는 것 — 칸을 만들지 않는다';
  return {
    mustItems,
    edgeGuidance,
    mustEdgePrompt: `필수: <${mustItems.join('·')}에 닿는 것> · 엣지: <${edgeGuidance}>`,
  };
}

/** Canonical split thresholds from `graphs/policies/principles-lint.yaml` (`core-edge`). */
export function principlesSplitCriteria(policy: PrinciplesPolicy = loadPrinciplesPolicy()): {
  readonly maxTargetPaths: number;
  readonly minSplitPieces: number;
} {
  const rule = policy.rules.find((r) => r.name === 'core-edge');
  const maxTargetPaths = typeof rule?.scalars?.max_target_paths === 'number' && rule.scalars.max_target_paths > 0
    ? rule.scalars.max_target_paths
    : 8; // fallback matching graphs/policies/principles-lint.yaml core-edge.max_target_paths
  const minSplitPieces = typeof rule?.scalars?.min_split_pieces === 'number' && rule.scalars.min_split_pieces > 0
    ? rule.scalars.min_split_pieces
    : 2; // fallback matching graphs/policies/principles-lint.yaml core-edge.min_split_pieces
  return { maxTargetPaths, minSplitPieces };
}

/** The rule names of the bundle with their stages — for `--list`-style displays and the map. */
export function principlesBundle(policy: PrinciplesPolicy): Array<{ rule: string; check: string; stages: string; enforcedBy?: string }> {
  return policy.rules.map((r) => ({ rule: r.name, check: r.check ?? '-', stages: STAGES.filter((s) => r.stages[s]).map((s) => `${s}:${r.stages[s]}`).join(' ') || '-', ...(r.enforcedBy ? { enforcedBy: r.enforcedBy } : {}) }));
}

/**
 * The doneProof of a cell a loop agent opens for a recurring failure class (OP 11-30 · autopsy first): the class's 24 h
 * recurrence read by that agent's own memory command — the cell closes when the class stops appearing on the operating ledger.
 */
export function ledgerRecurrenceProof(agent: string, cls: string): DoneProof {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return { universe: 'ops-synthetic', command: `eln loop agent ${agent} memory --grep ${q(cls)} --since 24h` };
}
