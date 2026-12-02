// kit/hq-query-gate — HQ 조회 관문 (HQ-QUERY-GATE · 대표 12-02 11:3x «조회 관문을 둬서 캐시가 쓰이도록 해주세요. cli 를 만들거나
// nexus 를 사용하거나요. git 관련 부하가 여기저기 터지고 있습니다. 원격손들»).
//
// S: ~30 remote hands (msb1 · mbp · minim5 · minih · aws2) reach the federation ledgers through their wrapper
//    (kit/remote-hand · `ssh <hq> eln msg|work|release|checklist …`). Every call was a new bun process on HQ (1–2 s start) that
//    re-read the ledgers and re-derived the git facts (commit times · overlap map · lanes · `eln side ls` for owners' activity).
// C: mshq load 100–210 on 12-02; a shell gate (seat-state hq-eln-gate.sh: `work next` ≤3 at once ⊕ a 45 s cache) only held it.
// Q: how does one read question from 30 hands become one computation on HQ, with the answer the CLI would have printed?
// A: nexus (one resident daemon per HQ) answers the read queries at `GET /hq/q` over the tailnet it already serves
//    (`tailscale serve` → 127.0.0.1:31415 · the ops-board allow rule). A worker thread holds the read model: the git/gh/pane part
//    of a `work next` read is shared for slowTtlSeconds, the ledger part is rebuilt the moment a ledger file changes, the same
//    question asked N times at once is computed once. The answer is the CLI's own stdout ⊕ exit code (`x-eln-exit`) ⊕ its age.
//    Writes stay on the ssh + CLI path: a `work next` that would CLAIM answers 409 and the wrapper runs the real CLI.
//
// 세 얼굴: 관측 = `x-eln-age-ms` ⊕ `x-eln-source` on every answer · GET /hq/q/stats (computations · served · inflight shares)
//          ⊕ debug log `hq.gate` · 판단 근거 = hq-query-gate.yaml (TTLs · budget · the query list) · 수복과 인계 = any
//          non-200 (unknown argv 400 · claim 409 · busy/timeout/wedged 503 · nexus down) → the wrapper's ssh path, unchanged.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const HQ_QUERY_PATH = '/hq/q';
export const HQ_QUERY_STATS_PATH = '/hq/q/stats';

export type HqQueryName = 'work-next' | 'msg-list';

export interface HqGatePolicy {
  readonly slowTtlMs: number;
  readonly ledgerMaxAgeMs: number;
  readonly queryTimeoutMs: number;
  readonly workerWedgeMs: number;
  readonly queries: ReadonlySet<HqQueryName>;
}

/** The guard numbers when the YAML is unreadable — the same as hq-query-gate.yaml (never «no budget»). */
export const FALLBACK_HQ_GATE_POLICY: HqGatePolicy = {
  slowTtlMs: 30_000, ledgerMaxAgeMs: 30_000, queryTimeoutMs: 5_000, workerWedgeMs: 20_000, queries: new Set(['work-next', 'msg-list']),
};

const QUERY_NAMES: readonly HqQueryName[] = ['work-next', 'msg-list'];

function positive(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) throw new Error(`hq-query-gate.yaml: ${field} must be a positive number`);
  return raw;
}

export function parseHqGatePolicy(text: string): HqGatePolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('hq-query-gate.yaml: not a mapping');
  if (raw.version !== 1) throw new Error('hq-query-gate.yaml: version must be 1');
  const queries = Array.isArray(raw.queries) ? raw.queries : [];
  for (const q of queries) if (!QUERY_NAMES.includes(q as HqQueryName)) throw new Error(`hq-query-gate.yaml: unknown query ${String(q)}`);
  return {
    slowTtlMs: positive(raw.slowTtlSeconds, 'slowTtlSeconds') * 1000,
    ledgerMaxAgeMs: positive(raw.ledgerMaxAgeSeconds, 'ledgerMaxAgeSeconds') * 1000,
    queryTimeoutMs: positive(raw.queryTimeoutMs, 'queryTimeoutMs'),
    workerWedgeMs: positive(raw.workerWedgeMs, 'workerWedgeMs'),
    queries: new Set(queries as HqQueryName[]),
  };
}

export const hqGatePolicyPath = (): string => join(import.meta.dir, 'hq-query-gate.yaml');

