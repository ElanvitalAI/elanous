// BRD-PR-TRIAGE-MISSION (0.4.12 P0 · A = BRD · 대표 12-10 21:1x) — the pure part of BRD's PR triage mission.
// S: 12-10 a Claude OP subagent sorted the open-PR pile by hand. Q: who does it four times a day? A: graphs/triggers/brd-pr-triage.yaml
//    (BRD supervises it) — this kit classifies every open PR into exactly one class A–F by graphs/policies/pr-triage.yaml (first
//    match · unmatched = the fallback D) and plans the effects against the mission ledger so a re-run on the same heads adds nothing.
// No number lives here: every threshold, signal name and rule is the policy's. node.ts is the IO (observe · act) around it.
//
// 세 얼굴: 관측 = <stateRoot>/loop-agents/brd/pr-triage/triage.jsonl (one row per PR per run) ⊕ last-run.json /
// 판단 근거 = the rule that matched (its `why`) ⊕ the facts it read (receipt · review · refusals · fleet git facts · lease) /
// 수복과 인계 = A · B · C → door or outbox (one key per PR per head) · D → one mail per owner per mission · E → close with the
// evidence (branch kept · reopenable) · protected E → D ⊕ a HITL card after hitl_after_runs · C failing repair_fail_max → autopsy.
import { parse } from 'yaml';

export const CLASSES = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
export type TriageClass = typeof CLASSES[number];

export const FLAGS = ['green', 'review_pass', 'review_fail', 'base_main', 'in_main', 'protected', 'stale', 'conflict', 'repair_signal',
  'owner_signal', 'red_other', 'draft', 'skeleton'] as const;
export type Flag = typeof FLAGS[number];

export interface Rule { readonly cls: TriageClass; readonly all: readonly Flag[]; readonly none: readonly Flag[]; readonly ask?: TriageClass; readonly why: string }
export interface PrTriagePolicy {
  readonly runsPerDay: number; readonly protectRecentMin: number; readonly repairFailMax: number; readonly hitlAfterRuns: number;
  readonly hitlTo: string; readonly ambiguousBriefChars: number;
  readonly mail: { readonly from: string; readonly kind: string; readonly prsPerMailMax: number };
  readonly signals: {
    readonly conflictRedSteps: readonly string[]; readonly conflictRefusals: readonly string[]; readonly staleRefusals: readonly string[];
    readonly repairRedSteps: readonly string[]; readonly repairRefusals: readonly string[]; readonly repairLabels: readonly string[];
    readonly ownerRefusals: readonly string[]; readonly reviewPassVerdicts: readonly string[]; readonly reviewFailVerdicts: readonly string[];
    readonly skeletonMarkers: readonly string[]; readonly skeletonBodyCharsMax: number;
  };
  readonly rules: readonly Rule[];
  readonly fallback: { readonly cls: TriageClass; readonly why: string };
  readonly afterMerge?: readonly string[];
  readonly doors: Readonly<Record<'A' | 'B' | 'C', readonly string[] | null>>;
}

const isClass = (v: unknown): v is TriageClass => typeof v === 'string' && (CLASSES as readonly string[]).includes(v);
const isFlag = (v: string): v is Flag => (FLAGS as readonly string[]).includes(v);

