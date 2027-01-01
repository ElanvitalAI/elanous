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
// HQ-CLI-RESIDENT (0.4.5 P0 · 12-04 gcp1 load 89–110): ~9 of 32 cores were fresh bun processes of 1–2 s start each (10–90 per
//    minute: `work next` from hand tabs · `work hq-tool` and `release checklist status` from remote hands over ssh · timers).
//    A: the installed launcher (bin/hq-fast.sh, sourced before bun) asks this gate on loopback first, so an HQ-local caller is
//    answered by nexus without a process · the gate also answers the remote hands' ledger door (`work hq-tool` — the same
//    runHqToolDoor, its own thread so a slow walk never holds it) · a miss of any kind runs the CLI exactly as before.
//
// 세 얼굴: 관측 = `x-eln-age-ms` ⊕ `x-eln-source` on every answer · GET /hq/q/stats (computations · served · inflight shares)
//          ⊕ debug log `hq.gate` · 판단 근거 = hq-query-gate.yaml (TTLs · budget · the query list) · 수복과 인계 = any
//          non-200 (unknown argv 400 · claim 409 · busy/timeout/wedged 503 · nexus down) → the wrapper's ssh path, unchanged.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { reportHandReads } from '../remote-hand/read-facts.js';
import { isHqWrite } from '../remote-hand/hq-ledger.js';

export const HQ_QUERY_PATH = '/hq/q';
export const HQ_QUERY_STATS_PATH = '/hq/q/stats';

export type HqQueryName = 'side-ls' | 'checklist-status' | 'work-next' | 'msg-list' | 'hq-tool';

/** HQ-CLI-RESIDENT — the two threads of the gate: `walk` = the work-next read model (a walk can take seconds) · `door` = msg list
 *  and the remote hands' ledger door (one ledger op each). A slow walk never holds a door call behind it. */
export type HqGateLane = 'walk' | 'door';
export const laneOf = (q: { readonly query: HqQueryName }): HqGateLane => (q.query === 'work-next' ? 'walk' : 'door');

export interface HqGatePolicy {
  readonly tickMs: number;
  readonly maxAgeMs: number;
  readonly freshWaitMs: number;
  readonly memoryBytes: number;
  readonly hostReadSeconds: number;
  readonly hostStaleSeconds: number;
  readonly cliStartsPerMinute: number;
  readonly mailGatherMs: number;
  readonly mailWaitMs: number;
  readonly slowTtlMs: number;
  readonly ledgerMaxAgeMs: number;
  readonly queryTimeoutMs: number;
  readonly workerWedgeMs: number;
  readonly queries: ReadonlySet<HqQueryName>;
  /** HQ-CLI-RESIDENT — door runtimes the gate leaves to the CLI (a call that waits, e.g. msg_ask up to 300 s). */
  readonly hqToolRefuse: ReadonlySet<string>;
}

/** The guard numbers when the YAML is unreadable — the same as hq-query-gate.yaml (never «no budget»). */
export const FALLBACK_HQ_GATE_POLICY: HqGatePolicy = {
  tickMs: 3000, maxAgeMs: 10000, freshWaitMs: 4000, memoryBytes: 64 << 20,
  hostReadSeconds: 30, hostStaleSeconds: 300, cliStartsPerMinute: 8, mailGatherMs: 150, mailWaitMs: 750,
  slowTtlMs: 60_000, ledgerMaxAgeMs: 30_000, queryTimeoutMs: 5_000, workerWedgeMs: 120_000,
  queries: new Set(['work-next', 'msg-list', 'hq-tool', 'side-ls', 'checklist-status']), hqToolRefuse: new Set(['msg_ask']),
};

const QUERY_NAMES: readonly HqQueryName[] = ['work-next', 'msg-list', 'hq-tool', 'side-ls', 'checklist-status'];

function positive(raw: unknown, field: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) throw new Error(`hq-query-gate.yaml: ${field} must be a positive number`);
  return raw;
}

