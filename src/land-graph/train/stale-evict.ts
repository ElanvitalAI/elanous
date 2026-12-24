// TRAIN-STALE-PR-EVICT (0.4.12 · P0 · 대표/OP 12-11 처분 규칙 · 근거 seat-state OP evidence 20261211/brd-triage-24.md) — the train
// manager's «leave it» action for old PRs the lane keeps re-trying.
//
// S: 12-11 매시 착지 거절 상위에 옛 PR(42xxx~44xxx)이 같은 사유로 반복됐다(같은 head 재게이트 · stale-head · merge-conflict ·
//    baseline-failing-focused …). OP 가 두 번 손으로 처분(BRD 트리아지 24건 · #40829·#40931 닫음)했지만 열차는 그 줄을 계속 다시 읽었다.
// C: 열차의 행동은 apply-pin · serialize-pair · abandon-feature · overlap-settle 뿐 — «같은 사유 N회 거절된 옛 PR 을 큐에서 빼고 처분
//    주인(BRD)에게 넘긴다» 가 없었고, loop breaker 는 backoff 뒤 같은 head 를 다시 태웠다. green intake 도 같은 head 를 다시 넣었다.
// Q: 사람 없이, 새 PR 은 건드리지 않고, 옛 PR 의 같은 head 재시도만 끊으려면?
// A: 이 모듈 — 원장(land ledger `decision`/refuse ⊕ train ledger `train.loop-backoff`·`train.parked`)에서 PR ⊕ 사유 코드별 거절 수를
//    세고, 창(window_h) 안 min_refusals 회 이상 ∧ head 의 마지막 커밋이 min_age_days 이상 지난 큐 줄만 뺀다(`train.stale-evict` 행) ⊕
//    BRD 처분 큐에 한 행(disposition 파일) ⊕ 주인 카드 1장. 빠진 PR@head 는 green intake 가 다시 넣지 않는다(새 head = 새 정보 → 들어온다).
//    숫자는 graphs/policies/land-train.yaml `intake.stale_evict:` 한 곳 — 이 파일엔 없다.
//
// 세 얼굴: 관측 = train.jsonl `train.stale-evict` ⊕ <stateRoot>/land-graph/<disposition_file> / 판단 근거 = 창 안 같은 사유 거절 수 ⊕ head
//   커밋 나이(모르면 빼지 않는다 · fail-safe) / 수복과 인계 = 처분 주인(BRD: 닫기·재구현·rebase 요청) · 새 head 가 오면 green intake 가
//   다시 받는다 · 사람이 줄을 다시 넣으면 그 뒤 새 거절이 min_refusals 회 쌓일 때까지 다시 빼지 않는다.

import { HOUR_MS, MINUTE_MS } from '../../kit/kpi/index.js';

const DAY_MS = 24 * HOUR_MS;

export interface StaleEvictPolicy {
  /** the same PR ⊕ the same reason code refused at least this many times inside the window */
  readonly minRefusals: number;
  /** … and its head's last commit at least this many days old (unknown age = never evicted) */
  readonly minAgeDays: number;
  /** the refusal window (hours) */
  readonly windowH: number;
  /** a sweep at most this often (minutes) — each sweep reads two ledger tails ⊕ one git date per candidate */
  readonly everyMin: number;
  /** the disposition owner (liaison-map actor) — the card's addressee and the disposition row's owner */
  readonly owner: string;
  /** the disposition queue file under <stateRoot>/land-graph/ (JSONL · one row per eviction) */
  readonly dispositionFile: string;
}

const num = (v: unknown, at: string, min: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new Error(`land-train policy: intake.stale_evict.${at} must be a number ≥ ${min}`);
  return v;
};
const word = (v: unknown, at: string): string => {
  if (typeof v !== 'string' || !/^[\w.-]+$/u.test(v)) throw new Error(`land-train policy: intake.stale_evict.${at} must be a plain name`);
  return v;
};

/** `intake.stale_evict:` of graphs/policies/land-train.yaml · absent = off (the old behaviour) · present but wrong = throws. */
export function parseStaleEvictPolicy(d: unknown): StaleEvictPolicy | undefined {
  if (d === undefined || d === null) return undefined;
  if (typeof d !== 'object') throw new Error('land-train policy: intake.stale_evict must be a map');
  const o = d as Record<string, unknown>;
  return {
    minRefusals: num(o.min_refusals, 'min_refusals', 1), minAgeDays: num(o.min_age_days, 'min_age_days', 0),
    windowH: num(o.window_h, 'window_h', 1), everyMin: num(o.every_min, 'every_min', 0),
    owner: word(o.owner, 'owner'), dispositionFile: word(o.disposition_file, 'disposition_file'),
  };
}

