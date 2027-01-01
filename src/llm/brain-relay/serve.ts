// HQ-ACP-RELAY — `eln brain relay serve`: the HQ process that holds the relayed sessions. 🔗 내부 문서 `WORKER-UNIFY` §20.
// Its own process (not nexus · not eln OP): the vendor CLIs it spawns are its children, so a relay crash or a full relay never
// touches the sessions HQ's own seats run. Listens on the tailnet address only; the bearer is the `brain-relay` secret.
//
// 세 얼굴: 관측 = audit rows (<state>/brain-relay/audit.jsonl ⊕ `brain.relay` log rows) · `eln brain relay status` ·
//          판단 근거 = mix.yaml hq_relay ⊕ the pace factor of each payer ⊕ catalog routes ·
//          수복과 인계 = a refused / failed turn goes back to the capsule as a reason, the capsule falls back to its OpenRouter brain;
//          a capsule that vanished (spot preempted) has its parked turn ended after tool_result_wait_sec.
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { draining, generationProof, isHandoverUrl, pidAlive, PROOF_PARAM, provesGeneration, readAllPeers, readCurrentGen, recordFact, relayBuild, removePeerInfo, residentPolicy, writePeerInfo } from './resident.js';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { makeMissionShipper } from './mission-shipping.js';
import { makeDoctorDoor } from './ask-doctor.js';
import { askPolicy } from '../../kit/ask-doctor/index.js';
import { makePregatePullHandlers } from './pregate-pull.js';
import { RelayAdmission, type PeerOccupancy } from './admission.js';
import { loadBrainDoorPolicy } from '../../kit/brain-door/policy.js';
import { livePacing, curvePayerOf } from '../../kit/resource-facts/llm-mix.js';

/** Same payer/account and plan-window interpretation used by the mix's usage curve. */
export function relayPayerUsagePercent(payer: string): number | null {
  const live = livePacing();
  if (!live) return null;
  const key = live.policy.payers[payer] ?? payer;
  const parent = curvePayerOf(key, live.policy);
  const rows = live.rows.filter(r => key.includes(':') ? r.id === key : r.provider === parent);
  const names = live.policy.planWindows?.[parent];
  const plan = names ? rows.filter(r => names.some(name => r.id === `${parent}:${name}`)) : [];
  const used = (plan.length ? plan : rows).map(r => r.usedPercent).filter((n): n is number => n !== null && Number.isFinite(n));
  return used.length ? (plan.length ? Math.max(...used) : Math.min(...used)) : null;
}

import { RelayCodexAccounts, onCodexAccount } from './codex-accounts.js';
import { nextRelayBrain } from '../../kit/fleet-conductor/mission-brain.js';
import { liveSpotKey } from './spot-key.js';
import { liveRelayPolicy, liveRelayRef, type RelayBackend, type RelayPolicy } from './policy.js';
import { seatPools } from './seats.js';
import { hqRelayToken } from './serve-facts.js';
import type { LLMProvider } from '../types.js';
import { loadClosedPart } from '../../closed-folder.js';
import { BRAIN_RELAY_PATH, makeBrainRelayHandler, tailnetAddress, type BrainRelayDeps, type RelayAuditRow } from './server.js';
import { missionClaim } from './mission-claim.js';

import { acpWorkerEnv } from '../acp-llm/pool.js';
import { banException, claudeLoginId, exceptionRefusal, liveBans, loginBan, type BanList } from '../../kit/brain-door/claude-logins.js';
import type { LoginUsage } from '../../kit/brain-door/ledger.js';
import { claudeFuelPath, readFuel } from '../../kit/review-mix/claude-fuel.js';
import { readLlmUsageSnapshot } from '../../statusline/sources/llm-usage.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';

// The relay uses the process ACP pool with no account overlay. Bound the ledger's own cache:
// caching its answer here as well could double the time before a new ban takes effect.
export function relayClaudeBan(read: (date: Date, maxAgeMs: number) => ReturnType<BanList> = liveBans,
  identify = claudeLoginId, env = acpWorkerEnv, facts: RelayExceptionFacts = liveExceptionFacts) {
  const ask = relayClaudeLogin(read, identify, env);
  // `backend` = the slot that would run the turn · `begun` = the turn already runs: only the row and its model are asked again.
  return (now: number, cacheMs: number, backend?: RelayBackend, begun?: boolean) => {
    const { login, list } = ask(cacheMs);
    const ban = loginBan('claude', login, now, list);
    const exception = ban && backend ? banException('relay', login, now, list) : null;
    if (!exception) return ban;
    const modelRef = facts.model(backend!);
    if (begun && modelRef === `claude:${exception.model}`) return null;
    const usage = facts.usage(login!);
    const why = exceptionRefusal(exception, { nowMs: now, modelRef, usage, overage: !!usage && facts.overage(usage.account, now) });
    return why && `claude:${login} banned · its relay exception refuses: ${why}`;
  };
}