/** Parse graphs/policies/pr-triage.yaml. Missing / invalid → throws (never defaulted). */
export function parsePrTriagePolicy(text: string): PrTriagePolicy {
  const y = parse(text) as Record<string, unknown> | null;
  if (!y || typeof y !== 'object') throw new Error('pr-triage policy: not a mapping');
  const obj = (v: unknown, at: string): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`pr-triage policy: invalid ${at}`);
    return v as Record<string, unknown>;
  };
  const num = (o: Record<string, unknown>, k: string, at: string, min = 0): number => {
    const n = o[k];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min) throw new Error(`pr-triage policy: invalid ${at}${k}`);
    return n;
  };
  const str = (o: Record<string, unknown>, k: string, at: string): string => {
    const s = o[k];
    if (typeof s !== 'string' || !s) throw new Error(`pr-triage policy: invalid ${at}${k}`);
    return s;
  };
  const strs = (o: Record<string, unknown>, k: string, at: string): string[] => {
    const a = o[k];
    if (!Array.isArray(a) || !a.every(x => typeof x === 'string' && x)) throw new Error(`pr-triage policy: invalid ${at}${k}`);
    return a as string[];
  };
  const sched = obj(y.schedule, 'schedule'); const mail = obj(y.mail, 'mail'); const s = obj(y.signals, 'signals');
  if (!Array.isArray(y.rules) || !y.rules.length) throw new Error('pr-triage policy: invalid rules');
  const rules: Rule[] = y.rules.map((raw, i) => {
    const r = obj(raw, `rules[${i}]`);
    if (!isClass(r.class)) throw new Error(`pr-triage policy: invalid rules[${i}].class`);
    const when = strs(r, 'when', `rules[${i}].`);
    const all: Flag[] = []; const none: Flag[] = [];
    for (const w of when) {
      const neg = w.startsWith('!'); const f = neg ? w.slice(1) : w;
      if (!isFlag(f)) throw new Error(`pr-triage policy: unknown flag ${w} in rules[${i}]`);
      (neg ? none : all).push(f);
    }
    if (r.ask !== undefined && !isClass(r.ask)) throw new Error(`pr-triage policy: invalid rules[${i}].ask`);
    return { cls: r.class, all, none, ...(r.ask ? { ask: r.ask as TriageClass } : {}), why: str(r, 'why', `rules[${i}].`) };
  });
  const fb = obj(y.fallback, 'fallback');
  if (!isClass(fb.class)) throw new Error('pr-triage policy: invalid fallback.class');
  const d = obj(y.doors, 'doors');
  const door = (k: 'A' | 'B' | 'C'): string[] | null => {
    if (d[k] === null) return null;
    return strs(d, k, 'doors.');
  };
  return {
    runsPerDay: num(sched, 'runs_per_day', 'schedule.', 1), protectRecentMin: num(y, 'protect_recent_min', ''),
    repairFailMax: num(y, 'repair_fail_max', '', 1), hitlAfterRuns: num(y, 'hitl_after_runs', '', 1), hitlTo: str(y, 'hitl_to', ''),
    ambiguousBriefChars: num(y, 'ambiguous_brief_chars', '', 1),
    mail: { from: str(mail, 'from', 'mail.'), kind: str(mail, 'kind', 'mail.'), prsPerMailMax: num(mail, 'prs_per_mail_max', 'mail.', 1) },
    signals: {
      conflictRedSteps: strs(s, 'conflict_red_steps', 'signals.'), conflictRefusals: strs(s, 'conflict_refusals', 'signals.'),
      staleRefusals: strs(s, 'stale_refusals', 'signals.'), repairRedSteps: strs(s, 'repair_red_steps', 'signals.'),
      repairRefusals: strs(s, 'repair_refusals', 'signals.'), repairLabels: strs(s, 'repair_labels', 'signals.'),
      ownerRefusals: strs(s, 'owner_refusals', 'signals.'), reviewPassVerdicts: strs(s, 'review_pass_verdicts', 'signals.'),
      reviewFailVerdicts: strs(s, 'review_fail_verdicts', 'signals.'), skeletonMarkers: strs(s, 'skeleton_markers', 'signals.'),
      skeletonBodyCharsMax: num(s, 'skeleton_body_chars_max', 'signals.'),
    },
    rules, fallback: { cls: fb.class, why: str(fb, 'why', 'fallback.') },
    afterMerge: strs(d, 'after_merge', 'doors.'),
    doors: { A: door('A'), B: door('B'), C: door('C') },
  };
}