export type LedgerRow = Record<string, unknown>;

/** The reason code of one refusal row (structured fields only) · null = not a refusal.
 *  land ledger: `decision` ⊕ action refuse ⊕ cls · train ledger: `train.loop-backoff` (cause) · `train.parked` (not a review hold). */
export function refusalCode(r: LedgerRow): string | null {
  if (typeof r.pr !== 'number') return null;
  if (r.event === 'decision') return r.action === 'refuse' && typeof r.cls === 'string' && r.cls ? r.cls : null;
  if (r.event === 'train.loop-backoff') return typeof r.cause === 'string' && r.cause ? `loop:${r.cause.slice(0, 60)}` : null;
  if (r.event === 'train.parked' && typeof r.why === 'string' && !r.why.startsWith('hold: ')) {
    // `repair-lane: conflict · …` · `needs-merge: …` → the words before the first « · » (no shas · no counts)
    const head = r.why.split(' · ')[0]!.replace(/[0-9a-f]{7,40}/giu, '<sha>').replace(/\d+/gu, 'N').trim();
    return head ? `parked:${head.slice(0, 60)}` : null;
  }
  return null;
}

export interface Strike { readonly pr: number; readonly code: string; readonly count: number; readonly head: string | null; readonly lastAt: number }

const atMs = (r: LedgerRow): number => (typeof r.at === 'string' ? Date.parse(r.at) : NaN);

/** The PR's evictions so far (train ledger `train.stale-evict` rows) · pr → the last one (head · at). */
export function evictionsOf(rows: readonly LedgerRow[]): Map<number, { head: string; at: number }> {
  const out = new Map<number, { head: string; at: number }>();
  for (const r of rows) {
    if (r.event !== 'train.stale-evict' || typeof r.pr !== 'number' || typeof r.head !== 'string') continue;
    const at = atMs(r);
    if (Number.isFinite(at) && at >= (out.get(r.pr)?.at ?? -Infinity)) out.set(r.pr, { head: r.head, at });
  }
  return out;
}

/** Per PR the strongest same-code refusal count in [fromMs, toMs) — a row before the PR's own last eviction does not count. */
export function strikesOf(rows: readonly LedgerRow[], fromMs: number, toMs: number, evicted: ReadonlyMap<number, { at: number }> = new Map()): Map<number, Strike> {
  const by = new Map<string, { pr: number; code: string; count: number; head: string | null; lastAt: number }>();
  for (const r of rows) {
    const code = refusalCode(r);
    if (!code) continue;
    const at = atMs(r); const pr = r.pr as number;
    if (!Number.isFinite(at) || at < fromMs || at >= toMs || at <= (evicted.get(pr)?.at ?? -Infinity)) continue;
    const key = `${pr}|${code}`;
    const e = by.get(key) ?? { pr, code, count: 0, head: null, lastAt: -Infinity };
    e.count++;
    if (at >= e.lastAt) { e.lastAt = at; if (typeof r.head === 'string' && r.head) e.head = r.head; }
    by.set(key, e);
  }
  const out = new Map<number, Strike>();
  for (const s of by.values()) {
    const cur = out.get(s.pr);
    if (!cur || s.count > cur.count || (s.count === cur.count && s.code < cur.code)) out.set(s.pr, s);
  }
  return out;
}

export interface Eviction {
  readonly pr: number; readonly head: string; readonly code: string; readonly count: number; readonly ageDays: number; readonly note: string;
}

/**
 * Which queue lines leave now. A line leaves only when ALL hold: its PR has ≥ min_refusals refusals of one code in the window (after its
 * last eviction) · its head's last commit is known and ≥ min_age_days old · it is not in flight. A young PR · an unknown age · a PR
 * refused for different reasons each time stays (new information).
 */