/** The relay's status line for the exception on its login (null = none). */
export function relayClaudeException(read: (date: Date, maxAgeMs: number) => ReturnType<BanList> = liveBans, identify = claudeLoginId, env = acpWorkerEnv) {
  const ask = relayClaudeLogin(read, identify, env);
  return (now: number, cacheMs: number): string | null => {
    const { login, list } = ask(cacheMs);
    const e = banException('relay', login, now, list);
    return e && `claude:${login} relay only · ${e.model} · ${Date.parse(e.until) > now ? 'ends' : 'ended'} ${e.until} · below ${e.weeklyPercent}% of the week`;
  };
}

function relayClaudeLogin(read: (date: Date, maxAgeMs: number) => ReturnType<BanList>, identify: typeof claudeLoginId, env: typeof acpWorkerEnv) {
  return (cacheMs: number): { login: string | null; list: BanList } => {
    const { CLAUDE_CONFIG_DIR: home, HOME } = env();
    return { login: identify({ home: home || '', isDefault: !home }, HOME), list: date => {
      try { return read(date, cacheMs); }
      catch { throw new Error('override list unavailable'); }
    } };
  };
}

/** What the exception is judged on: the model the slot runs, the login's measured windows, and whether a turn on it was paid. */
export interface RelayExceptionFacts {
  model(backend: RelayBackend): string | null;
  usage(login: string): LoginUsage | undefined;
  overage(account: string, now: number): boolean;
}
const liveExceptionFacts: RelayExceptionFacts = {
  model: backend => liveRelayRef(backend).ref,
  usage: login => readLlmUsageSnapshot()?.logins?.find(l => l.provider === 'claude' && l.login === login),
  // the CLI's own rate_limit_event, as the review pool last saved it for this account name
  overage: (account, now) => {
    const sample = readFuel(claudeFuelPath(elanousStateRoot()))[account];
    return !!sample?.overage && Object.values(sample.windows ?? {}).some(w => !!w && w.resetsAt > now);
  },
};

type PaidDoor = NonNullable<BrainRelayDeps['paid']>;
/** Who may spend, and the book of what was spent: our own service (proprietary/brain-relay). A copy without it relays everything but paid batches. */
export interface PaidPart {
  livePaidAuthority(dir: string, policy: () => RelayPolicy): {
    authority: Pick<PaidDoor, 'pass' | 'reserve' | 'settle'>; open: NonNullable<PaidDoor['open']>; passes: { revoke(batch: string): void }; db: { close(): void };
  };
}
export async function paidDoor(dir: string, policy: () => RelayPolicy, part?: PaidPart | null): Promise<{ door?: PaidDoor; close(): void }> {
  const paidPart = part === undefined ? await loadClosedPart<PaidPart>('brain-relay/paid-live') : part;
  if (!paidPart) return { close: () => {} };
  let live: ReturnType<PaidPart['livePaidAuthority']> | undefined;
  const paid = () => live ??= paidPart.livePaidAuthority(dir, policy);
  return { close: () => live?.db.close(), door: {
    pass: (bearer, peer) => bearer.startsWith('ebp_') ? paid().authority.pass(bearer, peer) : null,
    reserve: (batch, backend, messages, opts) => paid().authority.reserve(batch, backend, messages, opts),
    settle: (turn, cost, answer) => paid().authority.settle(turn, cost, answer),
    open: (peer, route, dollars, goals) => paid().open(peer, route, dollars, goals),
    revoke: batch => paid().passes.revoke(batch),
  } };
}

export function relayAuditPath(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { elanousStateDir } = require('../../instance/cli-bin.js') as typeof import('../../instance/cli-bin.js');
  return join(elanousStateDir(), 'brain-relay', 'audit.jsonl');
}

export function appendRelayAudit(row: RelayAuditRow, path = relayAuditPath()): void {
  try { mkdirSync(join(path, '..'), { recursive: true }); appendFileSync(path, `${JSON.stringify(row)}\n`); } catch { /* audit dir unwritable — the log row still lands */ }
  debug.log('brain.relay', 'audit', { ...row }, { level: row.outcome === 'ok' || row.outcome === 'closed' ? 'info' : 'warn' });
}