export function parseHqGatePolicy(text: string): HqGatePolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('hq-query-gate.yaml: not a mapping');
  if (raw.version !== 1) throw new Error('hq-query-gate.yaml: version must be 1');
  const queries = Array.isArray(raw.queries) ? raw.queries : QUERY_NAMES;
  for (const q of queries) if (!QUERY_NAMES.includes(q as HqQueryName)) throw new Error(`hq-query-gate.yaml: unknown query ${String(q)}`);
  const refuse = raw.hqToolRefuse === undefined ? [] : raw.hqToolRefuse;
  if (!Array.isArray(refuse) || refuse.some((r) => typeof r !== 'string' || !RUNTIME.test(r))) throw new Error('hq-query-gate.yaml: hqToolRefuse must be a list of runtime ids');
  const bounded = (key: keyof HqGatePolicy, min: number, max: number) => {
    const n = raw[key] ?? FALLBACK_HQ_GATE_POLICY[key];
    return Math.max(min, Math.min(max, Math.floor(positive(n, key))));
  };
  return {
    tickMs: bounded('tickMs', 100, 60000),
    maxAgeMs: bounded('maxAgeMs', 100, 300000),
    freshWaitMs: bounded('freshWaitMs', 10, 30000),
    memoryBytes: bounded('memoryBytes', 1024, 512 << 20),
    hostReadSeconds: bounded('hostReadSeconds', 1, 120),
    hostStaleSeconds: bounded('hostStaleSeconds', 1, 600),
    cliStartsPerMinute: bounded('cliStartsPerMinute', 1, 12),
    mailGatherMs: bounded('mailGatherMs', 1, 500),
    mailWaitMs: bounded('mailWaitMs', 1, 1500),
    slowTtlMs: positive(raw.slowTtlSeconds, 'slowTtlSeconds') * 1000,
    ledgerMaxAgeMs: positive(raw.ledgerMaxAgeSeconds, 'ledgerMaxAgeSeconds') * 1000,
    queryTimeoutMs: bounded('queryTimeoutMs', 10, 60000),
    workerWedgeMs: positive(raw.workerWedgeMs, 'workerWedgeMs'),
    queries: new Set(queries as HqQueryName[]),
    hqToolRefuse: new Set(refuse as string[]),
  };
}

export const hqGatePolicyPath = (): string => join(import.meta.dir, 'hq-query-gate.yaml');

let memo: { path: string; mtimeMs: number; policy: HqGatePolicy } | undefined;
export function liveHqGatePolicy(path: string = hqGatePolicyPath()): HqGatePolicy {
  try {
    const mtimeMs = statSync(path).mtimeMs;
    if (memo?.path === path && memo.mtimeMs === mtimeMs) return memo.policy;
    const policy = parseHqGatePolicy(readFileSync(path, 'utf8'));
    memo = { path, mtimeMs, policy };
    return policy;
  } catch { return FALLBACK_HQ_GATE_POLICY; }
}

// ── argv → one query (the wrapper sends the hand's own argv · anything the gate does not know goes to the CLI) ──────────────

export interface WorkNextQuery { readonly query: 'work-next'; readonly seat: string; readonly json: boolean; readonly version?: string; readonly scope?: string; readonly handModel?: string }
export interface MsgListQuery { readonly query: 'msg-list'; readonly argv: readonly string[] }
/** HQ-CLI-RESIDENT — `work hq-tool <runtime> --args-b64 … [--surface …] [--request-id …]` (the remote hands' ledger door,
 *  kit/remote-hand/hq-tool-door) under the seat and calling host the wrapper fixed on HQ. */
export interface HqToolQuery {
  readonly query: 'hq-tool'; readonly seat: string; readonly host: string; readonly runtime: string; readonly argsB64: string;
  readonly surface?: string; readonly requestId?: string;
}
export type ViewQuery = { query: 'side-ls' | 'checklist-status'; version?: string; owner?: string; json?: boolean; fresh?: boolean };
export type HqQuery = ViewQuery | WorkNextQuery | MsgListQuery | HqToolQuery;

