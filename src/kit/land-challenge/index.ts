// kit/land-challenge — LAND100-10H-CHALLENGE (cell LAND100-10H-CHALLENGE · ADMIN 인계 #255174).
//
// S: the 12-01 challenge (100 landings · 10/h held, 08:00–18:00 KST) had a board first line written by hand — «관측 실패/100 ·
//    연속 유지 미확인» — and no receipt tied the 10:00 midterm or the 18:00 final to a measured source. The only live count
//    (throughput controller) is «PR numbers in subjects of the last hour»: not a fixed window, not first-parent, not landing time.
// C: the numbers are a pure function of first-parent landings on origin/main (committer time = landing time) and the policy
//    (graphs/policies/land-challenge.yaml). The writing has to ride an EXISTING loop tick (the carrier · no new runner/timer),
//    and every write must leave a receipt: the board line and the ledger row carry the same numbers, a failure is a row too.
// Q: what is «연속 유지»? DEFINITION — r(τ) = the number of unique window PRs whose landing time t satisfies τ−W < t ≤ τ
//    (W = rate_window_min). The rate «holds» at τ while r(τ) ≥ rate_per_hour. A stretch is a maximal interval of τ in
//    [window.start, min(now, window.close)] where it holds. current = the stretch still holding just before min(now, end)
//    (its left limit — a PR leaving exactly at the window end does not cut the last stretch · 0 if not holding) ·
//    longest = the longest stretch so far. Success = longest ≥ hold_target_min; cumulative success = unique PRs ≥ target_landed.
// A: computeLand (pure) → boardLine (the board's first line) ⊕ rows (update · update-failed · review) → landTick (doors injected:
//    git · ledger read/append · board first-line write) — the carrier calls landTick on every tick.
//
// 세 얼굴: 관측 = the ledger jsonl (one `update` row per tick = the 자동 갱신 영수: source cmd · main sha · numbers · board path) ⊕
//          the board's first line / 판단 근거 = r(τ) vs rate · cumulative vs target · checkpoint instants of the policy /
//          수복과 인계 = a failed read or write leaves an `update-failed` row (stage · why) and the board line «관측 실패 … 미완료»
//          (never a 0) · the review rows (midterm · final) are written once per checkpoint, citing the update row of that tick.
import { parse as parseYaml } from 'yaml';

const MIN_MS = 60_000; // 출처: #255174 — unit conversion (one minute in ms)
const SEC_MS = 1000; // 출처: #255174 — unit conversion (git %ct is seconds)

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const posInt = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
const instant = (v: unknown): number | null => {
  if (typeof v !== 'string' || !/[+-]\d{2}:\d{2}$|Z$/u.test(v.trim())) return null; // an explicit offset only — never local time
  const ms = Date.parse(v.trim());
  return Number.isFinite(ms) ? ms : null;
};

// ── policy (graphs/policies/land-challenge.yaml) ───────────────────────────────────────────────────────────────────────
export interface LandCheckpoint { readonly id: string; readonly label: string; readonly atMs: number; readonly final: boolean }
export interface LandPolicy {
  readonly challenge: string;
  readonly carrier: string;
  readonly ref: string;
  readonly tzOffsetMin: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly target: number;
  readonly rate: number;
  readonly rateWindowMin: number;
  readonly holdTargetMin: number;
  readonly checkpoints: readonly LandCheckpoint[];
}

