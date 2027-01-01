// PR-TRIAGE-COUNT-BUDGET (12-22): the triage asked git about every open PR on every run — 655 PRs, 4,374 git processes, 254 s of 359 s by
// hand and past the 900 s limit as a scheduled run, 16 of 32 runs in a day. What git was asked is whether an older head's review or RED
// receipt still stands on this head. That answer is kept here per PR under a fingerprint of all it rests on, and a run that has used its
// time says so: the answers found so far are on disk and the next run goes on from them.
// PR-TRIAGE-COUNT-FINISHES (12-23): 70 s gave 44 of 1,101 PRs, and every install that touched a rule dropped them all, so no count ended for 31 h
// and the run that readies finished drafts never started. A count no longer waits for the last PR: with its time used up it takes the answer
// given under the older rules, leaves out a PR that has none, and says how many. What acts on an answer re-reads the live gate first.
// READY-PRS-GET-THEIR-TURN (12-28): drafts were asked first, and every install made all their answers old, so the time went into asking drafts
// again whose facts had not changed: 556 ready PRs had no usable answer, 494 of them for more than 6 h. Now the kept answers are read first
// (`standing`), the time goes to the PRs that have none, and only what is left of it renews answers given under older rules.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';

export interface TriageAnswersPolicy {
  /** the count stops asking after this long (from the start of its process) */
  readonly budgetMs: number;
  /** the same for the run that acts */
  readonly runBudgetMs: number;
  /** an answer also rests on main (what a carried GREEN may skip) — older than this it is asked again */
  readonly maxAgeHours: number;
  /** files and folders that hold the rules: an answer given under other text is dropped */
  readonly rules: readonly string[];
}

export function parseTriageAnswersPolicy(text: string): TriageAnswersPolicy {
  const a = (parse(text) as { triage?: { answers?: Record<string, unknown> } } | null)?.triage?.answers;
  const n = (k: string): number => { const v = a?.[k]; if (typeof v !== 'number' || !(v > 0)) throw new Error(`pr-triage policy: invalid triage.answers.${k}`); return v; };
  if (!Array.isArray(a?.rules) || !a.rules.length || !a.rules.every(x => typeof x === 'string' && x)) throw new Error('pr-triage policy: invalid triage.answers.rules');
  return { budgetMs: n('budget_ms'), runBudgetMs: n('run_budget_ms'), maxAgeHours: n('max_age_hours'), rules: a.rules as string[] };
}

const sha = (s: string): string => createHash('sha256').update(s).digest('hex').slice(0, 24);

/** `entry` of a source file with every top-level declaration of that file it reaches: a rule inside a large file that changes daily. */
function reached(text: string, entry: string): string {
  const starts = [...text.matchAll(/^(?:export )?(?:async )?(?:function|const|let|class|interface|type) (\w+)/gmu)];
  const parts = new Map(starts.map((m, i) => [m[1]!, text.slice(m.index, starts[i + 1]?.index)] as const));
  if (!parts.has(entry)) throw new Error(`triage rules: ${entry} is not declared`);
  const seen = new Set([entry]);
  for (const name of seen) for (const [word] of parts.get(name)!.matchAll(/\w+/gu)) if (parts.has(word)) seen.add(word);
  return [...seen].sort().map(n => parts.get(n)).join('\0');
}

/** One hash over the text of the rules (tests excluded) · `file#name` = only what that function reaches in the file.
 *  A listed path or name that is not there throws: a renamed rule must not go unseen. */
export function rulesVersion(root: string, paths: readonly string[]): string {
  const files = (p: string): string[] => (statSync(join(root, p)).isDirectory()
    ? readdirSync(join(root, p)).sort().flatMap(n => files(`${p}/${n}`)) : /\.test\.ts$/u.test(p) ? [] : [p]);
  const text = (f: string): string => readFileSync(join(root, f), 'utf8');
  return sha(paths.flatMap(p => { const [file, name] = p.split('#') as [string, string?]; return name ? [`${p}\0${reached(text(file), name)}`] : files(p).map(f => `${f}\0${text(f)}`); }).join('\0'));
}

/** Thrown for one PR: the time is used up and nothing was ever answered about it as it is now. */
export class TriageUnanswered extends Error {
  /** `unread` = it was asked and could not be read: it waits its turn behind those never asked as they are now */
  constructor(id: string, readonly unread = false) { super(id); }
}

/** `unread` = the answer could not be read: it stands only until this count has seen every PR, so the count can get past it. */
interface Row { key: string; /** what it rests on, without the rules */ rests?: string; at: number; said: Record<string, unknown>; unread?: true }