/** One open PR as the mission reads it (node.ts observe fills it from the organs' own files). */
// Persist the raw status alongside facts so a policy change can re-evaluate green.
export interface PrFacts {
  readonly updatedAt?: string;
  readonly receiptStatus?: string | null;
  readonly pr: number; readonly head: string; readonly title: string; readonly base: string; readonly branch: string;
  readonly draft: boolean; readonly body: string; readonly labels: readonly string[];
  /** ms of the head commit / last push · null = unknown (treated as fresh: protected) */
  readonly pushedAtMs: number | null;
  /** same-head PREGATE-GREEN receipt with a green status */
  readonly green: boolean;
  /** a receipt exists only for an older head */
  readonly olderReceipt: boolean;
  /** stage-ledger review verdict at this head · null = none */
  readonly review: string | null;
  readonly redSteps: readonly string[]; readonly landRefusals: readonly string[];
  /** fleet git facts at this head: the change is already in main · the evidence line · null = no fact (never E) */
  readonly inMain: string | null;
  readonly held: boolean;
  /** a live hand lease on the PR's cell (the writer seat) · null = none */
  readonly leasedBy: string | null;
  readonly cell: string | null;
  /** the owner seat mails go to (writer seat resolution) */
  readonly owner: string;
}

// A missing/legacy or malformed observation is a cold start. Only receipt evidence
// is reusable: holds, leases, reviews and in-main evidence can change independently.
type ReceiptRow = Pick<PrFacts, 'pr' | 'head' | 'updatedAt' | 'receiptStatus' | 'olderReceipt' | 'redSteps'>;
export function receiptCursor(previous: readonly ReceiptRow[] | undefined) {
  const rows = new Map<number, ReceiptRow>();
  if (Array.isArray(previous)) {
    for (const p of previous) {
      if (!p || !Number.isSafeInteger(p.pr) || rows.has(p.pr) || typeof p.head !== 'string'
        || (p.updatedAt !== undefined && (typeof p.updatedAt !== 'string' || !Number.isFinite(Date.parse(p.updatedAt))))
        || (p.receiptStatus !== null && typeof p.receiptStatus !== 'string')
        || typeof p.olderReceipt !== 'boolean' || !Array.isArray(p.redSteps)
        || !p.redSteps.every((step: unknown) => typeof step === 'string')) {
        rows.clear();
        break;
      }
      rows.set(p.pr, p);
    }
  }
  return (pr: { number: number; head: string; updatedAt?: string }) => {
    const row = rows.get(pr.number);
    if (!row || !pr.updatedAt || row.updatedAt !== pr.updatedAt || row.head !== pr.head) return;
    return { green: row.receiptStatus ?? null, olderReceipt: row.olderReceipt, redSteps: row.redSteps };
  };
}

export type Flags = Readonly<Record<Flag, boolean>>;
const any = (xs: readonly string[], ys: readonly string[]): boolean => xs.some(x => ys.includes(x));

/** The flags the rules read — a pure function of the facts, the policy and now. */
export function deriveFlags(p: PrFacts, pol: PrTriagePolicy, nowMs: number): Flags {
  const s = pol.signals;
  const recent = p.pushedAtMs === null || nowMs - p.pushedAtMs < pol.protectRecentMin * 60_000;
  const conflict = any(p.redSteps, s.conflictRedSteps) || any(p.landRefusals, s.conflictRefusals);
  const repair = any(p.redSteps, s.repairRedSteps) || any(p.landRefusals, s.repairRefusals) || any(p.labels, s.repairLabels);
  const known = [...s.conflictRedSteps, ...s.repairRedSteps];
  const body = p.body.trim();
  const skeleton = p.draft && (body.length <= s.skeletonBodyCharsMax || s.skeletonMarkers.some(m => p.title.includes(m) || body.includes(m)));
  return {
    green: p.green,
    review_pass: p.review !== null && s.reviewPassVerdicts.includes(p.review),
    review_fail: p.review !== null && s.reviewFailVerdicts.includes(p.review),
    base_main: p.base === 'main',
    in_main: p.inMain !== null,
    protected: recent || p.held || p.leasedBy !== null,
    stale: !p.green && (p.olderReceipt || any(p.landRefusals, s.staleRefusals)),
    conflict,
    repair_signal: repair,
    owner_signal: any(p.landRefusals, s.ownerRefusals) || (p.review !== null && s.reviewFailVerdicts.includes(p.review)),
    red_other: p.redSteps.some(x => !known.includes(x)),
    draft: p.draft,
    skeleton,
  };
}