export function parseLandPolicy(text: string): { policy: LandPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let raw: unknown;
  try { raw = parseYaml(text); } catch (e) { return { policy: null, errors: [`policy is not YAML: ${e instanceof Error ? e.message : String(e)}`] }; }
  const o = isObj(raw) ? raw : {};
  if (o.version !== 1) errors.push('version must be 1');
  const challenge = typeof o.challenge === 'string' ? o.challenge.trim() : '';
  const carrier = typeof o.carrier === 'string' ? o.carrier.trim() : '';
  const ref = typeof o.ref === 'string' ? o.ref.trim() : '';
  if (!challenge) errors.push('challenge is required');
  if (!/^[a-z][a-z0-9-]{0,62}$/u.test(carrier)) errors.push('carrier must be a loop agent id');
  if (!/^[A-Za-z0-9._/-]{1,128}$/u.test(ref)) errors.push('ref must be a git ref');
  const tzOffsetMin = typeof o.tz_offset_min === 'number' && Number.isInteger(o.tz_offset_min) ? o.tz_offset_min : null;
  if (tzOffsetMin === null) errors.push('tz_offset_min must be an integer');
  const w = isObj(o.window) ? o.window : {};
  const startMs = instant(w.start); const endMs = instant(w.close);
  if (startMs === null || endMs === null || endMs <= startMs) errors.push('window.start < window.close, both ISO instants with an offset');
  const target = posInt(o.target_landed); const rate = posInt(o.rate_per_hour);
  const rateWindowMin = posInt(o.rate_window_min); const holdTargetMin = posInt(o.hold_target_min);
  if (target === null) errors.push('target_landed must be a positive integer');
  if (rate === null) errors.push('rate_per_hour must be a positive integer');
  if (rateWindowMin === null) errors.push('rate_window_min must be a positive integer');
  if (holdTargetMin === null) errors.push('hold_target_min must be a positive integer');
  const checkpoints: LandCheckpoint[] = [];
  for (const [i, c] of (Array.isArray(o.checkpoints) ? o.checkpoints : []).entries()) {
    const cc = isObj(c) ? c : {};
    const id = typeof cc.id === 'string' ? cc.id.trim() : ''; const label = typeof cc.label === 'string' ? cc.label.trim() : '';
    const atMs = instant(cc.at);
    if (!/^[a-z][a-z0-9-]{0,31}$/u.test(id) || !label || atMs === null) { errors.push(`checkpoints[${i}] needs id · label · at (ISO with offset)`); continue; }
    if (checkpoints.some(x => x.id === id)) { errors.push(`checkpoints[${i}]: duplicate id ${id}`); continue; }
    checkpoints.push({ id, label, atMs, final: cc.final === true });
  }
  if (!checkpoints.some(c => c.final)) errors.push('one checkpoint must be final: true');
  if (errors.length) return { policy: null, errors };
  return {
    policy: {
      challenge, carrier, ref, tzOffsetMin: tzOffsetMin!, startMs: startMs!, endMs: endMs!, target: target!, rate: rate!,
      rateWindowMin: rateWindowMin!, holdTargetMin: holdTargetMin!, checkpoints: checkpoints.sort((a, b) => a.atMs - b.atMs),
    },
    errors,
  };
}

// ── landings (git log <ref> --first-parent --format=%H%x09%ct%x09%s) ──────────────────────────────────────────────────
export interface Landing { readonly pr: number; readonly atMs: number; readonly sha: string }

/** The git arguments of the landing read (the receipt carries them verbatim). */
export function landGitArgs(p: LandPolicy): string[] {
  return ['log', p.ref, '--first-parent', `--since=${new Date(p.startMs).toISOString()}`, '--format=%H%x09%ct%x09%s'];
}

/** Parse `sha<TAB>committer-epoch<TAB>subject` lines; the PR is the trailing «(#N)» of the subject. */
export function parseLandings(lines: readonly string[]): { landings: Landing[]; skipped: number } {
  const landings: Landing[] = []; let skipped = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const [sha, ct, ...rest] = line.split('\t');
    const m = /\(#(\d+)\)\s*$/u.exec(rest.join('\t'));
    const sec = Number(ct);
    if (!sha || !m || !Number.isFinite(sec)) { skipped++; continue; }
    landings.push({ pr: Number(m[1]), atMs: sec * SEC_MS, sha });
  }
  return { landings, skipped };
}

// ── the numbers ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type LandPhase = 'before' | 'running' | 'ended';
export interface LandResult {
  readonly phase: LandPhase;
  /** min(now, window.close) — the instant the numbers describe. */
  readonly untilMs: number;
  readonly cumulative: number;
  readonly prs: readonly number[];
  /** r(until) — unique window PRs in the trailing rate window. */
  readonly rateNow: number;
  readonly currentMin: number;
  readonly longestMin: number;
  /** Unique PRs per fixed hour of the window (08–09 … 17–18) — a cross-check against the fixed-window reading. */
  readonly hours: readonly number[];
  readonly achieved100: boolean;
  readonly achievedHold: boolean;
  /** Can the hold target still be met before window.close (false once it cannot). */
  readonly holdPossible: boolean;
}