export { hqRelayToken };

export interface ServeOptions {
  port?: number;
  hostname?: string;
  allowLoopback?: boolean;
  token?: string | null;
  /** the URL capsules reach (written to <state>/brain-relay/url for the fleet conductor) */
  advertise?: string | null;
  gen?: number;
  standby?: boolean;
  overlapMaxMs?: number;
  takeConfirmMs?: number;
  peerHeartbeatMs?: number;
  peerAddress?: (request: Request, remoteAddress: string | null) => string | null;
  onOverlapExit?: (reason: 'idle' | 'ceiling') => void;
  provider?: (ref: string, routeProvider: string) => LLMProvider;
  endSession?: (sessionId: string, reason: string) => number;
  spotKey?: (bearer: string, peer: string) => { backends: readonly string[] } | null;
}

/** Which login a relay backend runs on: the CLI's default home. Claude logins differ in who pays, so theirs is the account's hash (the
 *  name the bans use). codex is absent here: its provider picks an account per request and says which. */
export function relayLogin(backend: string): string | null {
  if (backend === 'codex') return null;
  if (backend !== 'claude') return 'default';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { claudeLoginId } = require('../../kit/brain-door/claude-logins.js') as typeof import('../../kit/brain-door/claude-logins.js');
  const home = process.env.CLAUDE_CONFIG_DIR?.trim();
  return claudeLoginId({ home: home || join(homedir(), '.claude'), isDefault: !home });
}

function bearerMatches(request: Request, token: string): boolean {
  const got = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!got) return false;
  const a = Buffer.from(got); const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

let relayLogSinkRoot: string | null = null;

