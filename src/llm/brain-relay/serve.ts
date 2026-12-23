// HQ-ACP-RELAY — `eln brain relay serve`: the HQ process that holds the relayed sessions. 🔗 내부 문서 `WORKER-UNIFY` §20.
// Its own process (not nexus · not eln OP): the vendor CLIs it spawns are its children, so a relay crash or a full relay never
// touches the sessions HQ's own seats run. Listens on the tailnet address only; the bearer is the `brain-relay` secret.
//
// 세 얼굴: 관측 = audit rows (<state>/brain-relay/audit.jsonl ⊕ `brain.relay` log rows) · `eln brain relay status` ·
//          판단 근거 = mix.yaml hq_relay ⊕ the pace factor of each payer ⊕ catalog routes ·
//          수복과 인계 = a refused / failed turn goes back to the capsule as a reason, the capsule falls back to its OpenRouter brain;
//          a capsule that vanished (spot preempted) has its parked turn ended after tool_result_wait_sec.
import { appendFileSync, mkdirSync } from 'node:fs';
import { draining, recordFact, relayBuild } from './resident.js';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { makeMissionShipper } from './mission-shipping.js';
import { makeDoctorDoor } from './ask-doctor.js';
import { askPolicy } from '../../kit/ask-doctor/index.js';
import { makePregatePullHandlers } from './pregate-pull.js';
import { RelayCodexAccounts, onCodexAccount } from './codex-accounts.js';
import { RelayAdmission } from './admission.js';
import { nextRelayBrain } from '../../kit/fleet-conductor/mission-brain.js';
import { liveSpotKey } from './spot-key.js';
import { liveRelayPolicy, liveRelayRef, type RelayPolicy } from './policy.js';
import { seatPools } from './seats.js';
import { makeBrainRelayHandler, tailnetAddress, type RelayAuditRow } from './server.js';

export function relayAuditPath(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { elanousStateDir } = require('../../instance/cli-bin.js') as typeof import('../../instance/cli-bin.js');
  return join(elanousStateDir(), 'brain-relay', 'audit.jsonl');
}

export function appendRelayAudit(row: RelayAuditRow, path = relayAuditPath()): void {
  try { mkdirSync(join(path, '..'), { recursive: true }); appendFileSync(path, `${JSON.stringify(row)}\n`); } catch { /* audit dir unwritable — the log row still lands */ }
  debug.log('brain.relay', 'audit', { ...row }, { level: row.outcome === 'ok' || row.outcome === 'closed' ? 'info' : 'warn' });
}

/** The relay token on HQ: the env (a supervisor that injects it) or the secret store item `brain-relay`. Never printed. */
export async function hqRelayToken(): Promise<string | null> {
  const env = process.env.ELANOUS_BRAIN_RELAY_TOKEN?.trim();
  if (env) return env;
  try {
    const secrets = await import('../../nexus/config/secrets/index.js');
    secrets.selectBackendFromConfig();
    for (const id of ['brain-relay', 'ELANOUS_BRAIN_RELAY_TOKEN']) {
      const v = await secrets.getSecretAsync(id);
      if (v?.trim()) return v.trim();
    }
  } catch { /* store unreadable */ }
  return null;
}

export interface ServeOptions { port?: number; hostname?: string; allowLoopback?: boolean; token?: string | null; /** the URL capsules reach (written to <state>/brain-relay/url for the fleet conductor) */ advertise?: string | null }