export function decideStaleEvictions(o: {
  rows: readonly LedgerRow[]; queue: readonly { pr: number; note: string }[]; policy: StaleEvictPolicy; nowMs: number;
  /** the PR's current head ⊕ its last commit epoch ms · null = unknown (never evicted) */
  headOf: (pr: number) => { head: string; committedMs: number } | null;
  busy?: ReadonlySet<number>;
}): Eviction[] {
  const evicted = evictionsOf(o.rows);
  const strikes = strikesOf(o.rows, o.nowMs - o.policy.windowH * HOUR_MS, o.nowMs + 1, evicted);
  const out: Eviction[] = [];
  const seen = new Set<number>();
  for (const line of o.queue) {
    if (seen.has(line.pr) || o.busy?.has(line.pr)) continue;
    seen.add(line.pr);
    const s = strikes.get(line.pr);
    if (!s || s.count < o.policy.minRefusals) continue;
    let h: { head: string; committedMs: number } | null = null;
    try { h = o.headOf(line.pr); } catch { h = null; }
    if (!h || !Number.isFinite(h.committedMs)) continue;
    const ageDays = (o.nowMs - h.committedMs) / DAY_MS;
    if (ageDays < o.policy.minAgeDays) continue;
    out.push({ pr: line.pr, head: h.head, code: s.code, count: s.count, ageDays: Math.floor(ageDays * 10) / 10, note: line.note });
  }
  return out;
}

export interface StaleEvictPorts {
  /** remove these PRs' lines from the queue file (under its flock) → the PRs actually removed */
  take(prs: readonly number[]): readonly number[];
  ledger(row: LedgerRow): void;
  /** append one row to the disposition queue (the owner's input) */
  disposition(row: LedgerRow): void;
  card?(to: string, body: string, subject: string): void;
}

/** Execute: queue line out → `train.stale-evict` row → one disposition row → one card. Returns the evicted PRs. */
export function applyStaleEvictions(evictions: readonly Eviction[], policy: StaleEvictPolicy, ports: StaleEvictPorts, nowMs: number): number[] {
  if (!evictions.length) return [];
  const taken = new Set(ports.take(evictions.map((e) => e.pr)));
  const done: number[] = [];
  for (const e of evictions) {
    if (!taken.has(e.pr)) continue;
    const at = new Date(nowMs).toISOString();
    const why = `${e.count}× «${e.code}» in ${policy.windowH}h · head ${e.head.slice(0, 12)} last commit ${e.ageDays}d ago — same-head retries stop`;
    const next = { owner: policy.owner, action: 'dispose: close (STALE-REROLL) · re-implement on main · or ask the author for a new head — a new head re-enters by itself' };
    ports.ledger({ event: 'train.stale-evict', at, pr: e.pr, head: e.head, code: e.code, count: e.count, ageDays: e.ageDays, to: policy.owner, why, next, note: e.note.slice(0, 160) });
    try {
      ports.disposition({ at, pr: e.pr, head: e.head, owner: policy.owner, cls: 'stale-evict', state: 'open', code: e.code, count: e.count, ageDays: e.ageDays, why, next: next.action, source: 'land-train' });
    } catch (err) { ports.ledger({ event: 'train.stale-evict-disposition-error', pr: e.pr, error: String(err).slice(0, 200) }); }
    try { ports.card?.(policy.owner, `[land-train · stale-evict] #${e.pr} left the lane queue — ${why} · next: ${next.action}`, `stale-evict:${e.pr}:${e.head.slice(0, 12)}`); }
    catch { /* the ledger row and the disposition row stay */ }
    done.push(e.pr);
  }
  return done;
}

/** The PR@head pairs the green intake must not re-admit (the last eviction per PR · head prefix match either way). */
export function evictedHeadOf(evicted: ReadonlyMap<number, { head: string }>, pr: number, head: string): boolean {
  const e = evicted.get(pr);
  return !!e && !!head && (e.head.startsWith(head) || head.startsWith(e.head));
}

/** The serve's `staleEvict` port: at most once per every_min · reads the ledgers only when the queue has a line · one sweep =
 *  decide ⊕ apply. `rows()` = land ledger ⊕ train ledger tails (oldest first, either order is fine — rows carry `at`). */