export function computeLand(all: readonly Landing[], p: LandPolicy, nowMs: number): LandResult {
  const untilMs = Math.min(nowMs, p.endMs);
  const phase: LandPhase = nowMs < p.startMs ? 'before' : nowMs >= p.endMs ? 'ended' : 'running';
  // unique PRs · the earliest landing time of a PR counts (a re-landed number is still one PR)
  const first = new Map<number, number>();
  for (const l of all) if (l.atMs >= p.startMs && l.atMs < p.endMs && l.atMs <= untilMs) first.set(l.pr, Math.min(first.get(l.pr) ?? l.atMs, l.atMs));
  const times = [...first.values()].sort((a, b) => a - b);
  const W = p.rateWindowMin * MIN_MS;
  // r(τ) is a right-continuous step function: +1 at t (t ≤ τ) · −1 at t+W (t > τ−W ⇔ τ < t+W) · a −1 exactly at until is
  // left out: the numbers describe the left limit at until
  const ev = new Map<number, number>();
  for (const t of times) { ev.set(t, (ev.get(t) ?? 0) + 1); if (t + W < untilMs) ev.set(t + W, (ev.get(t + W) ?? 0) - 1); }
  let r = 0; let prev = p.startMs; let open: number | null = null; let longest = 0;
  const seg = (a: number) => { if (r >= p.rate) { if (open === null) open = a; } else if (open !== null) { longest = Math.max(longest, a - open); open = null; } };
  if (untilMs > p.startMs) {
    for (const T of [...ev.keys()].sort((a, b) => a - b)) { seg(prev); r += ev.get(T)!; prev = T; }
    seg(prev);
  }
  const current = open !== null ? untilMs - open : 0;
  longest = Math.max(longest, current);
  const hourCount = Math.ceil((p.endMs - p.startMs) / (60 * MIN_MS)); // 출처: #255174 — minutes per hour
  const hours = new Array<number>(hourCount).fill(0);
  for (const t of times) { const i = Math.floor((t - p.startMs) / (60 * MIN_MS)); hours[i] = (hours[i] ?? 0) + 1; } // 출처: #255174 — minutes per hour
  const currentMin = Math.floor(current / MIN_MS); const longestMin = Math.floor(longest / MIN_MS);
  const leftMin = Math.max(0, Math.floor((p.endMs - untilMs) / MIN_MS));
  return {
    phase, untilMs, cumulative: times.length, prs: [...first.keys()].sort((a, b) => a - b), rateNow: untilMs > p.startMs ? r : 0,
    currentMin, longestMin, hours,
    achieved100: times.length >= p.target, achievedHold: longestMin >= p.holdTargetMin,
    holdPossible: longestMin >= p.holdTargetMin || currentMin + leftMin >= p.holdTargetMin || leftMin >= p.holdTargetMin,
  };
}

// ── text ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
const pad2 = (n: number) => String(n).padStart(2, '0'); // 출처: #255174 — two-digit clock fields
/** `YYYY-MM-DD HH:MM` in the policy offset. */
export function localStamp(ms: number, tzOffsetMin: number): string {
  const d = new Date(ms + tzOffsetMin * MIN_MS);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}
/** `N시간 M분` (minutes ≥ 60) · `M분`. */
export function hm(min: number): string { const h = Math.floor(min / 60); return h ? `${h}시간 ${min % 60}분` : `${min}분`; } // 출처: #255174 — minutes per hour

export const verdict = (ok: boolean): '달성' | '미달' => (ok ? '달성' : '미달');

/** The board's first line from a measured result (the same numbers as the update row of the tick). */
export function boardLine(r: LandResult, p: LandPolicy, src: { sha: string }, latestReview?: LandReviewRow | null): string {
  const phase = r.phase === 'ended' ? '창 종료' : r.phase === 'before' ? '시작 전' : '진행 중';
  const review = latestReview ? ` · ${latestReview.label} 기록: 누적 ${latestReview.target100} · 유지 ${latestReview.hold.verdict}` : '';
  return `오늘 누적 착지 ${r.cumulative}/${p.target} · ${p.rate}/h 연속 유지 현재 ${hm(r.currentMin)} (최장 ${hm(r.longestMin)} / 목표 ${hm(p.holdTargetMin)}) · 최근 ${p.rateWindowMin}분 ${r.rateNow}건 · ${phase}`
    + ` · ${localStamp(r.untilMs, p.tzOffsetMin)} KST 기준 자동 갱신(${p.carrier} · ${p.ref} ${src.sha.slice(0, 12)})${review}`; // 출처: #255174 — 12-hex short sha
}

/** The board's first line when the tick could not measure or record — never a 0 in place of the unknown. */
export function failLine(p: LandPolicy, nowMs: number, stage: LandFailStage, why: string): string {
  return `오늘 누적 착지 관측 실패/${p.target} · 연속 유지 미확인 · ${localStamp(nowMs, p.tzOffsetMin)} KST 자동 갱신 실패(${stage}: ${why.slice(0, 120)}) — 미완료`; // 출처: #255174 — one board line keeps the reason short
}