export async function startBrainRelay(o: ServeOptions = {}): Promise<{ url: string; stop: () => void; policy: () => RelayPolicy }> {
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
  // eslint-disable-next-line prefer-const
  let admission: RelayAdmission | undefined;
  admission = new RelayAdmission(policy(), {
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
  });
  const token = o.token !== undefined ? o.token : await hqRelayToken();
  if (!token) throw new Error('brain relay: no token — store one with `eln secret set brain-relay` (or ELANOUS_BRAIN_RELAY_TOKEN)');
  const llm = await import('../../llm.js');
  const { getUserConfig } = await import('../../user-config.js');
  // An ACP ref (`claude:…` · `agy:…`) is its own route; any other ref runs on the provider its catalog route names (codex →
  // openai-codex = HQ's subscription and account rotation · grok → the native grok subscription) — never inferred from the id,
  // which would pick an API-key provider for a `gpt-…` id.
  const relayProvider = (ref: string, routeProvider: string, account?: string) => {
    const cfg = getUserConfig();
    const provider = llm.getProviderForConfig({ ...cfg, llm: { ...cfg.llm, provider: routeProvider as typeof cfg.llm.provider, model: ref, apiKey: undefined, baseUrl: undefined } }, ref);
    return account ? onCodexAccount(provider, account) : provider;
  };
  const { endAcpParkedForSession } = await import('../acp-llm/provider.js');
  const peers = new WeakMap<Request, string | null>();
  const dir = dirname(relayAuditPath());
  const start = { ...relayBuild(), pid: process.pid, startedAt: new Date().toISOString() };
  const { codexAccountsNow } = await import('../../oauth/codex-account-store.js');
  const codexAccounts = new RelayCodexAccounts({ accounts: codexAccountsNow, holdPercent: () => policy().codexHoldPercent,
    liveMs: () => (policy().turnTimeoutSec + policy().toolResultWaitSec) * 1000, keepMs: () => policy().codexPinKeepMs, file: join(dir, 'codex-accounts.json') });
  let pending = 0;
  const handler = makeBrainRelayHandler({
    start, draining: () => draining(dir),
    policy, admission, token: () => token,
    spotKey: (bearer, peer) => liveSpotKey(bearer, peer, policy()),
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
    next: (tried) => nextRelayBrain(tried),
    endSession: (sid, reason) => endAcpParkedForSession(sid, reason),
    record: (row) => appendRelayAudit(row),
    shipMission: makeMissionShipper(),
    askDoctor: makeDoctorDoor(),
    askMaxBytes: () => askPolicy().maxBytes,
    ...makePregatePullHandlers(),
  });
  const port = o.port ?? policy().listenPort;
  // Bind to this host's tailnet interface address only (never 0.0.0.0): a packet that reaches the socket came over the tailnet,
  // so a same-range address on another network cannot reach it. No tailnet address and no --hostname = refuse to start.
  const bind = o.hostname ?? tailnetIp();
  if (!bind) throw new Error('brain relay: no tailnet address (`tailscale ip -4`) — pass --hostname <tailnet address> to bind explicitly');
  // an explicit address must be a tailnet one too (0.0.0.0 or a LAN address would widen the door) · loopback only for sims/local try
  if (!tailnetAddress(bind, o.allowLoopback === true)) throw new Error(`brain relay: ${bind} is not a tailnet address${o.allowLoopback ? ' or loopback' : ''} — refusing to listen there`);
  const server = Bun.serve({
    port, hostname: bind, idleTimeout: 0,
    fetch(req, srv) {
      const addr = srv.requestIP(req)?.address ?? null;
      const peer = tailnetAddress(addr, o.allowLoopback === true);
      // Only this host can probe its own listener. Remote status still requires the bearer.
      if (peer === bind && req.method === 'GET' && new URL(req.url).pathname === '/v1/brain/relay/health') {
        return Response.json({ pid: start.pid, startedAt: start.startedAt, busy: pending > 0 || admission!.snapshot().some(s => s.running || s.queued) });
      }
      peers.set(req, peer);
      pending++;
      return handler.handle(req).finally(() => { pending--; });
    },
  });
  // the URL spot capsules are given: --advertise, else this host's tailnet address (`tailscale ip -4`) and the port
  const advertise = o.advertise !== undefined ? o.advertise : (tailnetAddress(bind) ? `http://${bind}:${server.port}` : null);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const facts = require('./serve-facts.js') as typeof import('./serve-facts.js');
  if (advertise) {
    recordFact(dir, { event: 'started', ...start });
    facts.writeRelayUrl(advertise, facts.relayUrlFile(), start.pid, start);
  }
  debug.log('brain.relay', 'listening', { port: server.port, hostname: bind, backends: policy().order }, { level: 'info' });
  const { recordRelayMinute, MINUTE_MS } = await import('./capacity.js');
  const timer = setInterval(() => {
    try { recordRelayMinute(admission!, policy()); }
    catch (e) { debug.log('brain.relay', 'capacity-write-failed', { error: String(e) }, { level: 'warn' }); }
  }, MINUTE_MS);
  timer.unref();
  return { url: advertise ?? `http://${bind}:${server.port}`, stop: () => { clearInterval(timer); if (advertise) facts.clearRelayUrl(); server.stop(true); }, policy };
}

function tailnetIp(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
    const r = spawnSync('tailscale', ['ip', '-4'], { encoding: 'utf8', timeout: 5000 });
    return (r.stdout ?? '').split('\n').map(x => x.trim()).find(x => tailnetAddress(x)) ?? null;
  } catch { return null; }
}