export async function startBrainRelay(o: ServeOptions = {}): Promise<{ url: string; handoverUrl: string; gen: number; stop: () => void; policy: () => RelayPolicy; exited: Promise<void>; handle: (request: Request) => Promise<Response>; superseded?: boolean }> {
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  const instanceRoot = effectiveInstanceRoot();
  if (relayLogSinkRoot !== instanceRoot) {
    relayLogSinkRoot = instanceRoot;
    const ok = await import('../../domains/standalone-log-sink.js')
      .then((m) => m.registerStandaloneLogSink('brain-relay'))
      .catch(() => false);
    if (!ok) relayLogSinkRoot = null;
  }
  const dir = dirname(relayAuditPath());
  const gen = o.gen ?? 0;
  const currentGen = readCurrentGen(dir);
  let memo: { at: number; policy: RelayPolicy } | null = null;
  const policy = (): RelayPolicy => {
    if (!memo || Date.now() - memo.at > 10_000) {
      const r = liveRelayPolicy();
      if (r.errors.length) debug.log('brain.relay', 'policy-errors', { errors: r.errors }, { level: 'warn' });
      const seated = seatPools(r.policy);
      memo = { at: Date.now(), policy: seated };
      admission?.setPolicy(seated);
    }
    return memo.policy;
  };
  if (o.gen !== undefined && currentGen !== null && currentGen > gen) {
    return { url: '', handoverUrl: '', gen, stop: () => {}, policy, exited: Promise.resolve(), handle: async () => new Response(null, { status: 503 }), superseded: true };
  }
  const startStandby = o.standby === true || (o.gen !== undefined && (currentGen ?? 0) < gen);
  const peerOccupancy = (): PeerOccupancy => {
    const out: { backend: Record<string, number>; payer: Record<string, number>; capsule: Record<string, number>; groups: Record<string, Record<string, number>> } = { backend: {}, payer: {}, capsule: {}, groups: {} };
    for (const p of readAllPeers(dir)) {
      if (p.pid === process.pid || !pidAlive(p.pid)) continue;
      for (const [k, v] of Object.entries(p.occupancy?.backend ?? {})) out.backend[k] = (out.backend[k] ?? 0) + v;
      for (const [k, v] of Object.entries(p.occupancy?.payer ?? {})) out.payer[k] = (out.payer[k] ?? 0) + v;
      for (const [k, v] of Object.entries(p.occupancy?.capsule ?? {})) out.capsule[k] = (out.capsule[k] ?? 0) + v;
      // Older relay generations do not publish group counts; treat their occupied seats conservatively.
      if (!p.occupancy?.groups) {
        for (const [backend, count] of Object.entries(p.occupancy?.backend ?? {})) {
          const groups = out.groups[backend] ??= {};
          groups.spot = (groups.spot ?? 0) + count;
        }
      }
      for (const [backend, groups] of Object.entries(p.occupancy?.groups ?? {})) {
        const totals = out.groups[backend] ??= {};
        for (const [group, count] of Object.entries(groups)) totals[group] = (totals[group] ?? 0) + count;
      }
    }
    return out;
  };
  // eslint-disable-next-line prefer-const
  let admission: RelayAdmission | undefined;
  admission = new RelayAdmission(policy(), {
    claudeBan: relayClaudeBan(),
    claudeException: relayClaudeException(),
    reportQuota(payer, until) {
      try {
        const mix = require('../../kit/resource-facts/llm-mix.js') as typeof import('../../kit/resource-facts/llm-mix.js');
        mix.recordRelayQuota(payer, until);
      } catch { debug.log('brain.relay', 'quota-write-failed', { payer, until }, { level: 'warn' }); }
    },
    payerFactor: (payer) => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { livePoolFactor } = require('../../kit/resource-facts/llm-mix.js') as typeof import('../../kit/resource-facts/llm-mix.js');
        const f = livePoolFactor(payer);
        return typeof f === 'number' ? f : null;
      } catch { return null; }
    },
    payerUsagePercent: relayPayerUsagePercent,
    nearFullPercent: () => {
      const result = loadBrainDoorPolicy();
      if (!result.policy) debug.log('brain.relay', 'brain-door-policy-unreadable', { errors: result.errors }, { level: 'warn' });
      return result.policy?.nearFullPercent ?? null;
    },
    peerOccupancy,
  });
  const token = o.token !== undefined ? o.token : await hqRelayToken();
  if (!token) throw new Error('brain relay: no token — store one with `eln secret set brain-relay` (or ELANOUS_BRAIN_RELAY_TOKEN)');
  const llm = await import('../../llm.js');
  const { getUserConfig } = await import('../../user-config.js');
  // An ACP ref (`claude:…` · `agy:…`) is its own route; any other ref runs on the provider its catalog route names (codex →
  // openai-codex = HQ's subscription and account rotation · grok → the native grok subscription) — never inferred from the id,
  // which would pick an API-key provider for a `gpt-…` id.
  const relayProvider = o.provider ?? ((ref: string, routeProvider: string, account?: string) => {
    const cfg = getUserConfig();
    const provider = llm.getProviderForConfig({ ...cfg, llm: { ...cfg.llm, provider: routeProvider as typeof cfg.llm.provider, model: ref, apiKey: undefined, baseUrl: undefined } }, ref);
    return account ? onCodexAccount(provider, account) : provider;
  });
  const endSessionFn = o.endSession ?? (await import('../acp-llm/provider.js')).endAcpParkedForSession;
  const peers = new WeakMap<Request, string | null>();
  const paid = await paidDoor(dir, policy);
  const start = { ...relayBuild(), pid: process.pid, startedAt: new Date().toISOString() };
  const { codexAccountsNow } = await import('../../oauth/codex-account-store.js');
  const codexAccounts = new RelayCodexAccounts({ accounts: codexAccountsNow, holdPercent: () => policy().codexHoldPercent,
    liveMs: () => (policy().turnTimeoutSec + policy().toolResultWaitSec) * 1000, keepMs: () => policy().codexPinKeepMs, speedWindowMs: () => policy().codexSpeedWindowMs, file: join(dir, 'codex-accounts.json') });
  let pending = 0;
  let yielded = false;
  let takeConfirmed = false;
  let pastCeiling = false;
  let exiting = false;
  let mainServer: ReturnType<typeof Bun.serve> | null = null;
  let handoverServer!: ReturnType<typeof Bun.serve>;
  let handoverUrl = '';
  let ceilingTimer: ReturnType<typeof setTimeout> | null = null;
  let takeConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveExited!: () => void;
  const exited = new Promise<void>(r => { resolveExited = r; });
  const lostParkedKeys = new Map<string, { pid: number; gen: number; handoverUrl: string }>();

  const syncPeer = () => {
    if (exiting) return;
    writePeerInfo(dir, {
      pid: start.pid,
      gen,
      buildId: start.buildId,
      handoverUrl,
      startedAt: start.startedAt,
      mainListening: mainServer !== null,
      running: pending,
      parkedKeys: handler.parkedKeys(),
      occupancy: admission!.occupancy(),
      updatedAt: new Date().toISOString(),
    });
  };

  const finishOverlapExit = (reason: 'idle' | 'ceiling') => {
    if (exiting) return;
    exiting = true;
    clearInterval(timer);
    if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
    if (takeConfirmTimer) { clearTimeout(takeConfirmTimer); takeConfirmTimer = null; }
    removePeerInfo(dir, start.pid);
    recordFact(dir, { event: 'overlap-exit', at: new Date().toISOString(), gen, pid: start.pid, reason });
    const main = mainServer;
    mainServer = null;
    // No answer runs here any more. A client may keep its idle connection open for hours: the process does not wait for that one.
    const closed = Promise.all([handoverServer.stop(false), main ? main.stop(false) : Promise.resolve()]);
    // why: a listener that never reports closed must not keep an answered-out old relay running
    void Promise.race([closed, Bun.sleep(1_000)]).then(() => {
      paid.close();
      o.onOverlapExit?.(reason);
      resolveExited();
    });
  };

  const maybeOverlapExit = () => {
    if (!yielded || !takeConfirmed || exiting) return;
    // past the time for waiting conversations: they ask the new generation, and what is being answered here still ends here
    if (pastCeiling && handler.parkedKeys().length > 0) { handler.endAllParked('relay-swapped-ask-again'); return; }
    // its own turns only: the new generation is busy for as long as there is work
    if (pending === 0 && !admission!.busyHere() && handler.parkedKeys().length === 0) finishOverlapExit(pastCeiling ? 'ceiling' : 'idle');
  };

  const handler = makeBrainRelayHandler({
    start, draining: () => draining(dir),
    policy, admission, token: () => token,
    spotKey: o.spotKey ?? ((bearer, peer) => liveSpotKey(bearer, peer, policy())),
    paid: paid.door,
    hostGroup: liveHostGroup,
    tailnetPeer: (r) => peers.get(r) ?? null,
    refOf: (backend) => {
      const b = policy().backends[backend];
      if (!b || !b.enabled) return null;
      const r = liveRelayRef(b);
      return r.ref && r.provider ? { ref: r.ref, provider: r.provider } : null;
    },
    provider: relayProvider,
    // an account named for this whole process stays the choice
    account: (routeProvider, conversation) => routeProvider === 'openai-codex' && !process.env.ELANOUS_CODEX_ACCOUNT?.trim() ? codexAccounts.pick(conversation) : null,
    accountFull: (account, until) => codexAccounts.full(account, until),
    accountTurn: (account) => codexAccounts.begin(account),
    accountCrowded: (account, restMs, keepMs) => codexAccounts.tooManyAtOnce(account, restMs, keepMs),
    next: (tried, open) => nextRelayBrain(tried, undefined, undefined, undefined, open),
    endSession: (sid, reason) => endSessionFn(sid, reason),
    record: (row) => appendRelayAudit(row),
    accountOf: relayLogin,
    missionClaim: (peer, body) => require('../../agent-mission/hq-mission-claim.js').hqMissionClaim(join(dir, 'mission-claims.sqlite'), peer, body),
    shipMission: makeMissionShipper(),
    workerMissionClaim: (action, goal, branch, owner) => missionClaim(join(instanceRoot, 'brain-relay', 'mission-claims.sqlite'), action, goal, branch, owner),
    askDoctor: makeDoctorDoor(),
    askMaxBytes: () => askPolicy().maxBytes,
    ...makePregatePullHandlers(),
    generations: () => readAllPeers(dir)
      .filter(p => pidAlive(p.pid))
      .sort((a, b) => b.gen - a.gen)
      .map(p => ({ pid: p.pid, gen: p.gen, buildId: p.buildId, mainListening: p.mainListening, running: p.running, parked: p.parkedKeys.length, startedAt: p.startedAt })),
    lookupParkedPeer: (sessionKey) => {
      const lost = lostParkedKeys.get(sessionKey);
      if (lost) {
        lostParkedKeys.delete(sessionKey);
        return { ...lost, alive: false };
      }
      const all = readAllPeers(dir).filter(p => p.pid !== start.pid).sort((a, b) => b.gen - a.gen);
      for (const p of all) {
        if (p.parkedKeys.includes(sessionKey)) return { pid: p.pid, gen: p.gen, handoverUrl: p.handoverUrl, alive: pidAlive(p.pid) };
      }
      return null;
    },
    lookupParkedPeersByPrefix: () => readAllPeers(dir)
      .filter(p => p.pid !== start.pid && pidAlive(p.pid))
      .sort((a, b) => b.gen - a.gen)
      .map(p => ({ pid: p.pid, gen: p.gen, handoverUrl: p.handoverUrl, alive: pidAlive(p.pid) })),
    provePeer: async (p) => {
      if (!isHandoverUrl(p.handoverUrl)) return false;
      const nonce = randomUUID(), u = new URL('/v1/brain/relay/health', p.handoverUrl);
      u.searchParams.set(PROOF_PARAM, nonce);
      // the time an old generation has to answer anything
      const r = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(residentPolicy().takeConfirm) });
      return r.ok && provesGeneration(await r.json() as object, token, nonce, p);
    },
    onParkedLost: (peerPid, sessionKey) => {
      const peer = readAllPeers(dir).find(p => p.pid === peerPid);
      if (peer) {
        for (const k of peer.parkedKeys) {
          if (k !== sessionKey) {
            lostParkedKeys.set(k, { pid: peer.pid, gen: peer.gen, handoverUrl: peer.handoverUrl });
            recordFact(dir, { event: 'session-lost', at: new Date().toISOString(), peerPid, sessionKey: k });
          }
        }
      }
      removePeerInfo(dir, peerPid);
      recordFact(dir, { event: 'session-lost', at: new Date().toISOString(), peerPid, sessionKey });
    },
    onHandoverProxy: (toPeer, sessionKey) => {
      recordFact(dir, { event: 'handover-proxy', at: new Date().toISOString(), fromGen: gen, toGen: toPeer.gen, toPid: toPeer.pid, sessionKey });
    },
    onParkChange: () => { syncPeer(); maybeOverlapExit(); },
  });
  const port = o.port ?? policy().listenPort;
  // Bind to this host's tailnet interface address only (never 0.0.0.0): a packet that reaches the socket came over the tailnet,
  // so a same-range address on another network cannot reach it. No tailnet address and no --hostname = refuse to start.
  const bind = o.hostname ?? tailnetIp();
  if (!bind) throw new Error('brain relay: no tailnet address (`tailscale ip -4`) — pass --hostname <tailnet address> to bind explicitly');
  // an explicit address must be a tailnet one too (0.0.0.0 or a LAN address would widen the door) · loopback only for sims/local try
  if (!tailnetAddress(bind, o.allowLoopback === true)) throw new Error(`brain relay: ${bind} is not a tailnet address${o.allowLoopback ? ' or loopback' : ''} — refusing to listen there`);

  const handle = (req: Request): Promise<Response> => {
    const peer = tailnetAddress(o.peerAddress ? o.peerAddress(req, null) : bind, o.allowLoopback === true);
    peers.set(req, peer);
    pending++;
    return handler.handle(req).finally(() => { pending--; syncPeer(); maybeOverlapExit(); });
  };
  const serveMain = () => Bun.serve({
    port, hostname: bind, idleTimeout: 0,
    fetch(req, srv) {
      const addr = srv.requestIP(req)?.address ?? null;
      const peer = tailnetAddress(addr, o.allowLoopback === true);
      // Only this host can probe its own listener. Remote status still requires the bearer.
      if (peer === bind && req.method === 'GET' && new URL(req.url).pathname === '/v1/brain/relay/health') {
        return Response.json({ pid: start.pid, gen, buildId: start.buildId, startedAt: start.startedAt, mainListening: true, busy: pending > 0 || admission!.busyHere() });
      }
      peers.set(req, peer);
      pending++;
      return handler.handle(req).finally(() => { pending--; syncPeer(); maybeOverlapExit(); });
    },
  });

  const bindMainWithRetry = async () => {
    const startedBind = Date.now();
    let lastErr: unknown;
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        mainServer = serveMain();
        return Date.now() - startedBind;
      } catch (e) {
        lastErr = e;
        if (Date.now() - startedBind >= 5_000) break;
        await Bun.sleep(50); // the old generation is releasing the main port: try the bind again shortly (5 s in all)
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  };

  handoverServer = Bun.serve({
    port: 0, hostname: '127.0.0.1', idleTimeout: 0,
    async fetch(req, srv) {
      const addr = srv.requestIP(req)?.address?.replace(/^::ffff:/, '') ?? '';
      if (addr !== '127.0.0.1' && addr !== '::1') return new Response('forbidden', { status: 403 });
      const u = new URL(req.url);
      if (req.method === 'GET' && u.pathname === '/v1/brain/relay/health') {
        const nonce = u.searchParams.get(PROOF_PARAM)?.slice(0, 64);
        return Response.json({
          pid: start.pid, gen, buildId: start.buildId, version: start.version, startedAt: start.startedAt,
          mainListening: mainServer !== null, busy: pending > 0 || admission!.busyHere(),
          running: pending, parked: handler.parkedKeys().length,
          ...(nonce ? { proof: generationProof(token, nonce, start.pid, gen) } : {}),
        });
      }
      if (req.method === 'POST' && u.pathname === '/v1/brain/relay/handover/yield') {
        if (!bearerMatches(req, token)) return Response.json({ error: { code: 'unauthorized', status: 401 } }, { status: 401 });
        if (mainServer) { const s = mainServer; mainServer = null; s.stop(false); }
        yielded = true;
        takeConfirmed = false;
        if (!ceilingTimer && !pastCeiling) {
          const overlapMaxMs = o.overlapMaxMs ?? residentPolicy().overlapMax;
          ceilingTimer = setTimeout(() => {   // why: a conversation whose tool never comes back must not keep an old build running
            ceilingTimer = null;
            pastCeiling = true;
            maybeOverlapExit();
          }, overlapMaxMs);
          (ceilingTimer as { unref?: () => void }).unref?.();
        }
        if (takeConfirmTimer) clearTimeout(takeConfirmTimer);
        const takeConfirmMs = o.takeConfirmMs ?? residentPolicy().takeConfirm;
        takeConfirmTimer = setTimeout(async () => {
          takeConfirmTimer = null;
          if (exiting || !yielded || takeConfirmed) return;
          yielded = false;
          if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
          pastCeiling = false;
          try {
            if (!mainServer) await bindMainWithRetry();
            recordFact(dir, { event: 'take-confirm-timeout-resume', at: new Date().toISOString(), gen, pid: start.pid });
          } catch (e) {
            recordFact(dir, { event: 'take-confirm-timeout-resume-failed', at: new Date().toISOString(), gen, pid: start.pid, error: String(e) });
          }
          syncPeer();
        }, takeConfirmMs);
        (takeConfirmTimer as { unref?: () => void }).unref?.();
        syncPeer();
        return Response.json({ ok: true, pid: start.pid, gen, mainListening: false });
      }
      if (req.method === 'POST' && u.pathname === '/v1/brain/relay/handover/confirm') {
        if (!bearerMatches(req, token)) return Response.json({ error: { code: 'unauthorized', status: 401 } }, { status: 401 });
        takeConfirmed = true;
        if (takeConfirmTimer) { clearTimeout(takeConfirmTimer); takeConfirmTimer = null; }
        syncPeer();
        const res = Response.json({ ok: true, pid: start.pid, gen });
        queueMicrotask(maybeOverlapExit);
        return res;
      }
      if (req.method === 'POST' && u.pathname === '/v1/brain/relay/handover/take') {
        if (!bearerMatches(req, token)) return Response.json({ error: { code: 'unauthorized', status: 401 } }, { status: 401 });
        if (mainServer) {
          syncPeer();
          return Response.json({ ok: true, pid: start.pid, gen, mainListening: true, url: o.advertise ?? `http://${bind}:${mainServer.port}`, bindMs: 0, start });
        }
        try {
          const bindMs = await bindMainWithRetry();
          yielded = false;
          takeConfirmed = false;
          pastCeiling = false;
          if (takeConfirmTimer) { clearTimeout(takeConfirmTimer); takeConfirmTimer = null; }
          if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
          syncPeer();
          return Response.json({ ok: true, pid: start.pid, gen, mainListening: true, url: o.advertise ?? `http://${bind}:${mainServer!.port}`, bindMs, start });
        } catch (e) {
          return Response.json({ ok: false, error: String((e as Error)?.message ?? e) }, { status: 503 });
        }
      }
      if (req.method === 'POST' && u.pathname === '/v1/brain/relay/handover/resume') {
        if (!bearerMatches(req, token)) return Response.json({ error: { code: 'unauthorized', status: 401 } }, { status: 401 });
        yielded = false;
        takeConfirmed = false;
        pastCeiling = false;
        if (takeConfirmTimer) { clearTimeout(takeConfirmTimer); takeConfirmTimer = null; }
        if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
        try {
          if (!mainServer) await bindMainWithRetry();
          syncPeer();
          return Response.json({ ok: true, pid: start.pid, gen, mainListening: true });
        } catch (e) {
          return Response.json({ ok: false, error: String((e as Error)?.message ?? e) }, { status: 503 });
        }
      }
      // Only a turn of a conversation that waits here, or its end. Every other door is the main listener's.
      if (req.method !== 'POST' || u.pathname !== BRAIN_RELAY_PATH && u.pathname !== `${BRAIN_RELAY_PATH}/close`) return new Response('not found', { status: 404 });
      const forwardedPeer = tailnetAddress(req.headers.get('x-elanous-relay-peer'), o.allowLoopback === true);
      peers.set(req, forwardedPeer);
      pending++;
      return handler.handle(req).finally(() => { pending--; syncPeer(); maybeOverlapExit(); });
    },
  });
  handoverUrl = `http://127.0.0.1:${handoverServer.port}`;
  if (!startStandby) mainServer = serveMain();

  // the URL spot capsules are given: --advertise, else this host's tailnet address (`tailscale ip -4`) and the port
  const advertise = o.advertise !== undefined ? o.advertise : (tailnetAddress(bind) ? `http://${bind}:${mainServer?.port ?? port}` : null);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const facts = require('./serve-facts.js') as typeof import('./serve-facts.js');
  if (advertise && !startStandby) {
    recordFact(dir, { event: 'started', ...start, gen });
    facts.writeRelayUrl(advertise, facts.relayUrlFile(), start.pid, start);
  }
  syncPeer();
  debug.log('brain.relay', 'listening', { port: mainServer?.port ?? port, handoverPort: handoverServer.port, gen, standby: startStandby, hostname: bind, backends: policy().order }, { level: 'info' });
  const { recordRelayMinute, MINUTE_MS } = await import('./capacity.js');
  let lastCap = Date.now();
  const timer = setInterval(() => {
    syncPeer();
    admission!.pumpAll();
    maybeOverlapExit();
    // one book for all generations, kept by the one that has the main port
    if (mainServer && Date.now() - lastCap >= MINUTE_MS) {
      lastCap = Date.now();
      try { recordRelayMinute(admission!, policy()); }
      catch (e) { debug.log('brain.relay', 'capacity-write-failed', { error: String(e) }, { level: 'warn' }); }
    }
  }, o.peerHeartbeatMs ?? 2_000);
  timer.unref();
  return {
    url: advertise ?? `http://${bind}:${mainServer?.port ?? port}`,
    handoverUrl,
    gen,
    exited,
    stop: () => {
      clearInterval(timer);
      if (ceilingTimer) { clearTimeout(ceilingTimer); ceilingTimer = null; }
      if (takeConfirmTimer) { clearTimeout(takeConfirmTimer); takeConfirmTimer = null; }
      removePeerInfo(dir, start.pid);
      if (advertise && !yielded) facts.clearRelayUrl();
      handoverServer.stop(true);
      mainServer?.stop(true);
      paid.close();
      debug.flush();
      resolveExited();
    },
    policy,
    handle,
  };
}