/** Replace the first line of a text (the rest byte-for-byte). */
export function replaceFirstLine(text: string, line: string): string {
  const nl = text.indexOf('\n');
  return nl < 0 ? `${line}\n` : `${line}${text.slice(nl)}`;
}

// ── ledger rows (jsonl) ────────────────────────────────────────────────────────────────────────────────────────────────
export type LandFailStage = 'ledger-read' | 'git' | 'board-write' | 'ledger-append';
export interface LandSource { readonly cmd: string; readonly repo: string; readonly ref: string; readonly sha: string }
export interface LandUpdateRow {
  readonly kind: 'update'; readonly id: string; readonly challenge: string; readonly at: string; readonly ok: true;
  readonly source: LandSource; readonly cumulative: number; readonly target: number; readonly rate_now: number;
  readonly current_min: number; readonly longest_min: number; readonly hold_target_min: number; readonly until: string;
  readonly hours: readonly number[]; readonly prs: readonly number[]; readonly skipped: number;
  readonly board: { readonly path: string; readonly line: string }; readonly ledger: string;
}
export interface LandFailRow {
  readonly kind: 'update-failed'; readonly id: string; readonly challenge: string; readonly at: string; readonly ok: false;
  readonly stage: LandFailStage; readonly why: string; readonly status: '미완료';
  readonly board: { readonly path: string; readonly line: string | null; readonly marked: boolean }; readonly ledger: string;
}
export interface LandReviewRow {
  readonly kind: 'review'; readonly id: string; readonly challenge: string; readonly at: string; readonly checkpoint: string;
  readonly label: string; readonly checkpoint_at: string; readonly final: boolean;
  readonly cumulative: number; readonly target: number; readonly target100: '달성' | '미달';
  readonly hold: { readonly current_min: number; readonly longest_min: number; readonly target_min: number; readonly verdict: '달성' | '미달'; readonly possible: boolean };
  /** The 자동 갱신 영수 this review is bound to (the update row of the same tick) ⊕ where it lives. */
  readonly receipt: { readonly id: string; readonly ledger: string; readonly board: string };
  readonly source: LandSource;
}
export type LandRow = LandUpdateRow | LandFailRow | LandReviewRow;

/** Parse the ledger; a torn / foreign line is counted, never trusted. */
export function parseLandRows(text: string | null): { rows: LandRow[]; bad: number } {
  const rows: LandRow[] = []; let bad = 0;
  for (const line of (text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line) as LandRow; if (r && typeof r === 'object' && typeof r.kind === 'string') rows.push(r); else bad++; } catch { bad++; }
  }
  return { rows, bad };
}

/** Checkpoints at/before now with no review row yet (written once — the ledger is the guard). */
export function dueCheckpoints(rows: readonly LandRow[], p: LandPolicy, nowMs: number): LandCheckpoint[] {
  const done = new Set(rows.filter((r): r is LandReviewRow => r.kind === 'review' && r.challenge === p.challenge).map(r => r.checkpoint));
  return p.checkpoints.filter(c => c.atMs <= nowMs && !done.has(c.id));
}

/** The final review is recorded — the challenge is over for this carrier. */
export const finalRecorded = (rows: readonly LandRow[], p: LandPolicy): boolean =>
  rows.some(r => r.kind === 'review' && r.challenge === p.challenge && r.final);

// ── the tick (doors injected) ──────────────────────────────────────────────────────────────────────────────────────────
export interface LandDoors {
  /** The landing read: lines of `landGitArgs` ⊕ the ref's sha · or why it failed. */
  git(args: readonly string[], nowMs: number): { ok: true; lines: string[]; sha: string; repo: string } | { ok: false; why: string };
  /** The ledger text (null = not yet created) · or why it could not be read. */
  readLedger(path: string): { ok: true; text: string | null } | { ok: false; why: string };
  /** Append one jsonl row · null = ok · string = why not. */
  appendLedger(path: string, row: LandRow): string | null;
  /** Replace the board's first line atomically (tmp + rename) · null = ok · string = why not. */
  writeBoardFirstLine(path: string, line: string): string | null;
}
export interface LandTickOut { readonly facts: string[]; readonly rows: LandRow[]; readonly boardLine: string | null }

