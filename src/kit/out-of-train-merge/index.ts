// kit/out-of-train-merge — MAIN-OUT-OF-TRAIN-MERGE-DETECT.
//
// S: the land graph and the train are the one door onto main, but a direct push or a `gh pr merge` outside the graph lands too — and
//    nothing compared main with the landing ledgers: such a merge was found hours later (a red main, a ratchet that never ran).
// C: no new runner — the check rides the carrier's existing tick (graphs/policies/out-of-train-merge.yaml `carrier`); it reads only
//    git first-parent and the two ledgers, and acts at most once per SHA (seen set) — restarts and re-reads never re-alert.
// Q: which main commits landed outside the ledger, minutes after they land?
// A: what ARRIVED on `ref` since the last tick (first-parent `head..ref` · the commit date is the author's, not the landing — an old
//    commit pushed now is still new) → in-train (ledger names its PR or merge SHA) · pending (seen less than grace ago: the ledger row
//    may trail) · exempt (policy prefix) · out-of-train (no PR in the subject, or a PR no ledger landed) → alert (deduped by SHA) ⊕
//    ratchet re-gate (pregate-light at that SHA). A SHA is done only when both went through — a failed one stays pending and is
//    retried. A ledger that cannot be read, or holds a broken row, holds the verdict (no alarm from missing evidence).
//    First run (no head yet) or an unreadable range = the lookback window by commit time, once.

export interface ExemptVersionCommitsPolicy {
  subjectPattern: RegExp;
  allowedFiles: RegExp[];
}

export interface OutOfTrainPolicy {
  version: 1;
  cell: string;
  carrier: string;
  ref: string;
  lookbackMin: number;
  graceMin: number;
  alertTo: string;
  recheck: 'pregate-light' | 'none';
  maxActsPerTick: number;
  /** The seen set keeps only the newest this many SHAs (the lookback window holds far fewer). */
  seenMax: number;
  exemptSubjectPrefixes: string[];
  exemptVersionCommits?: ExemptVersionCommitsPolicy;
}