let memo: { mtimeMs: number; policy: HqGatePolicy } | undefined;
export function liveHqGatePolicy(path: string = hqGatePolicyPath()): HqGatePolicy {
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (memo?.mtimeMs === mtimeMs) return memo.policy;
    const policy = parseHqGatePolicy(readFileSync(path, 'utf8'));
    memo = { mtimeMs, policy };
    return policy;
  } catch { return FALLBACK_HQ_GATE_POLICY; }
}

// ── argv → one query (the wrapper sends the hand's own argv · anything the gate does not know goes to the CLI) ──────────────

export interface WorkNextQuery { readonly query: 'work-next'; readonly seat: string; readonly json: boolean; readonly version?: string; readonly scope?: string }
export interface MsgListQuery { readonly query: 'msg-list'; readonly argv: readonly string[] }
export type HqQuery = WorkNextQuery | MsgListQuery;

const SEAT = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const VALUE = /^[A-Za-z0-9._:@/+-]{1,128}$/;

/** `--flag value` and `--flag=value` → pairs; a bare `--flag` = true. Null = a positional or an unsafe value (→ CLI). */
function flags(rest: readonly string[], withValue: ReadonlySet<string>, bare: ReadonlySet<string>): Map<string, string | true> | null {
  const out = new Map<string, string | true>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) return null;
    const eq = a.indexOf('=');
    const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
    if (bare.has(name) && eq < 0) { out.set(name, true); continue; }
    if (!withValue.has(name)) return null;
    const value = eq > 0 ? a.slice(eq + 1) : rest[++i];
    if (value === undefined || !VALUE.test(value)) return null;
    out.set(name, value);
  }
  return out;
}

/**
 * The hand's argv (`work next …` / `msg list …`) and its seat → the query the gate answers, or `{ refuse }` (the wrapper
 * then runs the CLI over ssh). Pure. Only the flags the CLI documents; a remote thread (`--thread host:id`) is the CLI's.
 */
export function parseHqQuery(argv: readonly string[], seatRaw: string, policy: HqGatePolicy = FALLBACK_HQ_GATE_POLICY): HqQuery | { refuse: string } {
  const [a0, a1, ...rest] = argv;
  if (a0 === 'work' && a1 === 'next') {
    if (!policy.queries.has('work-next')) return { refuse: 'work-next is off (hq-query-gate.yaml queries)' };
    const f = flags(rest, new Set(['seat', 'version', 'scope']), new Set(['json']));
    if (!f) return { refuse: 'work next: an argument the gate does not read' };
    const seat = (typeof f.get('seat') === 'string' ? f.get('seat') as string : seatRaw).trim().toUpperCase();
    if (!SEAT.test(seat)) return { refuse: 'work next: no seat' };
    const version = f.get('version'); const scope = f.get('scope');
    return { query: 'work-next', seat, json: f.get('json') === true, ...(typeof version === 'string' ? { version } : {}), ...(typeof scope === 'string' ? { scope } : {}) };
  }
  if (a0 === 'msg' && a1 === 'list') {
    if (!policy.queries.has('msg-list')) return { refuse: 'msg-list is off (hq-query-gate.yaml queries)' };
    const f = flags(rest, new Set(['to', 'thread', 'after', 'limit']), new Set(['all', 'json']));
    if (!f) return { refuse: 'msg list: an argument the gate does not read' };
    const thread = f.get('thread');
    if (typeof thread === 'string' && thread.includes(':')) return { refuse: 'msg list: a remote thread (host:id) is the CLI\'s' };
    if (!f.has('to') && !f.has('thread')) return { refuse: 'msg list: --to or --thread' };
    const out: string[] = [];
    for (const [k, v] of f) out.push(v === true ? `--${k}` : `--${k}=${v}`);
    return { query: 'msg-list', argv: out };
  }
  return { refuse: `not a gate query: ${[a0, a1].filter(Boolean).join(' ') || '(empty)'}` };
}

/** One key per identical question (the in-flight share). */
export function hqQueryKey(q: HqQuery): string {
  return q.query === 'work-next' ? `work-next|${q.seat}|${q.json ? 1 : 0}|${q.version ?? ''}|${q.scope ?? ''}` : `msg-list|${q.argv.join(' ')}`;
}

// ── the answer ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the read model gives back for one query. `needs-cli` = the CLI must run (a claim would be written). */
export type HqAnswer =
  | { readonly kind: 'answered'; readonly code: number; readonly stdout: string; readonly stderr: string; readonly ageMs: number; readonly source: string }
  | { readonly kind: 'needs-cli'; readonly why: string; readonly ageMs: number };