/** One tick of the challenge on the carrier: measure → board first line → update receipt → due reviews. */
export function landTick(p: LandPolicy, where: { board: string; ledger: string }, doors: LandDoors, nowMs: number): LandTickOut {
  const at = new Date(nowMs).toISOString();
  const rows: LandRow[] = []; const facts: string[] = [];
  if (nowMs < p.startMs) return { facts: [`LAND ${p.challenge} 시작 전 (${localStamp(p.startMs, p.tzOffsetMin)} KST)`], rows, boardLine: null };
  const fail = (stage: LandFailStage, why: string): LandTickOut => {
    const line = failLine(p, nowMs, stage, why);
    const boardErr = stage === 'board-write' ? why : doors.writeBoardFirstLine(where.board, line);
    const row: LandFailRow = { kind: 'update-failed', id: `fail-${at}`, challenge: p.challenge, at, ok: false, stage, why, status: '미완료',
      board: { path: where.board, line: boardErr === null ? line : null, marked: boardErr === null }, ledger: where.ledger };
    const appendErr = stage === 'ledger-append' ? why : doors.appendLedger(where.ledger, row);
    if (appendErr === null) rows.push(row);
    facts.push(`LAND 자동 갱신 실패(${stage}: ${why}) — 미완료 · 상황판 ${boardErr === null ? '«관측 실패» 표시' : `표시도 실패(${boardErr})`} · 실패 영수 ${appendErr === null ? where.ledger : `기록 실패(${appendErr})`}`);
    return { facts, rows, boardLine: boardErr === null ? line : null };
  };
  const led = doors.readLedger(where.ledger);
  if (!led.ok) return fail('ledger-read', led.why);
  const prior = parseLandRows(led.text);
  if (finalRecorded(prior.rows, p)) return { facts: [`LAND ${p.challenge} 종료 — 최종 기록됨 (${where.ledger})`], rows, boardLine: null };
  const args = landGitArgs(p);
  const g = doors.git(args, nowMs);
  if (!g.ok) return fail('git', g.why);
  const { landings, skipped } = parseLandings(g.lines);
  const r = computeLand(landings, p, nowMs);
  const source: LandSource = { cmd: `git -C ${g.repo} ${args.join(' ')}`, repo: g.repo, ref: p.ref, sha: g.sha };
  const due = dueCheckpoints(prior.rows, p, nowMs);
  const updateId = `upd-${at}`;
  const reviews: LandReviewRow[] = due.map(c => ({
    kind: 'review', id: `review-${c.id}-${at}`, challenge: p.challenge, at, checkpoint: c.id, label: c.label, checkpoint_at: new Date(c.atMs).toISOString(), final: c.final,
    cumulative: r.cumulative, target: p.target, target100: verdict(r.achieved100),
    hold: { current_min: r.currentMin, longest_min: r.longestMin, target_min: p.holdTargetMin, verdict: verdict(r.achievedHold), possible: r.holdPossible },
    receipt: { id: updateId, ledger: where.ledger, board: where.board }, source,
  }));
  const latestReview = reviews.at(-1) ?? [...prior.rows].reverse().find((x): x is LandReviewRow => x.kind === 'review' && x.challenge === p.challenge) ?? null;
  const line = boardLine(r, p, g, latestReview);
  const werr = doors.writeBoardFirstLine(where.board, line);
  if (werr !== null) return fail('board-write', werr);
  const update: LandUpdateRow = {
    kind: 'update', id: updateId, challenge: p.challenge, at, ok: true, source, cumulative: r.cumulative, target: p.target, rate_now: r.rateNow,
    current_min: r.currentMin, longest_min: r.longestMin, hold_target_min: p.holdTargetMin, until: new Date(r.untilMs).toISOString(),
    hours: r.hours, prs: r.prs, skipped, board: { path: where.board, line }, ledger: where.ledger,
  };
  const aerr = doors.appendLedger(where.ledger, update);
  if (aerr !== null) return fail('ledger-append', aerr);
  rows.push(update);
  // a review is bound only to a written receipt — a failed append leaves the checkpoint due for the next tick
  for (const rv of reviews) {
    const e = doors.appendLedger(where.ledger, rv);
    if (e === null) rows.push(rv); else facts.push(`LAND ${rv.label} 기록 실패(${e}) — 다음 틱에 다시`);
  }
  facts.unshift(`LAND ${r.cumulative}/${p.target} · 연속 유지 현재 ${hm(r.currentMin)} · 최장 ${hm(r.longestMin)} · 영수 ${updateId} → ${where.ledger}`
    + `${rows.length > 1 ? ` · ${rows.slice(1).map(x => (x as LandReviewRow).label).join('·')} 기록` : ''}`);
  return { facts, rows, boardLine: line };
}