const SEAT = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const VALUE = /^[A-Za-z0-9._:@/+-]{1,128}$/;
const RUNTIME = /^[A-Za-z0-9_-]{1,64}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
// Source: a door call's args are one tool request (a msg_post body is the largest) — 48 KiB of base64 rides a GET with room
// under Bun's URL limit; a longer one takes the CLI path unchanged.
const ARGS_B64 = /^[A-Za-z0-9+/=]{0,49152}$/;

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
export function parseHqQuery(argv: readonly string[], seatRaw: string, policy: HqGatePolicy = FALLBACK_HQ_GATE_POLICY, hostRaw = '', modelRaw?: string): HqQuery | { refuse: string } {
  const [a0, a1, ...rest] = argv;
  if (a0 === 'side' && a1 === 'ls' && rest.length === 1 && rest[0] === '--json' && policy.queries.has('side-ls'))
    return { query: 'side-ls' };
  if (a0 === 'release' && a1 === 'checklist' && rest[0] === 'status' && policy.queries.has('checklist-status')) {
    const f = flags(rest.slice(1), new Set(['version', 'owner']), new Set(['json']));
    if (f) return { query: 'checklist-status', owner: f.get('owner') as string | undefined, version: f.get('version') as string | undefined, json: f.has('json') };
  }
  if (a0 === 'work' && a1 === 'hq-tool') {
    if (!policy.queries.has('hq-tool')) return { refuse: 'hq-tool is off (hq-query-gate.yaml queries)' };
    const [runtime, ...more] = rest;
    if (!runtime || !RUNTIME.test(runtime)) return { refuse: 'hq-tool: no runtime' };
    if (policy.hqToolRefuse.has(runtime)) return { refuse: `hq-tool: ${runtime} stays on the CLI (hq-query-gate.yaml hqToolRefuse)` };
    const out: { argsB64?: string; surface?: string; requestId?: string } = {};
    for (let i = 0; i < more.length; i++) {
      const a = more[i]!;
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(0, eq) : a;
      const value = eq > 0 ? a.slice(eq + 1) : more[++i];
      if (value === undefined) return { refuse: 'hq-tool: an argument the gate does not read' };
      if (name === '--args-b64' && ARGS_B64.test(value)) out.argsB64 = value;
      else if (name === '--surface' && RUNTIME.test(value)) out.surface = value;
      else if (name === '--request-id' && VALUE.test(value)) out.requestId = value;
      else return { refuse: 'hq-tool: an argument the gate does not read' };
    }
    if (out.argsB64 === undefined) return { refuse: 'hq-tool: no --args-b64' };
    const seat = seatRaw.trim().toUpperCase();
    const host = hostRaw.trim();
    // The door refuses a call without the wrapper's two marks — the CLI path prints that refusal (never answered here).
    if (!SEAT.test(seat) || !HOST.test(host)) return { refuse: 'hq-tool: no seat or calling host (the wrapper\'s marks)' };
    return { query: 'hq-tool', seat, host, runtime, argsB64: out.argsB64, ...(out.surface ? { surface: out.surface } : {}), ...(out.requestId ? { requestId: out.requestId } : {}) };
  }
  if (a0 === 'work' && a1 === 'next') {
    if (!policy.queries.has('work-next')) return { refuse: 'work-next is off (hq-query-gate.yaml queries)' };
    const f = flags(rest, new Set(['seat', 'version', 'scope']), new Set(['json']));
    if (!f) return { refuse: 'work next: an argument the gate does not read' };
    const seat = (typeof f.get('seat') === 'string' ? f.get('seat') as string : seatRaw).trim().toUpperCase();
    if (!SEAT.test(seat)) return { refuse: 'work next: no seat' };
    if (modelRaw !== undefined && !VALUE.test(modelRaw)) return { refuse: 'work next: invalid observed model' };
    const version = f.get('version'); const scope = f.get('scope');
    return { query: 'work-next', seat, json: f.get('json') === true, ...(typeof version === 'string' ? { version } : {}), ...(typeof scope === 'string' ? { scope } : {}), ...(modelRaw !== undefined ? { handModel: modelRaw } : {}) };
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

let unshared = 0;
/** One key per identical question (the in-flight share). A door WRITE is never shared — each call is its own op. */
export function hqQueryKey(q: HqQuery): string {
  if (q.query === 'work-next') return `work-next|${q.seat}|${q.json ? 1 : 0}|${q.version ?? ''}|${q.scope ?? ''}|${q.handModel ?? ''}`;
  if (q.query === 'msg-list') return `msg-list|${q.argv.join(' ')}`;
  if (q.query !== 'hq-tool') return JSON.stringify([q.query, q.version, q.json, q.owner]);
  if (isHqWrite(q.runtime)) return `hq-tool|write|${++unshared}`;
  return `hq-tool|${q.seat}|${q.runtime}|${q.surface ?? ''}|${q.argsB64}`;
}

// ── the answer ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the read model gives back for one query. `needs-cli` = the CLI must run (a claim would be written). */
export type HqAnswer =
  | { readonly kind: 'answered'; readonly code: number; readonly stdout: string; readonly stderr: string; readonly ageMs: number; readonly source: string; readonly offsets?: string; readonly asOf?: number }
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
  readonly watchBell?: (seat: string, ring: () => void) => () => void;
  /** Run one query in the read model (the worker in nexus · a fake in tests). */
  readonly run: (q: HqQuery, timeoutMs: number) => Promise<HqAnswer>;
  readonly policy?: () => HqGatePolicy;
  readonly modelStats?: () => Promise<Record<string, number> | undefined>;
  readonly log?: (event: string, fields: Record<string, unknown>) => void;
  /** HQ-CLI-RESIDENT — this nexus's state root (realpath). A caller that names its state root (`state=` · the launcher does) is
   *  answered only when it is the same universe; another (a test HOME · a config dir) gets 400 and runs its own CLI. */
  readonly stateRoot?: () => string;
}

function sameRoot(a: string, b: string): boolean {
  const norm = (p: string): string => { try { return realpathSync(p); } catch { return p.replace(/\/+$/, ''); } };
  return norm(a) === norm(b);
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
  // One host poll carries independent door calls. Never share a seat's answer or lose a write id.
  async function mail(url: URL, policy: HqGatePolicy): Promise<Response> {
    const rows = url.searchParams.getAll('mail');
    if (rows.length > 64) return text(400, 'Too many seats');
    const queries: HqToolQuery[] = [];
    for (const row of rows) {
      const parts = row.split(':');
      if (parts.length !== 4) return text(400, 'Invalid mail envelope');
      const [seat, args, surface, id] = parts;
      const q = parseHqQuery(['work', 'hq-tool', 'seat-mail-rest', '--args-b64', args ?? '', '--surface', surface ?? '',
        ...(id ? ['--request-id', id] : [])], seat ?? '', policy, url.searchParams.get('host') ?? '');
      if ('refuse' in q || q.query !== 'hq-tool') return text(400, 'Invalid mail query');
      queries.push(q);
    }
    const stops: (() => void)[] = [];
    const started = Date.now();
    try {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, policy.mailWaitMs);
        stops.push(() => clearTimeout(timer));
        if (deps.watchBell) for (const q of queries) stops.push(deps.watchBell(q.seat, resolve));
      });
    } catch { /* a broken bell still gets a snapshot */ }
    finally { for (const stop of stops) stop(); }
    const lines = await Promise.all(queries.map(async q => {
      s.computed++;
      try {
        const a = await deps.run(q, Math.max(1, policy.queryTimeoutMs - (Date.now() - started)));
        if (a.kind === 'answered') {
          s.answered++;
          return a.code + ' ' + Buffer.from(a.stdout).toString('base64');
        }
      } catch (error) { log('mail-failed', { seat: q.seat, error: String(error) }); }
      s.failed++;
      return 'retry';
    }));
    return text(200, lines.join('\n') + '\n', { 'x-eln-mail': String(lines.length) });
  }
  return {
    stats: () => ({ ...s, inflight: inflight.size }),
    async handle(req) {
      const url = new URL(req.url, 'http://local');
      if (req.method !== 'GET') return text(405, 'method not allowed\n');
      if (url.pathname === HQ_QUERY_STATS_PATH) {
        const model = await deps.modelStats?.().catch(() => undefined);
        return new Response(JSON.stringify({ ...s, inflight: inflight.size, ...(model ? { model } : {}) }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
      }
      const state = url.searchParams.get('state');
      if (state !== null && deps.stateRoot && !sameRoot(state, deps.stateRoot())) { s.refused++; return text(400, 'another universe: this gate answers its own state root only\n'); }
      const policy = policyOf();
      if (url.searchParams.has('mail')) return mail(url, policy);
      const argv = url.searchParams.getAll('a');
      const q = parseHqQuery(argv, url.searchParams.get('seat') ?? '', policy, url.searchParams.get('host') ?? '', url.searchParams.get('handModel') ?? undefined);
      if ('refuse' in q) { s.refused++; return text(['work claim', 'decisions raise', 'release checklist'].includes(argv.slice(0, 2).join(' ')) ? 409 : 400, `${q.refuse}\n`); }
      const deadline = Number(req.headers.get('x-eln-deadline-ms'));
      const count = Number(url.searchParams.get('sshFallbacks'));
      if (deps.stateRoot && url.searchParams.has('sshFallbacks') && Number.isSafeInteger(count) && count >= 0) {
        const seat = url.searchParams.get('seat') ?? '', host = url.searchParams.get('host') ?? '';
        if (SEAT.test(seat) && HOST.test(host)) reportHandReads(deps.stateRoot(), seat, host, count);
      }
      // Leave the caller time to start its real CLI after a worker timeout.
      const remaining = Number.isFinite(deadline) && deadline > 0 ? Math.max(1, deadline - Date.now() - 2_000) : Infinity;
      const fresh = (q.query === 'side-ls' || q.query === 'checklist-status') && url.searchParams.get('fresh') === '1';
      if (fresh) q.fresh = true;
      const key = fresh ? `fresh:${++unshared}` : hqQueryKey(q);
      let p = inflight.get(key);
      if (p) s.shared++;
      else {
        s.computed++;
        p = deps.run(q, Math.min(remaining, fresh ? Math.min(policy.freshWaitMs, policy.queryTimeoutMs) : policy.queryTimeoutMs)).finally(() => { inflight.delete(key); });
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
        'x-eln-as-of': String(a.asOf ?? Date.now() - a.ageMs),
        'x-eln-source-offsets': a.offsets ?? '{}',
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