export interface TriageRow {
  readonly pr: number; readonly head: string; readonly cls: TriageClass; readonly why: string; readonly rule: number | 'fallback';
  readonly owner: string; readonly cell: string | null; readonly title: string; readonly branch: string;
  /** the LLM decision may move this PR to that class */
  readonly ask?: TriageClass;
  /** E only: the evidence line the close comment carries */
  readonly evidence?: string;
  /** E evidence present but protected (recent push · hold · lease) */
  readonly closeBlocked?: string;
  /** C → D after repair_fail_max repair jobs */
  readonly autopsy?: boolean;
}

/** First match over the policy rules · unmatched = the fallback. `repairs` = repair jobs already sent for a PR (any head). */
export function classify(prs: readonly PrFacts[], pol: PrTriagePolicy, nowMs: number, repairs: Readonly<Record<string, number>> = {}): TriageRow[] {
  const seen = new Set<number>(); const out: TriageRow[] = [];
  for (const p of [...prs].sort((a, b) => a.pr - b.pr)) {
    if (seen.has(p.pr)) continue;
    seen.add(p.pr);
    const f = deriveFlags(p, pol, nowMs);
    const idx = pol.rules.findIndex(r => r.all.every(x => f[x]) && r.none.every(x => !f[x]));
    const rule = idx >= 0 ? pol.rules[idx]! : null;
    let cls = rule ? rule.cls : pol.fallback.cls;
    let why = rule ? rule.why : pol.fallback.why;
    const base = { pr: p.pr, head: p.head, owner: p.owner, cell: p.cell, title: p.title, branch: p.branch, rule: idx >= 0 ? idx : 'fallback' as const };
    const extra: { -readonly [K in keyof TriageRow]?: TriageRow[K] } = {};
    if (cls === 'E') extra.evidence = p.inMain ?? '';
    if (f.in_main && f.protected && cls !== 'E') {
      extra.closeBlocked = [p.pushedAtMs === null || nowMs - p.pushedAtMs < pol.protectRecentMin * 60_000 ? `push < ${pol.protectRecentMin} min` : '',
        p.held ? 'land hold' : '', p.leasedBy ? `lease ${p.leasedBy}` : ''].filter(Boolean).join(' · ');
    }
    if (cls === 'C' && (repairs[String(p.pr)] ?? 0) >= pol.repairFailMax) {
      cls = 'D'; why = `${pol.repairFailMax} repair jobs did not clear it — the owner decides (autopsy)`; extra.autopsy = true;
    }
    if (rule?.ask && cls === rule.cls) extra.ask = rule.ask;
    out.push({ ...base, cls, why, ...extra });
  }
  return out;
}

/** The LLM decision (`brain` node) moves every ambiguous row to its `ask` class, or keeps them · anything else = keep. */
export function applyBrain(rows: readonly TriageRow[], choice: string | null | undefined): TriageRow[] {
  if (choice !== 'move') return [...rows];
  return rows.map(r => (r.ask ? { ...r, cls: r.ask, why: `${r.why} · moved to ${r.ask} by the LLM decision` } : r));
}

/** The ambiguous rows as one short line list for the LLM decision prompt (cut at the policy length). */
export function ambiguousBrief(rows: readonly TriageRow[], pol: PrTriagePolicy, facts: readonly PrFacts[]): string {
  const byPr = new Map(facts.map(f => [f.pr, f] as const));
  const lines = rows.filter(r => r.ask).map(r => `#${r.pr} ${r.cls}->${r.ask} red=${(byPr.get(r.pr)?.redSteps ?? []).join(',')} ${r.title}`);
  return lines.join('\n').slice(0, pol.ambiguousBriefChars);
}