export function createStaleEvictPort(o: {
  policy: StaleEvictPolicy; now: () => number; rows: () => readonly LedgerRow[];
  /** `transact` (the queue file's flock door): the take re-checks each line under the lock — only the exact line that was judged leaves */
  queue: { read(): readonly { pr: number; note: string }[]; take(prs: readonly number[]): void; transact?: (update: (before: string) => string | undefined) => boolean };
  /** TRAIN-SERVE-LOOP-STARVE: may answer a promise (the live read is a git fetch) — awaited only for PRs past min_refusals */
  headOf: (pr: number) => { head: string; committedMs: number } | null | Promise<{ head: string; committedMs: number } | null>;
  /** All of them in one read. After every install 50 single fetches held the first train for almost two minutes (12-24 11:05). A PR it leaves out is asked alone. */
  headsOf?: (prs: readonly number[]) => Promise<ReadonlyMap<number, { head: string; committedMs: number }>>;
  ledger: (row: LedgerRow) => void; disposition: (row: LedgerRow) => void; card?: (to: string, body: string, subject: string) => void;
}): (busy: ReadonlySet<number>) => Promise<number[]> {
  let last = -Infinity;
  return async (busy) => {
    const nowMs = o.now();
    if (nowMs - last < o.policy.everyMin * MINUTE_MS) return [];
    last = nowMs;
    const queue = o.queue.read();
    if (!queue.length) return [];
    const rows = o.rows();
    // pass 1 names the PRs whose head age decides (past min_refusals) · their reads are awaited · pass 2 decides on those answers
    const asked: number[] = [];
    decideStaleEvictions({ rows, queue, policy: o.policy, nowMs, headOf: (pr) => { asked.push(pr); return null; }, busy });
    const heads = new Map<number, { head: string; committedMs: number } | null>();
    const together = asked.length > 1 ? await o.headsOf?.([...new Set(asked)]).catch(() => undefined) : undefined;
    for (const pr of asked) { try { heads.set(pr, together?.get(pr) ?? await o.headOf(pr)); } catch { heads.set(pr, null); } }
    // the reads were awaited: decide on the queue as it is NOW — a line re-written meanwhile (another author · a new head) is judged
    // as it stands, and a line whose noted head is not the head that was read stays (its age was not measured)
    const lineHead = (note: string) => note.match(/(?:^|\s)head(?:=|\s+)([a-f0-9]{12,40})\b/i)?.[1]?.toLowerCase();
    const now = o.queue.read();
    const evictions = decideStaleEvictions({ rows, queue: now, policy: o.policy, nowMs, busy, headOf: (pr) => {
      const h = heads.get(pr) ?? null;
      const noted = now.filter((l) => l.pr === pr).map((l) => lineHead(l.note)).filter((x): x is string => !!x);
      return h && noted.every((n) => h.head.startsWith(n)) ? h : null;
    } });
    // under the queue lock: a line leaves only if it is still the line that was judged (PR ⊕ note) — a line re-written by another
    // author between the decision and the take (a new head) stays. No lock door (sims) = the plain take by PR.
    const judged = new Map(evictions.map((e) => [e.pr, e.note]));
    const takeJudged = (prs: readonly number[]): number[] => {
      if (!o.queue.transact) { o.queue.take(prs); const left = new Set(o.queue.read().map((l) => l.pr)); return prs.filter((p) => !left.has(p)); }
      const gone: number[] = [];
      o.queue.transact((before) => {
        gone.length = 0;
        const rows = before.split('\n');
        const keep = rows.filter((row) => {
          const line = row.trim();
          if (!line) return false;
          const bar = line.indexOf('|'); const pr = Number(bar < 0 ? line : line.slice(0, bar)); const note = bar < 0 ? '' : line.slice(bar + 1);
          if (prs.includes(pr) && judged.get(pr) === note) { gone.push(pr); return false; }
          return true;
        });
        return gone.length ? `${keep.join('\n')}${keep.length ? '\n' : ''}` : undefined;
      });
      return [...gone];
    };
    return applyStaleEvictions(evictions, o.policy, {
      take: takeJudged,
      ledger: o.ledger, disposition: o.disposition, ...(o.card ? { card: o.card } : {}),
    }, nowMs);
  };
}

/** Parse JSONL text into rows, reading only lines that can matter to the eviction (cheap pre-filter before JSON.parse). */
export function evictRowsOf(text: string): LedgerRow[] {
  const out: LedgerRow[] = [];
  for (const line of text.split('\n')) {
    if (!line || !(line.includes('"refuse"') || line.includes('"train.loop-backoff"') || line.includes('"train.parked"') || line.includes('"train.stale-evict"'))) continue;
    try { out.push(JSON.parse(line) as LedgerRow); } catch { /* a torn line */ }
  }
  return out;
}
