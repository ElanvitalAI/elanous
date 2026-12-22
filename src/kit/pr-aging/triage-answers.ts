// PR-TRIAGE-COUNT-BUDGET (12-22): the triage asked git about every open PR on every run — 655 PRs, 4,374 git processes, 254 s of 359 s by
// hand and past the 900 s limit as a scheduled run, 16 of 32 runs in a day. What git was asked is whether an older head's review or RED
// receipt still stands on this head. That answer is kept here per PR under a fingerprint of all it rests on, and a run that has used its
// time says so: the answers found so far are on disk and the next run goes on from them.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';

export interface TriageAnswersPolicy {
  /** the count stops asking after this long (from the start of its process) */
  readonly budgetMs: number;
  /** an answer also rests on main (what a carried GREEN may skip) — older than this it is asked again */
  readonly maxAgeHours: number;
  /** files and folders that hold the rules: an answer given under other text is dropped */
  readonly rules: readonly string[];
}

export function parseTriageAnswersPolicy(text: string): TriageAnswersPolicy {
  const a = (parse(text) as { triage?: { answers?: Record<string, unknown> } } | null)?.triage?.answers;
  const n = (k: string): number => { const v = a?.[k]; if (typeof v !== 'number' || !(v > 0)) throw new Error(`pr-triage policy: invalid triage.answers.${k}`); return v; };
  if (!Array.isArray(a?.rules) || !a.rules.length || !a.rules.every(x => typeof x === 'string' && x)) throw new Error('pr-triage policy: invalid triage.answers.rules');
  return { budgetMs: n('budget_ms'), maxAgeHours: n('max_age_hours'), rules: a.rules as string[] };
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

/** Thrown when the time is used up before every open PR has its answers. */
export class TriagePaused extends Error {
  constructor(readonly done: number, readonly total: number) { super(`triage paused: ${done} of ${total} open PRs answered`); }
}

/** `unread` = the answer could not be read: it stands only until this count has seen every PR, so the count can get past it. */
interface Row { key: string; at: number; said: Record<string, unknown>; unread?: true }

export class TriageAnswers {
  private readonly rows: Record<string, Row>;
  private readonly used = new Set<string>();
  /** answers computed by this run */
  asked = 0;
  constructor(private readonly file: string, private readonly o: { readonly rules: string; readonly now: number; readonly maxAgeHours: number; readonly spent?: () => boolean }) {
    let rows: unknown;
    try { rows = JSON.parse(readFileSync(file, 'utf8')); } catch { /* the first run */ }
    this.rows = rows && typeof rows === 'object' && !Array.isArray(rows) ? rows as Record<string, Row> : {};
  }

  /** The answer to `name` for this PR: the kept one while `rests` (all it depends on) is unchanged, else `ask()`. */
  of<T>(pr: number, name: string, rests: unknown, ask: () => T, keep: (v: T) => boolean = () => true): T {
    const key = sha(JSON.stringify([this.o.rules, rests])), id = `${pr}:${name}`, row = this.rows[id];
    this.used.add(id);
    const age = this.o.now - (row?.at ?? 0);
    if (row?.key === key && (!row.unread || this.o.spent) && age >= 0 && age < this.o.maxAgeHours * 3_600_000 && 'v' in (row.said ?? {})) return row.said.v as T;
    const v = ask();
    this.asked++;
    this.rows[id] = { key, at: this.o.now, said: { v }, ...(keep(v) ? {} : { unread: true as const }) };
    return v;
  }

  /** True once the time is used up. The first new answer is always given, so every run gets further. */
  get spent(): boolean { return this.asked > 0 && (this.o.spent?.() ?? false); }

  /** `whole` = every open PR was seen: rows of closed PRs go, and what could not be read is asked again by the next count. */
  save(whole: boolean): void {
    if (whole) for (const id of Object.keys(this.rows)) if (!this.used.has(id) || this.rows[id]!.unread) delete this.rows[id];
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