/** Judge: every PR exactly once · E only with evidence and never protected. Returns the violations (empty = pass). */
export function checkPlan(rows: readonly TriageRow[], prs: readonly PrFacts[], pol: PrTriagePolicy, nowMs: number): string[] {
  const bad: string[] = [];
  const count = new Map<number, number>();
  for (const r of rows) count.set(r.pr, (count.get(r.pr) ?? 0) + 1);
  for (const p of prs) if ((count.get(p.pr) ?? 0) !== 1) bad.push(`#${p.pr} classified ${count.get(p.pr) ?? 0} times`);
  const byPr = new Map(prs.map(p => [p.pr, p] as const));
  for (const r of rows) {
    if (!isClass(r.cls)) bad.push(`#${r.pr} unknown class ${String(r.cls)}`);
    if (r.cls !== 'E') continue;
    const p = byPr.get(r.pr);
    if (!p || !p.inMain || !r.evidence) bad.push(`#${r.pr} E without evidence`);
    else if (deriveFlags(p, pol, nowMs).protected) bad.push(`#${r.pr} E on a protected PR`);
  }
  return bad;
}

// ── plan against the ledger (idempotent) ─────────────────────────────────────────────────────────────────────────────
export interface MissionLedger {
  /** `<cls>:<pr>:<head>` → when the job / close was sent */
  readonly jobs: Readonly<Record<string, string>>;
  /** mail provenance key → when */
  readonly mails: Readonly<Record<string, string>>;
  /** repair jobs sent per PR (any head) */
  readonly repairs: Readonly<Record<string, number>>;
  /** `<pr>:<head>` → consecutive runs an E was blocked by protection */
  readonly blocked: Readonly<Record<string, number>>;
  /** `<pr>:<head>` → a HITL card was raised · an autopsy ran */
  readonly hitl: Readonly<Record<string, string>>;
  readonly autopsies: Readonly<Record<string, string>>;
}
export const emptyLedger = (): MissionLedger => ({ jobs: {}, mails: {}, repairs: {}, blocked: {}, hitl: {}, autopsies: {} });

export interface JobEffect { readonly key: string; readonly cls: 'A' | 'B' | 'C'; readonly pr: number; readonly head: string; readonly branch: string; readonly argv: readonly string[] | null }
export interface CloseEffect { readonly key: string; readonly pr: number; readonly head: string; readonly comment: string }
export interface MailEffect { readonly key: string; readonly to: string; readonly body: string; readonly prs: readonly number[] }
export interface Plan {
  readonly jobs: readonly JobEffect[]; readonly closes: readonly CloseEffect[]; readonly mails: readonly MailEffect[];
  readonly hitl: readonly TriageRow[]; readonly autopsy: readonly TriageRow[]; readonly ledger: MissionLedger;
}