function liveHostGroup(peer: string): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { resourceFacts } = require('../../kit/resource-facts/index.js') as typeof import('../../kit/resource-facts/index.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { isSpotFact } = require('../../kit/resource-facts/spot-fact.js') as typeof import('../../kit/resource-facts/spot-fact.js');
    const match = resourceFacts().hosts.find(h => h.spotProfile?.tailnetIp === peer);
    if (match) return isSpotFact(match) ? 'spot' : 'fixed';
  } catch { /* world ledger unreadable */ }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { seatStateRoot } = require('../../seat/seat-identity.js') as typeof import('../../seat/seat-identity.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { resRoot } = require('../../res-graphs/burst.js') as typeof import('../../res-graphs/burst.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { loadFleet } = require('../../res-graphs/spot-workers.js') as typeof import('../../res-graphs/spot-workers.js');
    const worker = loadFleet(resRoot(process.env.ELANOUS_SEAT_STATE ?? seatStateRoot())).workers.find(w => w.tailnetIp === peer && !w.endedAt);
    if (worker) return worker.market === 'spot' ? 'spot' : 'fixed';
  } catch { /* fleet ledger unreadable */ }
  return null;
}

function tailnetIp(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
    const r = spawnSync('tailscale', ['ip', '-4'], { encoding: 'utf8', timeout: 5000 });
    return (r.stdout ?? '').split('\n').map(x => x.trim()).find(x => tailnetAddress(x)) ?? null;
  } catch { return null; }
}