export interface HqGateStats {
  computed: number;
  shared: number;
  answered: number;
  needsCli: number;
  refused: number;
  failed: number;
  inflight: number;
  /** the read model's own counters (worker) — slow builds · ledger builds */
  model?: Record<string, number>;
}

export interface HqGateDeps {
  /** Run one query in the read model (the worker in nexus · a fake in tests). */
  readonly run: (q: HqQuery, timeoutMs: number) => Promise<HqAnswer>;
  readonly policy?: () => HqGatePolicy;
  readonly modelStats?: () => Promise<Record<string, number> | undefined>;
  readonly log?: (event: string, fields: Record<string, unknown>) => void;
}

function text(status: number, body: string, headers: Record<string, string> = {}): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers } });
}

/**
 * The `GET /hq/q` handler: `?seat=<SEAT>&a=<argv0>&a=<argv1>…` → 200 with the CLI's stdout, `x-eln-exit` (exit code),
 * `x-eln-stderr-b64`, `x-eln-age-ms`, `x-eln-source` · 400 not a gate query · 409 needs the CLI · 503 busy/timeout.
 * Identical questions in flight share one computation. The caller (http-server) has already checked tailnet/loopback.
 */
export function createHqGate(deps: HqGateDeps): { handle(req: Request): Promise<Response>; stats(): HqGateStats } {
  const inflight = new Map<string, Promise<HqAnswer>>();
  const s: HqGateStats = { computed: 0, shared: 0, answered: 0, needsCli: 0, refused: 0, failed: 0, inflight: 0 };
  const policyOf = deps.policy ?? (() => liveHqGatePolicy());
  const log = deps.log ?? (() => { /* quiet */ });
  return {
    stats: () => ({ ...s, inflight: inflight.size }),
    async handle(req) {
      const url = new URL(req.url, 'http://local');
      if (req.method !== 'GET') return text(405, 'method not allowed\n');
      if (url.pathname === HQ_QUERY_STATS_PATH) {
        const model = await deps.modelStats?.().catch(() => undefined);
        return new Response(JSON.stringify({ ...s, inflight: inflight.size, ...(model ? { model } : {}) }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      }
      const policy = policyOf();
      const q = parseHqQuery(url.searchParams.getAll('a'), url.searchParams.get('seat') ?? '', policy);
      if ('refuse' in q) { s.refused++; return text(400, `${q.refuse}\n`); }
      const key = hqQueryKey(q);
      let p = inflight.get(key);
      if (p) s.shared++;
      else {
        s.computed++;
        p = deps.run(q, policy.queryTimeoutMs).finally(() => { inflight.delete(key); });
        inflight.set(key, p);
      }
      let a: HqAnswer;
      try { a = await p; } catch (e) {
        s.failed++;
        log('query-failed', { key, error: e instanceof Error ? e.message : String(e) });
        return text(503, `hq gate: ${e instanceof Error ? e.message : String(e)}\n`);
      }
      if (a.kind === 'needs-cli') { s.needsCli++; return text(409, `${a.why}\n`, { 'x-eln-age-ms': String(Math.round(a.ageMs)) }); }
      s.answered++;
      return text(200, a.stdout, {
        'x-eln-exit': String(a.code),
        'x-eln-stderr-b64': Buffer.from(a.stderr, 'utf8').toString('base64'),
        'x-eln-age-ms': String(Math.round(a.ageMs)),
        'x-eln-source': a.source,
      });
    },
  };
}

// ── peer rule (the ops-board rule: a tailnet or loopback peer AND a tailnet or loopback Host) ───────────────────────────────

const TAILNET_V4 = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
export function tailnetOrLoopback(peerAddress: string | undefined, host: string): boolean {
  const tailnetPeer = peerAddress !== undefined && (TAILNET_V4.test(peerAddress) || /^fd7a:115c:a1e0:/i.test(peerAddress));
  const localPeer = peerAddress === '127.0.0.1' || peerAddress === '::1' || peerAddress === '::ffff:127.0.0.1';
  const tailnetHost = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?::\d+)?$/.test(host)
    || /^\[fd7a:115c:a1e0:[0-9a-f:]+\](?::\d+)?$/i.test(host)
    || /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(?::\d+)?$/i.test(host);
  const localHost = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host) || /^\[::1\](?::\d+)?$/.test(host);
  return (tailnetPeer || localPeer) && (tailnetHost || localHost);
}