export const fill = (argv: readonly string[], r: Pick<TriageRow, 'pr' | 'head' | 'branch'>): string[] => argv.map(a => a.replaceAll('{pr}', String(r.pr)).replaceAll('{head}', r.head).replaceAll('{branch}', r.branch));
/** A tiny stable hash (FNV-1a) — the mail key over the owner's PR@head set. */
export function stableKey(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
/** Mail bodies never carry single quotes or backticks (the shell door and the seat TUIs both choke on them). */
export const cleanLine = (s: string): string => s.replace(/['`]/g, ' ').replace(/\s+/g, ' ').trim();

/** The effects of one mission run. A key already in the ledger is not planned again (same head = nothing new). */
export function planEffects(rows: readonly TriageRow[], pol: PrTriagePolicy, ledger: MissionLedger, now: Date): Plan {
  const at = now.toISOString();
  const jobs: JobEffect[] = []; const closes: CloseEffect[] = []; const mails: MailEffect[] = [];
  const next = { jobs: { ...ledger.jobs }, mails: { ...ledger.mails }, repairs: { ...ledger.repairs }, blocked: {} as Record<string, number>,
    hitl: { ...ledger.hitl }, autopsies: { ...ledger.autopsies } };
  const hitl: TriageRow[] = []; const autopsy: TriageRow[] = [];
  for (const r of rows) {
    const ph = `${r.pr}:${r.head}`;
    if (r.cls === 'A' || r.cls === 'B' || r.cls === 'C') {
      const key = `${r.cls}:${ph}`;
      if (!next.jobs[key]) {
        const door = pol.doors[r.cls];
        jobs.push({ key, cls: r.cls, pr: r.pr, head: r.head, branch: r.branch, argv: door ? fill(door, r) : null });
        next.jobs[key] = at;
        if (r.cls === 'C') next.repairs[String(r.pr)] = (next.repairs[String(r.pr)] ?? 0) + 1;
      }
    } else if (r.cls === 'E') {
      const key = `E:${ph}`;
      if (!next.jobs[key]) {
        closes.push({ key, pr: r.pr, head: r.head,
          comment: cleanLine(`[BRD · PR triage E] Closing: ${r.evidence}. The branch is kept — reopen with gh pr reopen ${r.pr} if something is missing.`) });
        next.jobs[key] = at;
      }
    }
    if (r.closeBlocked) {
      const n = (ledger.blocked[ph] ?? 0) + 1;
      next.blocked[ph] = n;
      if (n >= pol.hitlAfterRuns && !next.hitl[ph]) { hitl.push(r); next.hitl[ph] = at; }
    }
    if (r.autopsy && !next.autopsies[ph]) { autopsy.push(r); next.autopsies[ph] = at; }
  }
  // D: one mail per owner per mission · the key is the owner ⊕ the PR@head set (same heads again = the same key = no mail)
  const byOwner = new Map<string, TriageRow[]>();
  for (const r of rows) if (r.cls === 'D') byOwner.set(r.owner, [...(byOwner.get(r.owner) ?? []), r]);
  for (const [to, list] of [...byOwner.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const key = `brd-pr-triage:D:${to}:${stableKey(list.map(r => `${r.pr}@${r.head}`).join(','))}`;
    if (next.mails[key]) continue;
    const shown = list.slice(0, pol.mail.prsPerMailMax);
    const more = list.length - shown.length;
    const body = [`[BRD · PR 트리아지 D] 주인 판단이 필요한 PR ${list.length}건`,
      ...shown.map(r => cleanLine(`#${r.pr}${r.cell ? ` ${r.cell}` : ''} — ${r.why}${r.closeBlocked ? ` · main 에 이미 있음(보호: ${r.closeBlocked})` : ''} — ${r.title}`)),
      ...(more > 0 ? [`그 밖 ${more}건`] : []),
      '다음 행동: 고치거나 · 닫거나 · draft 로 내리거나 (답 불필요 · 다음 미션이 다시 읽는다)'].join('\n');
    mails.push({ key, to, body, prs: list.map(r => r.pr) });
    next.mails[key] = at;
  }
  return { jobs, closes, mails, hitl, autopsy, ledger: next };
}

/** The counts the graph's decision rules read (flat scalars). */
export function planCounts(rows: readonly TriageRow[], plan?: Plan): Record<string, number> {
  const c: Record<string, number> = { total: rows.length, ambiguous: rows.filter(r => r.ask).length };
  for (const k of CLASSES) c[`class_${k.toLowerCase()}`] = rows.filter(r => r.cls === k).length;
  if (plan) { c.hitl_due = plan.hitl.length; c.autopsy_due = plan.autopsy.length; c.jobs = plan.jobs.length; c.closes = plan.closes.length; c.mails = plan.mails.length; }
  return c;
}