export function parseOutOfTrainPolicy(text: string): { policy: OutOfTrainPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let doc: Record<string, unknown> | null = null;
  try { doc = (require('yaml') as typeof import('yaml')).parse(text) as Record<string, unknown> | null; }
  catch (e) { return { policy: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (!doc || typeof doc !== 'object') return { policy: null, errors: ['empty policy'] };
  const str = (k: string, re = /^[\w./:-]{1,80}$/u): string => {
    const v = doc![k];
    if (typeof v !== 'string' || !re.test(v)) { errors.push(`${k}: string required`); return ''; }
    return v;
  };
  const int = (k: string, min: number, max: number): number => {
    const v = doc![k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) { errors.push(`${k}: integer ${min}..${max}`); return min; }
    return v;
  };
  if (doc.version !== 1) errors.push('version: 1 required');
  const recheck = doc.recheck;
  if (recheck !== 'pregate-light' && recheck !== 'none') errors.push('recheck: pregate-light | none');
  const prefixes = doc.exempt_subject_prefixes ?? [];
  if (!Array.isArray(prefixes) || prefixes.some(p => typeof p !== 'string' || !p)) errors.push('exempt_subject_prefixes: non-empty strings');
  let exemptVersionCommits: ExemptVersionCommitsPolicy | undefined;
  if (doc.exempt_version_commits !== undefined) {
    const evc = doc.exempt_version_commits as Record<string, unknown> | null;
    if (!evc || typeof evc !== 'object' || Array.isArray(evc)) {
      errors.push('exempt_version_commits: object required');
    } else {
      let subjectPattern: RegExp | null = null;
      if (typeof evc.subject_pattern !== 'string' || !evc.subject_pattern) {
        errors.push('exempt_version_commits.subject_pattern: non-empty string');
      } else {
        try { subjectPattern = new RegExp(evc.subject_pattern, 'u'); }
        catch { errors.push('exempt_version_commits.subject_pattern: invalid regex'); }
      }
      const allowedFiles: RegExp[] = [];
      if (!Array.isArray(evc.allowed_files) || evc.allowed_files.length === 0 || evc.allowed_files.some(f => typeof f !== 'string' || !f)) {
        errors.push('exempt_version_commits.allowed_files: non-empty string list');
      } else {
        for (const f of evc.allowed_files) {
          try { allowedFiles.push(new RegExp(f, 'u')); }
          catch { errors.push(`exempt_version_commits.allowed_files: invalid regex ${String(f)}`); }
        }
      }
      if (subjectPattern && allowedFiles.length > 0) exemptVersionCommits = { subjectPattern, allowedFiles };
    }
  }
  const policy: OutOfTrainPolicy = {
    version: 1,
    cell: str('cell'),
    carrier: str('carrier', /^[a-z][a-z0-9-]{0,62}$/u),
    ref: str('ref'),
    lookbackMin: int('lookback_min', 1, 7 * 24 * 60),
    graceMin: int('grace_min', 0, 24 * 60),
    alertTo: str('alert_to', /^[A-Z][A-Z0-9-]{0,40}$/u),
    recheck: recheck === 'none' ? 'none' : 'pregate-light',
    maxActsPerTick: int('max_acts_per_tick', 1, 100),
    seenMax: int('seen_max', 1, 100_000),
    exemptSubjectPrefixes: Array.isArray(prefixes) ? prefixes.filter((p): p is string => typeof p === 'string' && !!p) : [],
    ...(exemptVersionCommits ? { exemptVersionCommits } : {}),
  };
  if (policy.graceMin >= policy.lookbackMin) errors.push('grace_min must be below lookback_min');
  return errors.length ? { policy: null, errors } : { policy, errors };
}

export interface MainCommit { sha: string; atMs: number; subject: string; pr: number | null; committer?: string | null }
/** A main commit as this detector met it: `firstSeenMs` = the tick that first saw it on `ref` (its arrival · grace counts from it). */
export interface SeenCommit extends MainCommit { firstSeenMs: number }

/** The PR a landing subject names: a squash «… (#N)» at the end, or GitHub's «Merge pull request #N …». */
export function prOfSubject(subject: string): number | null {
  const m = /\(#(\d{1,7})\)\s*$/u.exec(subject) ?? /^Merge pull request #(\d{1,7})\b/u.exec(subject);
  return m ? Number(m[1]) : null;
}

/** `git log <ref> --first-parent --format=%H%x09%ct%x09%s%x09%cn` lines → commits (malformed lines dropped; 3-field legacy lines supported). */
export function parseFirstParent(lines: readonly string[]): MainCommit[] {
  const out: MainCommit[] = [];
  for (const line of lines) {
    const parts = line.split('\t');
    const [sha, ct, ...rest] = parts;
    if (!sha || !/^[0-9a-f]{40}$/u.test(sha) || !ct || !/^\d+$/u.test(ct) || rest.length === 0) continue;
    let subject: string;
    let committer: string | null = null;
    if (rest.length >= 2) {
      committer = rest.pop()!.trim() || null;
      subject = rest.join('\t');
    } else {
      subject = rest[0]!;
    }
    out.push({ sha, atMs: Number(ct) * 1000, subject, pr: prOfSubject(subject), ...(committer !== null ? { committer } : {}) });
  }
  return out;
}

const LOG_FORMAT = '--format=%H%x09%ct%x09%s%x09%cn';
export const commitFilesArgs = (sha: string): string[] => ['diff-tree', '--no-commit-id', '--name-only', '-r', '-m', '--first-parent', '--root', sha];
/** First run: the lookback window by commit time. */
export function firstParentArgs(policy: OutOfTrainPolicy, nowMs: number): string[] {
  const since = Math.floor((nowMs - policy.lookbackMin * 60_000) / 1000);
  return ['log', policy.ref, '--first-parent', `--since=@${since}`, LOG_FORMAT];
}
/** Every later tick: what arrived on the ref since the head the last tick saw (independent of commit dates). */
export function arrivedArgs(policy: OutOfTrainPolicy, head: string): string[] {
  return ['log', `${head}..${policy.ref}`, '--first-parent', LOG_FORMAT];
}
export const headArgs = (policy: OutOfTrainPolicy): string[] => ['rev-parse', '--verify', policy.ref];

export interface LedgerLandings { prs: Set<number>; shas: Set<string>; broken: number }

/** Landings both ledgers name: land-graph ledger.jsonl (live · not synthetic · landed / post-land-review-recovered) ⊕ train.jsonl
 *  (train.landed · its mergeSha when present). `broken` counts rows that do not parse — the caller holds its verdict on any.
 *  A last line without its newline is a row still being appended, not a broken one. */
export function ledgerLandings(ledgerText: string | null, trainText: string | null): LedgerLandings {
  const prs = new Set<number>(); const shas = new Set<string>(); let broken = 0;
  const rows = (text: string | null) => {
    const lines = (text ?? '').split('\n');
    const inFlight = text !== null && text.length > 0 && !text.endsWith('\n') ? lines.length - 1 : -1;
    return lines.flatMap((line, i) => {
      if (!line.trim()) return [];
      try {
        const r = JSON.parse(line) as unknown;
        if (r && typeof r === 'object' && !Array.isArray(r)) return [r as Record<string, unknown>];
      } catch { /* counted below */ }
      if (i !== inFlight) broken++;
      return [];
    });
  };
  for (const r of rows(ledgerText)) {
    if (r.mode === 'live' && r.synthetic !== true && (r.event === 'landed' || r.event === 'post-land-review-recovered') && typeof r.pr === 'number') prs.add(r.pr);
  }
  for (const r of rows(trainText)) {
    if (r.event !== 'train.landed') continue;
    if (typeof r.pr === 'number') prs.add(r.pr);
    if (typeof r.mergeSha === 'string' && /^[0-9a-f]{40}$/u.test(r.mergeSha)) shas.add(r.mergeSha);
  }
  return { prs, shas, broken };
}

export type OutOfTrainWhy = 'no-pr' | 'pr-not-in-ledger';
export interface OutOfTrain { commit: SeenCommit; why: OutOfTrainWhy }
export interface MergeClasses { inTrain: SeenCommit[]; pending: SeenCommit[]; exempt: SeenCommit[]; outOfTrain: OutOfTrain[] }

function isVersionCommitExempt(commit: SeenCommit, policy: OutOfTrainPolicy, doors?: Pick<OutOfTrainDoors, 'git'>): boolean {
  const evc = policy.exemptVersionCommits;
  if (!evc || !evc.subjectPattern.test(commit.subject) || !doors) return false;
  const diff = doors.git(commitFilesArgs(commit.sha));
  if (!diff.ok) return false;
  const files = diff.lines.map(l => l.trim()).filter(Boolean);
  return files.length > 0 && files.every(f => evc.allowedFiles.some(re => re.test(f)));
}

export function classifyMerges(commits: readonly SeenCommit[], landed: Pick<LedgerLandings, 'prs' | 'shas'>, policy: OutOfTrainPolicy, nowMs: number, doors?: Pick<OutOfTrainDoors, 'git'>): MergeClasses {
  const c: MergeClasses = { inTrain: [], pending: [], exempt: [], outOfTrain: [] };
  for (const commit of commits) {
    if (landed.shas.has(commit.sha) || (commit.pr !== null && landed.prs.has(commit.pr))) c.inTrain.push(commit);
    else if (policy.exemptSubjectPrefixes.some(p => commit.subject.startsWith(p)) || isVersionCommitExempt(commit, policy, doors)) c.exempt.push(commit);
    else if (nowMs - commit.firstSeenMs < policy.graceMin * 60_000) c.pending.push(commit);
    else c.outOfTrain.push({ commit, why: commit.pr === null ? 'no-pr' : 'pr-not-in-ledger' });
  }
  return c;
}

export type ReadText = { ok: true; text: string | null } | { ok: false; why: string };
/** The detector's memory (one file): the ref head last seen · commits seen but not done · SHAs done (alerted ⊕ re-gated). */
export interface OutOfTrainState { head: string | null; pending: SeenCommit[]; done: string[] }
export const emptyOutOfTrainState = (): OutOfTrainState => ({ head: null, pending: [], done: [] });

export interface OutOfTrainDoors {
  git(args: string[]): { ok: true; lines: string[] } | { ok: false; why: string };
  readLedger(): ReadText;
  readTrain(): ReadText;
  /** null = unreadable (then nothing is sent and nothing is overwritten: no repeat storm, no lost pending). */
  readState(): OutOfTrainState | null;
  writeState(state: OutOfTrainState): string | null;
  /** One alert, deduped by key · 'sent' | 'dup' (already sent) | 'failed'. */
  alert(key: string, to: string, body: string): 'sent' | 'dup' | 'failed';
  /** Ratchet re-gate of one merged head (deduped by the desk on pr ⊕ head) · ok + a job key, or why not. */
  recheck(pr: number, sha: string): { ok: true; job: string } | { ok: false; why: string };
  /** PR merger login (when commit.pr !== null) · null = not known. */
  prLogin?(pr: number): string | null;
  /** Server that ran the landing when a receipt holds it · null = not known (absent or unreadable). */
  landingServer?(commit: SeenCommit): string | null;
}

export interface OutOfTrainAct { sha: string; pr: number | null; why: OutOfTrainWhy; alert: 'sent' | 'dup' | 'failed'; recheck: string; done: boolean }
export interface OutOfTrainTick { facts: string[]; classes: MergeClasses | null; acts: OutOfTrainAct[] }

const short = (sha: string) => sha.slice(0, 12);

export function alertBody(policy: OutOfTrainPolicy, o: OutOfTrain, recheck: string, who?: string | null, server?: string | null): string {
  const what = o.why === 'no-pr' ? 'PR 번호 없는 커밋(직접 push 의심)' : `PR #${o.commit.pr} — 착지 원장(ledger.jsonl·train.jsonl)에 착지 기록 없음(그래프 밖 병합 의심)`;
  const whoText = who?.trim() || 'not known';
  const serverText = server?.trim() || 'not known';
  return `[${policy.cell}] ${policy.ref} 원장 밖 병합 ${short(o.commit.sha)} · main 도착 ${new Date(o.commit.firstSeenMs).toISOString()} · ${what} · `
    + `who ${whoText} · server ${serverText} · 제목 «${o.commit.subject.slice(0, 120)}» · 래칫 재검: ${recheck}`;
}

/** One detection step. Pure over its doors: reads what arrived on main and the ledgers, acts once per out-of-train SHA. */
export function outOfTrainTick(policy: OutOfTrainPolicy, doors: OutOfTrainDoors, nowMs: number): OutOfTrainTick {
  const tag = 'OUT-OF-TRAIN';
  const hold = (why: string): OutOfTrainTick => ({ facts: [`${tag}: ${why}`], classes: null, acts: [] });
  const state = doors.readState();
  if (!state) return hold('상태 기록 못 읽음 — 판정 보류(중복·유실 방지)');
  const head = doors.git(headArgs(policy));
  if (!head.ok || !head.lines[0]) return hold(`main 못 읽음 — ${head.ok ? 'empty rev-parse' : head.why}`);
  const nextHead = head.lines[0].trim();
  let read = state.head ? doors.git(arrivedArgs(policy, state.head)) : null;
  const notes: string[] = [];
  if (!read || !read.ok) {
    if (read && !read.ok) notes.push(`${tag}: 지난 head ${short(state.head!)} 이후 범위 못 읽음(${read.why}) — lookback ${policy.lookbackMin}분으로 대신`);
    read = doors.git(firstParentArgs(policy, nowMs));
  }
  if (!read.ok) return hold(`main 못 읽음 — ${read.why}`);
  const known = new Set([...state.pending.map(c => c.sha), ...state.done]);
  const arrived: SeenCommit[] = parseFirstParent(read.lines).filter(c => !known.has(c.sha)).map(c => ({ ...c, firstSeenMs: nowMs }));
  const candidates = [...state.pending, ...arrived];
  const keep = (pending: SeenCommit[], done: string[], facts: string[], classes: MergeClasses | null, acts: OutOfTrainAct[]): OutOfTrainTick => {
    const why = doors.writeState({ head: nextHead, pending, done: done.slice(-policy.seenMax) });
    return { facts: why ? [...facts, `${tag}: 상태 저장 실패 — ${why}`] : facts, classes, acts };
  };

  const ledger = doors.readLedger(); const train = doors.readTrain();
  if (!ledger.ok || !train.ok) {
    return keep(candidates, state.done, [...notes, `${tag}: 착지 원장 못 읽음 — 판정 보류 · 대기 ${candidates.length}(${!ledger.ok ? ledger.why : ''}${!train.ok ? ` ${train.why}` : ''})`.trimEnd()], null, []);
  }
  if (ledger.text === null && train.text === null) return keep(candidates, state.done, [...notes, `${tag}: 착지 원장 없음(이 호스트) — 판정 보류 · 대기 ${candidates.length}`], null, []);
  const landed = ledgerLandings(ledger.text, train.text);
  if (landed.broken) return keep(candidates, state.done, [...notes, `${tag}: ⚠ 착지 원장 깨진 행 ${landed.broken} — 판정 보류 · 대기 ${candidates.length}`], null, []);

  const classes = classifyMerges(candidates, landed, policy, nowMs, doors);
  const facts = [...notes, `${tag}: 도착 ${arrived.length} · 원장 안 ${classes.inTrain.length} · 대기 ${classes.pending.length} · 원장 밖 ${classes.outOfTrain.length}`];
  const out = [...classes.outOfTrain].sort((a, b) => a.commit.firstSeenMs - b.commit.firstSeenMs || a.commit.atMs - b.commit.atMs);
  const acts: OutOfTrainAct[] = []; const done = [...state.done]; const stillPending = [...classes.pending];
  const safeCall = <T>(fn: () => T | null | undefined): T | null => {
    try { return fn() ?? null; } catch { return null; }
  };
  for (const o of out) {
    if (acts.length >= policy.maxActsPerTick) { stillPending.push(o.commit); continue; }
    let recheck: string; let recheckOk = true;
    if (policy.recheck === 'none') recheck = 'off(policy)';
    else {
      // Keep OutOfTrainDoors.recheck(pr: number, sha) signature unchanged to avoid widening tsc to untouched main importers.
      const r = doors.recheck(o.commit.pr as number, o.commit.sha);
      recheckOk = r.ok;
      recheck = r.ok ? `pregate-light ${r.job}` : `failed(${r.why}) — 다음 틱 재시도`;
    }
    const prWho = o.commit.pr !== null ? safeCall(() => doors.prLogin?.(o.commit.pr!)) : null;
    const who = prWho?.trim() || o.commit.committer?.trim() || null;
    const server = safeCall(() => doors.landingServer?.(o.commit))?.trim() || null;
    const alert = doors.alert(`out-of-train:${o.commit.sha}`, policy.alertTo, alertBody(policy, o, recheck, who, server));
    const isDone = alert !== 'failed' && recheckOk;
    if (isDone) done.push(o.commit.sha); else stillPending.push(o.commit);
    acts.push({ sha: o.commit.sha, pr: o.commit.pr, why: o.why, alert, recheck, done: isDone });
  }
  for (const a of acts) facts.push(`${tag}: ${short(a.sha)} ${a.why}${a.pr !== null ? ` #${a.pr}` : ''} → 경보 ${a.alert} · 재검 ${a.recheck}${a.done ? '' : ' · 재시도 대기'}`);
  if (out.length > acts.length) facts.push(`${tag}: ${out.length - acts.length}건 다음 틱(틱당 ${policy.maxActsPerTick})`);
  return keep(stillPending, done, facts, classes, acts);
}