export class TriageAnswers {
  private readonly rows: Record<string, Row>;
  private readonly used = new Set<string>();
  private keptOnly = false;
  /** answers computed by this run */
  asked = 0;
  /** answers taken over from older rules or past their age */
  older = 0;
  constructor(private readonly file: string, private readonly o: { readonly rules: string; readonly now: number; readonly maxAgeHours: number; readonly spent?: () => boolean; /** this run acts on the answers: an unreadable one is asked again */ readonly acts?: boolean }) {
    let rows: unknown;
    try { rows = JSON.parse(readFileSync(file, 'utf8')); } catch { /* the first run */ }
    this.rows = rows && typeof rows === 'object' && !Array.isArray(rows) ? rows as Record<string, Row> : {};
  }

  /** The answer to `name` for this PR: the kept one while `rests` (all it depends on) and the rules are unchanged, else `ask()`. With the time used
   *  up: the kept one under older rules or past its age, and `TriageUnanswered` when there is none. */
  of<T>(pr: number, name: string, rests: unknown, ask: () => T, keep: (v: T) => boolean = () => true): T {
    const under = sha(JSON.stringify(rests)), key = sha(JSON.stringify([this.o.rules, rests])), id = `${pr}:${name}`, row = this.rows[id];
    this.used.add(id);
    const age = this.o.now - (row?.at ?? 0);
    if (row?.key === key && (!row.unread || (this.o.spent && !this.o.acts)) && age >= 0 && age < this.o.maxAgeHours * 3_600_000 && 'v' in (row.said ?? {})) return row.said.v as T;
    if (this.keptOnly || this.spent) {
      if (row?.rests === under && !row.unread && age >= 0 && 'v' in (row.said ?? {})) { this.older++; return row.said.v as T; }
      throw new TriageUnanswered(id, row?.unread === true);
    }
    const v = ask();
    this.asked++;
    this.rows[id] = { key, rests: under, at: this.o.now, said: { v }, ...(keep(v) ? {} : { unread: true as const }) };
    return v;
  }

  /** What `read` gives without asking anything new: `TriageUnanswered` when an answer is missing · `old` = one was given under older rules or is past its age. */
  standing<T>(read: () => T): { value: T; old: boolean } {
    const before = this.older;
    this.keptOnly = true;
    try { const value = read(); return { value, old: this.older > before }; } finally { this.keptOnly = false; this.older = before; }
  }

  /** Whose turn it is to be asked: the PR never answered first, then the oldest answer. */
  askedAt(pr: number): number { return this.rows[`${pr}:review`]?.at ?? 0; }

  /** Mark one PR unread after a per-PR read failure so healthy unread PRs go first on the next run. */
  markUnread(pr: number, name = 'review'): void {
    const id = `${pr}:${name}`;
    this.used.add(id);
    this.rows[id] = { key: '', at: this.o.now, said: {}, unread: true };
  }

  /** True once the time is used up. The first new answer is always given, so every run gets further. */
  get spent(): boolean { return this.asked > 0 && (this.o.spent?.() ?? false); }

  /** `whole` = every open PR was seen: rows of closed PRs go, and what could not be read is asked again by the next count, in its turn. */
  save(whole: boolean): void {
    if (whole) for (const id of Object.keys(this.rows)) { if (!this.used.has(id)) delete this.rows[id]; else if (this.rows[id]!.unread) this.rows[id]!.key = ''; }
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.rows));
    renameSync(tmp, this.file);
  }
}

export interface TriageReview<P> { readonly must: (p: P) => string | null; readonly fail: (p: P) => boolean | null; readonly rests: (p: P) => unknown }

/** The review reader with its answers kept. An unreadable gate (`fail` = null, or `rests` throwing) is asked by every count. */
export function keptReview<P extends { readonly number: number; readonly head: string }>(review: TriageReview<P>, answers: TriageAnswers): { reviewMust: (p: P) => string | null; reviewFail: (p: P) => boolean | null } {
  const both = (p: P): { must: string | null; fail: boolean | null } => {
    const ask = () => ({ must: review.must(p), fail: review.fail(p) });
    let rests: unknown;
    try { rests = review.rests(p); } catch { return answers.of(p.number, 'review', ['unreadable', p.head], ask, () => false); }
    return answers.of(p.number, 'review', rests, ask, a => a.fail !== null);
  };
  return { reviewMust: p => both(p).must, reviewFail: p => both(p).fail };
}

/** Budget starts when this read begins, not when the process started. */
export function elapsedBudget(limitMs: number, clock: () => number = () => performance.now()): () => boolean {
  const started = clock();
  return () => clock() - started > limitMs;
}

/** The same, from the first new answer on (`TriageAnswers.spent` asks only after one). Reading what is kept took 39 s for 1,532 open PRs (12-28),
 *  as long as most of the count's time: it is the same reading whether it comes before the questions or after them. */
export function askingBudget(limitMs: number, clock?: () => number): () => boolean {
  let left: (() => boolean) | undefined;
  return () => (left ??= elapsedBudget(limitMs, clock))();
}
