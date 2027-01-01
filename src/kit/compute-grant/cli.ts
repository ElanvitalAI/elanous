import { OrgCodeBatches } from './org-batch.js';
// kit/compute-grant — `eln grant …`. Sharer: create · share · list · usage · revoke · serve. Seat holder: redeem · me · run.
// 🔗 내부 문서 `COMPUTE-GRANT` §5
import { desktopFeed, formatVersions, type FeedFetch } from './desktop-hint.js';
import type { Command } from 'commander';
import { closeSync, fchmodSync, mkdirSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { ownerOnly } from './owner-only.js';
import { spawn } from 'node:child_process';
import { constants as httpStatus } from 'node:http2';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { debug } from '../../debug/log.js';
import { getDefaultLogStore } from '../../mss/logging/log-store.js';
import { installId } from '../../error-report/report.js';
import { isIPv4 } from 'node:net';
import { appendAudit, appendAuditSafe } from '../audit-ledger/index.js';
import { GrantFiles } from './files.js';
import { adoptSeat, previewCode, readSeats, redeemCode, releaseSeat, runOnSeat, seatBadge, seatsFile, untilLocal, type SeatEntry } from './client.js';
import { applyClassBrain, brainStatePath, undoClassBrain, type BrainResult, type BrainSetupDeps } from './brain-setup.js';
import { endOfDay, holdMicros, loadGrantPolicy, localTime, missingManagementKeyMessage, parseMoney, pickClassModel, parseShareInput, parseUsd, usd, usdKrw, type GrantPolicy, type LlmKeyProviderSpec } from './policy.js';
import { configureMeshySeat, applyClassLlm, localCodexDeps, undoClassLlm, type ClassLlmSetup, type CodexSetupDeps } from './codex-setup.js';
import { mintSheet, writeSecretFile, openRouterKeysClient, DEFAULT_WORKSPACE, syncGrantKeys, withdrawKeys, type LlmKeysClient } from './llm-keys.js';
import type { GrantRow } from './store.js';
import { higgsfieldAdapter, meshyAdapter, runpodAdapter, runpodServerlessAdapter } from './providers.js';
import { makeLlmRelay } from './llm-relay.js';
import { applyClaudeCode, toolPlan, undoClaudeCode } from './tool-connect.js';
import { qrPng, qrText } from './qr.js';
import { buildInstructorSessions, makeGrantRelay } from './relay.js';
import { expectSpot, spotStatus, revokeSpot } from './spot.js';
import { settleUnfinishedRuns } from './run-line.js';
import { serveGrantRelay } from './relay-peer.js';
import { registerRunpodGpuCommands } from '../runpod-gpu/cli.js';
import { GrantStore } from './store.js';
import { ClassBundles, classCreditSpecs } from './class-bundle.js';

export const grantDbPath = (root = effectiveInstanceRoot()) => join(root, 'compute-grant', 'grants.db');
export const grantAuditPath = (root = effectiveInstanceRoot()) => join(root, 'compute-grant', 'audit.jsonl');
const openStore = () => new GrantStore(grantDbPath());
const out = (s: string) => process.stdout.write(`${s}\n`);
const fail = (s: string): never => { process.stderr.write(`${s}\n`); process.exit(1); };

export function relayBase(policy: GrantPolicy, override?: string): string {
  const b = override ?? policy.relay.publicBase ?? `http://${policy.relay.bind}:${policy.relay.port}`;
  return b.replace(/\/+$/, '');
}

/** The provisioning client for a key-issuing grant — the management key is read from `eln secret` here and used only inside it. */
export async function llmKeysClientFor(policy: GrantPolicy, grant: GrantRow): Promise<LlmKeysClient | null> {
  const spec = policy.llmKeys[grant.provider];
  if (!spec) return null;
  const { getSecretAsync } = await import('../../nexus/config/secrets/index.js');
  const mgmt = await getSecretAsync(grant.secret_ref);
  return mgmt ? openRouterKeysClient(mgmt, { apiBase: spec.apiBase, workspace: grant.workspace ?? spec.workspace }) : null;
}

export { localCodexDeps };

/** The Elanous brain on this device (DESKTOP-WIN-CODE-BRAIN-WSL): the vault ⊕ ai-connect.yaml key rows (`key_provider` → `key_env`). */
export function liveBrainDeps(seatsPath: string): BrainSetupDeps {
  const secrets = () => import('../../nexus/config/secrets/index.js');
  return {
    statePath: brainStatePath(seatsPath),
    vault: {
      get: async (id) => (await secrets()).getSecretAsync(id),
      set: async (id, v) => (await secrets()).setSecretAsync(id, v),
      delete: async (id) => (await secrets()).deleteSecretAsync(id),
    },
    keyIdFor: (provider) => {
      // lazy: the onboarding policy is read only when a code gives a key
      const { loadAiConnectPolicy } = require('../../onboarding/ai-connect.js') as typeof import('../../onboarding/ai-connect.js');
      return loadAiConnectPolicy().providers.find((p) => p.keyProvider === provider && p.keyEnv)?.keyEnv ?? null;
    },
    pointBrain: async (provider, opts) => {
      const { pointBrainAt, liveBrainRouteDeps } = await import('../../onboarding/brain-route.js');
      return pointBrainAt(provider, await liveBrainRouteDeps(), { newKey: opts?.newKey === true }).detail;
    },
  };
}

/** The brain line for the person (never a key): connected · kept their own key · or why not (then the daemon needs another AI). */
export const brainLine = (b: BrainResult) => (b.ok ? b.detail : `Elanous brain not connected by this code: ${b.detail}`);

/** DESKTOP-WIN-CODE-BRAIN-WSL — the eln inside WSL takes the seat the Windows desktop redeemed (stdin JSON — never argv): the seat
 *  joins this side's seat file (`eln ai` shows the code ✓ · release gives back the one seat) and the brain here gets the key. */
export async function adoptOnDevice(input: string, deps: { seatsPath: string; brain?: BrainSetupDeps }): Promise<{ ok: boolean; brain?: BrainResult; message: string }> {
  let doc: { seat?: SeatEntry; llm?: ClassLlmSetup & { via?: string } };
  try { doc = JSON.parse(input) as typeof doc; } catch { return { ok: false, message: 'adopt: stdin is not JSON' }; }
  const seat = doc.seat;
  if (!seat || typeof seat.grant !== 'string' || typeof seat.seat !== 'string' || typeof seat.token !== 'string' || typeof seat.relay !== 'string') return { ok: false, message: 'adopt: no seat' };
  await adoptSeat(seat, deps.seatsPath);
  if (!doc.llm || typeof doc.llm.key !== 'string') return { ok: true, message: 'seat kept here · this code gives no AI key' };
  const brain = await applyClassBrain(doc.llm, seat.grant, deps.brain ?? liveBrainDeps(deps.seatsPath), seat).catch((e) => ({ ok: false as const, detail: String((e as Error)?.message ?? e).replaceAll(doc.llm!.key, '[key]') }));
  return { ok: brain.ok, brain, message: brainLine(brain) };
}

export interface ReleaseClassSeatDeps {
  seatsPath: string;
  codexDeps: CodexSetupDeps;
  /** the Elanous brain (undo what the code put in the vault) — default: this device's vault */
  brain?: Pick<BrainSetupDeps, 'vault' | 'statePath'>;
  grant?: string;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  out?: (s: string) => void;
}

/** CLI `eln grant release [grant]` core: restore Codex when owned by this grant, hand the seat back, and leave foreign-owned Codex setups untouched. */
export async function releaseClassSeat(deps: ReleaseClassSeatDeps): Promise<{ ok: true; seat: SeatEntry; notOwner?: boolean; claudeCodeError?: string } | { ok: false; message: string }> {
  const seats = readSeats(deps.seatsPath);
  const selected = deps.grant
    ? seats.find((x) => x.grant === deps.grant || x.seat === deps.grant)
    : (seats.find((x) => x.llm) ?? seats.find((x) => x.benefit && x.benefit.kind !== 'credits') ?? seats.find(x => x.bundle));
  if (!selected) return { ok: false, message: 'No class credit on this device.' };
  const group = selected.bundle && selected.code
    ? seats.filter(s => s.bundle && s.code === selected.code && s.relay === selected.relay)
    : [selected];
  const seat = group.find(s => s.llm) ?? selected;
  // device first: the seat (and its record) is given back only once Codex is restored (Terra #44400 ⓒ)
  const u = seat.llm
    ? await undoClassLlm(seat.llm.envKey, deps.codexDeps, seat.grant)
    : { configChanged: false, envCleared: true };
  if (!u.envCleared) return { ok: false, message: `Codex could not be restored — the seat is kept; try again (${seat.llm!.envKey})` };
  // a relay seat may also have set up Claude Code (`eln grant tools --apply claude-code`) — only this code's setup is undone
  // the seat still goes back (its token then works nowhere) — a Claude Code setup that could not be undone is said, not hidden
  let claudeCodeError: string | undefined;
  try { claudeCodeError = undoClaudeCode(deps.codexDeps, seat.grant).error; } catch (e) { claudeCodeError = String((e as Error)?.message ?? e); }
  // Keep the primary as the retry target if any bundled seat could not be returned.
  for (const member of group) {
    if (member === seat) continue;
    const back = await releaseSeat(member, deps.seatsPath, deps.fetch);
    if (!back.ok) return { ok: false, message: back.message };
  }
  const r = await releaseSeat(seat, deps.seatsPath, deps.fetch);
  if (!r.ok) return { ok: false, message: r.message };
  // the brain key this code put in the vault goes too (a key the person saved stays)
  const b = await undoClassBrain(seat.grant, deps.brain ?? liveBrainDeps(deps.seatsPath)).catch(() => ({ removed: false }));
  if (b.removed) deps.out?.('Elanous brain: the code\'s key removed');
  if (claudeCodeError) deps.out?.(`Claude Code settings could not be restored (${claudeCodeError}) — then run: eln grant tools --undo claude-code`);
  const cc = claudeCodeError ? { claudeCodeError } : {};
  if (u.notOwner) {
    deps.out?.('seat given back · Codex is set up by another code now — left as it is');
    return { ok: true, seat, notOwner: true, ...cc };
  }
  const msg = seat.llm
    ? `seat given back · Codex config ${u.configChanged ? 'restored' : 'unchanged'} · ${seat.llm.envKey} ${u.envCleared ? 'removed' : 'could not be removed'}`
    : `seat given back · ${seat.from}`;
  deps.out?.(msg);
  return { ok: true, seat, ...cc };
}

/** A seat whose LLM goes through the relay (the seat token reaches every tool) — not a key handed to Codex only. */
export const isRelaySeat = (s: SeatEntry) => (s.llm as { via?: string } | undefined)?.via === 'relay' || !!s.llm?.provider.endsWith('-relay');
/** `eln grant tools` seat: an LLM provider-credential seat — the relay-delivery one first when this device holds several. */
export function classToolsSeat(seats: readonly SeatEntry[]): { seat: SeatEntry; relay: boolean } | null {
  const llm = seats.filter((s) => s.llm && s.llm.provider && s.benefit?.kind === 'provider-credential');
  const seat = llm.find(isRelaySeat) ?? llm[0];
  return seat ? { seat, relay: isRelaySeat(seat) } : null;
}

/** `eln grant tools --undo claude-code` core — works with no seat left on the device (e.g. after `eln grant release`), like
 *  `eln grant codex --undo`: with a seat only that code's setup is undone. Returns the line to print and whether it failed. */
export function undoClaudeCodeOnDevice(deps: { seatsPath: string; codexDeps: CodexSetupDeps }): { ok: boolean; message: string } {
  const owner = classToolsSeat(readSeats(deps.seatsPath))?.seat.grant;
  const u = undoClaudeCode(deps.codexDeps, owner);
  if (u.error) return { ok: false, message: `Claude Code settings could not be restored: ${u.error}` };
  return { ok: true, message: u.notOwner ? 'Claude Code is set up by another code — left as it is.' : u.changed ? 'Claude Code settings restored.' : 'Claude Code had no class setup.' };
}

/** The class Claude model for a relay seat: the relay's own model list (Claude ids only) — a light one first. null = unreadable. */
async function relayClaudeModel(seat: SeatEntry): Promise<string | null> {
  try {
    const res = await fetch(`${seat.relay}/llm/anthropic/v1/models`, { headers: { authorization: `Bearer ${seat.token}` } });
    const ids = ((await res.json()) as { data?: Array<{ id: string }> }).data?.map((x) => x.id).filter((x) => !x.includes(':')) ?? [];
    return ids.find((x) => /haiku/i.test(x)) ?? ids[0] ?? null;
  } catch { return null; }
}

/** `eln grant tools --apply claude-code` core: Claude Code → the relay seat's Messages surface (the seat token, never a key). */
export async function applyClaudeCodeFromSeat(seat: SeatEntry, codexDeps: CodexSetupDeps = localCodexDeps()): Promise<{ ok: boolean; model: string | null; detail?: string }> {
  const model = await relayClaudeModel(seat);
  const r = applyClaudeCode({ relay: seat.relay, token: seat.token, claudeModel: model, owner: seat.grant }, codexDeps);
  return { ok: r.ok, model, ...(r.detail ? { detail: r.detail } : {}) };
}

/** Redeem a code on this device in one go (AI-CONNECT special code · `eln grant redeem --yes` core): accept → Codex set up by the
 *  code (class LLM) → a relay seat also sets up Claude Code. Lines for the person go to `out`; nothing asks. */
/** DESKTOP-CODE-DEFAULT-RELAY — `--relay` when given · else compute-grant.yaml redeem.default_relay (a pasted link still wins in
 *  parseShareInput). Shared by `eln ai code` (redeemOnDevice) and `eln grant redeem`. */
export const bareCodeRelay = (given: string | undefined, policy: Pick<GrantPolicy, 'redeem'> = loadGrantPolicy()): string | null =>
  given ?? policy.redeem.defaultRelay;

export async function redeemOnDevice(input: string, opts: { relay?: string; name?: string; claudeCode?: boolean; out: (s: string) => void;
  /** seams for scenes: seat file · relay fetch · Codex writer · brain vault (default: this device) · the policy (default: packaged compute-grant.yaml) */
  seatsPath?: string; fetch?: (url: string, init?: RequestInit) => Promise<Response>; codex?: (llm: ClassLlmSetup, grant: string) => Promise<{ ok: boolean; detail?: string }>; brain?: BrainSetupDeps;
  policy?: Pick<GrantPolicy, 'redeem'> }):
  Promise<{ ok: true; seat: SeatEntry | undefined; codex: boolean; claudeCode: boolean; brain?: BrainResult } | { ok: false; message: string }> {
  // a seat this device already holds for the code (redeemed here, or handed over by the desktop — `eln grant adopt`): no second
  // redeem under this CLI's device id (GRANT-REDEEM-IDEMPOTENT-DEVICE · review #45155)
  const pathEarly = opts.seatsPath ?? seatsFile(effectiveInstanceRoot());
  const parsedEarly = (() => { try { return parseShareInput(input); } catch { return null; } })();
  const held = parsedEarly ? readSeats(pathEarly).find((s) => s.code === parsedEarly.code) : undefined;
  if (held && !held.bundle) {
    opts.out(`This device already has a seat on this code — Credit by ${held.from} · until ${untilLocal(held.until)}`);
    // its key is already in this side's vault (adopt / an earlier redeem): the brain route still follows it (DESKTOP-CODE-BRAIN-PROVIDER)
    const pointBrain = (opts.brain ?? liveBrainDeps(pathEarly)).pointBrain;
    if (held.llm && !isRelaySeat(held) && pointBrain) opts.out(await pointBrain(held.llm.provider).catch((e) => `brain provider not changed: ${String((e as Error)?.message ?? e)}`));
    return { ok: true, seat: held, codex: !!held.llm, claudeCode: false };
  }
  const relay = bareCodeRelay(opts.relay, opts.policy); // bare code → policy relay (DESKTOP-CODE-DEFAULT-RELAY)
  const p = await previewCode(input, { relay, ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  if (!p.ok) return { ok: false, message: p.message };
  const ok = p as Extract<typeof p, { ok: true }>;
  const path = opts.seatsPath ?? seatsFile(effectiveInstanceRoot());
  let given: (ClassLlmSetup & { via?: string }) | null = null;
  const r = await redeemCode(input, { relay: ok.relay, install: installId(effectiveInstanceRoot()), name: opts.name ?? hostname().split('.')[0]!, seatsPath: path,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    onLlm: async (llm, ctx) => { given = llm; return (opts.codex ?? ((l, g) => applyClassLlm(l, localCodexDeps(), g)))(llm, ctx.grant); } });
  if (!r.ok) return { ok: false, message: r.message };
  const done = r as Extract<typeof r, { ok: true }>;
  showRedeemed(done, opts.out);
  const codex = !!done.llm?.applied;
  if (done.llm) opts.out(codex ? 'Codex is set up for this credit — restart Codex.' : `Codex setup: ${done.llm.detail}`);
  // DESKTOP-WIN-CODE-BRAIN-WSL — the Elanous brain on this device takes the code's key too (Mac · Linux · inside WSL alike)
  let brain: BrainResult | undefined;
  const llmGiven = given as (ClassLlmSetup & { via?: string }) | null;
  if (llmGiven && codex) {
    const brainSeat = readSeats(path).find((x) => x.seat === done.seat);
    brain = await applyClassBrain(llmGiven, brainSeat?.grant ?? '', opts.brain ?? liveBrainDeps(path), brainSeat)
      .catch((e) => ({ ok: false as const, detail: String((e as Error)?.message ?? e).replaceAll(llmGiven.key, '[key]') }));
    opts.out(brainLine(brain));
  }
  let claudeCode = false;
  const picked = classToolsSeat(readSeats(path));
  if (opts.claudeCode !== false && picked?.relay) {
    const c = await applyClaudeCodeFromSeat(picked.seat);
    claudeCode = c.ok;
    opts.out(c.ok ? `Claude Code uses the class credit${c.model ? ` (${c.model})` : ''} — start a new session` : `Claude Code setup: ${c.detail ?? 'not set up'}`);
  }
  return { ok: true, seat: picked?.seat, codex, claudeCode, ...(brain ? { brain } : {}) };
}

function showRedeemed(done: Extract<Awaited<ReturnType<typeof redeemCode>>, { ok: true }>, write: (line: string) => void) {
  if (done.seats.some((seat) => seat.bundle)) {
    write(`Accepted — ${done.seats.length} seats · ${done.seats.map((seat) => seat.benefit?.name ?? seat.from).join(' · ')}`);
    for (const item of done.missing) write(`Missing ${item.provider} — ${item.message}`);
  } else {
    write(`Accepted — Credit by ${done.badge.from} · ${done.badge.left} left · until ${untilLocal(done.badge.until)}`);
  }
}

export interface EndClassSessionDeps {
  store: GrantStore;
  grantId: string;
  keysClient: (grant: GrantRow) => Promise<LlmKeysClient | null>;
  auditPath: string;
  out?: (s: string) => void;
}

/** CLI `eln grant end <grant>` core: grant withdrawn · every code closed · every live key switched off · one session-end audit row.
 *  Run again = safe (already-closed codes and switched-off keys are skipped) — it retries only the keys still on. Exit 1 while any key is on. */
export async function endClassSession(deps: EndClassSessionDeps): Promise<{ exitCode: 0 | 1; message: string; codes: number; seatsRevoked: number; keys: { disabled: number; failed: number }; resetSignal: boolean }> {
  const { store, grantId } = deps;
  const ids = new ClassBundles(store).grantIds(grantId);
  if (!ids.length) {
    const message = `no grant or code ${grantId}`;
    deps.out?.(message);
    return { exitCode: 1, message, codes: 0, seatsRevoked: 0, keys: { disabled: 0, failed: 0 }, resetSignal: false };
  }
  // Close all local access (grants, codes, and every seat) before waiting for any external key provider.
  let seatsRevoked = 0;
  const codes = store.db.transaction(() => {
    let closed = 0;
    for (const id of ids) {
      store.revokeGrant(id);
      for (const code of store.codes(id)) if (store.revokeCode(id, code.code)) closed++;
      for (const seat of store.seats(id)) if (store.revokeSeat(id, seat.id)) seatsRevoked++;
    }
    return closed;
  }).immediate();
  const keys = { disabled: 0, failed: 0 };
  for (const id of ids) {
    const live = store.keys(id, { live: true }).length;
    if (!live) continue;
    let client: LlmKeysClient | null = null;
    try { client = await deps.keysClient(store.grant(id)!); } catch { /* retry on end */ }
    const stopped = client ? await withdrawKeys(store, client, id) : { disabled: 0, failed: live };
    keys.disabled += stopped.disabled;
    keys.failed += stopped.failed;
  }
  const seats = ids.reduce((count, id) => count + store.seats(id).length, 0);
  appendAuditSafe(deps.auditPath, 'compute-grant.audit.v1', { event: 'session-end', grant: ids[0], outcome: keys.failed ? 'error' : 'ok', seats, codes, keysDisabled: keys.disabled, keysFailed: keys.failed, resetSignal: true }, { mode: 0o600 });
  const message = `session ended · ${ids.length === 1 ? `grant ${ids[0]}` : `${ids.length} grants`} withdrawn · seats ${seats} stopped · codes closed ${codes} · keys switched off ${keys.disabled}${keys.failed ? ` · ${keys.failed} NOT switched off — run again (eln secret ${store.grant(ids[0]!)!.secret_ref})` : ''}`;
  deps.out?.(message);
  return { exitCode: keys.failed ? 1 : 0, message, codes, seatsRevoked, keys, resetSignal: true };
}

async function secretPresent(id: string): Promise<boolean> {
  const { getSecretAsync } = await import('../../nexus/config/secrets/index.js');
  return !!(await getSecretAsync(id));
}

export interface GrantDeployInput { host: string; domain: string }
export interface GrantDeployDeps {
  run(host: string, script: string): Promise<string>;
  probe(url: string, token: string, policy: ReturnType<typeof loadGrantPolicy>): Promise<number>;
}
export type GrantDeployResult = { ok: boolean; status: string; reason: string; next: string };

/** Install the relay and Caddy on an SSH service host, then verify the authenticated public endpoint. */
export async function deployGrantRelay(input: GrantDeployInput, deps: GrantDeployDeps, policy = loadGrantPolicy()): Promise<GrantDeployResult> {
  if (!/^(?:[a-zA-Z_][a-zA-Z0-9_-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(input.host) ||
      !/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/.test(input.domain) ||
      policy.relay.bind !== '127.0.0.1') {
    return { ok: false, status: 'refused', reason: 'invalid host, domain, or relay bind', next: 'Provide a service host, public DNS name and loopback relay policy.' };
  }
  const bootstrap = `
cd "$HOME/.local/share/elanous/current/node_modules/elanous"
bun_exec=$(command -v bun || printf '%s' "$HOME/.bun/bin/bun")
env -u BUN_OPTIONS ELANOUS_STATE_DIR="$HOME/.elanous" "$bun_exec" -e '
import { GrantStore } from "./src/kit/compute-grant/store.ts";
import { loadGrantPolicy } from "./src/kit/compute-grant/policy.ts";
import { join } from "node:path";
const policy = loadGrantPolicy();
const job = Object.values(policy.jobs)[0];
const spec = Object.values(policy.llmKeys)[0];
if (!job || !spec) throw new Error("grant policy lacks probe settings");
const store = new GrantStore(join(process.env.ELANOUS_STATE_DIR, "compute-grant", "grants.db"));
const grant = store.createGrant({label: "relay deploy verification", provider: job.provider, secretRef: spec.managementSecret,
  budgetMicros: spec.maxPerSeatMicros, perSeatMicros: spec.maxPerSeatMicros,
  expiresAt: new Date(Date.now() + job.maxSeconds * 1000).toISOString(), allow: [],
  runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: policy.defaults.concurrentPerSeat});
const code = store.share(grant.id, policy.defaults.concurrentPerSeat, null).code;
const seat = store.redeem(code, grant.id, grant.label);
if (!seat.ok) throw new Error("probe seat refused");
process.stdout.write(seat.token);
store.close();
' >&3
`;
  const script = `set -euo pipefail
exec 3>&1
exec 1>&2
case "$HOME" in *[!a-zA-Z0-9_./-]*|'') echo 'unsafe HOME' >&2; exit 1;; esac
user=$(id -un)
case "$user" in *[!a-zA-Z0-9_-]*|'') echo 'unsafe user' >&2; exit 1;; esac
sudo apt-get update
sudo apt-get install -y curl caddy
curl -fsSL https://github.com/ElanvitalAI/elanous/releases/latest/download/install.sh | bash -s -- --prefix "$HOME/.local/share/elanous" --yes --no-setup --no-modify-path
mkdir -p "$HOME/.elanous"
cat > "$HOME/.elanous/grant-relay.yaml" <<'ELN_OVERLAY'
relay:
  bind: ${policy.relay.bind}
  port: ${policy.relay.port}
  public_base: https://${input.domain}
  trusted_proxies: [${policy.relay.bind}]
ELN_OVERLAY
sudo tee /etc/systemd/system/elanous-grant-relay.service > /dev/null <<ELN_UNIT
[Unit]
Description=Elanous grant relay
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
User=$user
Environment=HOME=$HOME
Environment=ELANOUS_GRANT_RELAY_LOCAL=$HOME/.elanous/grant-relay.yaml
ExecStart=$HOME/.local/share/elanous/bin/elanous grant serve
Restart=on-failure
[Install]
WantedBy=multi-user.target
ELN_UNIT
sudo mkdir -p /etc/caddy/elanous-sites
sudo tee /etc/caddy/elanous-sites/grant-relay.caddy > /dev/null <<'ELN_CADDY'
${input.domain} {
  reverse_proxy ${policy.relay.bind}:${policy.relay.port}
}
ELN_CADDY
if ! sudo grep -Fqx 'import /etc/caddy/elanous-sites/*.caddy' /etc/caddy/Caddyfile; then
  printf '\\nimport /etc/caddy/elanous-sites/*.caddy\\n' | sudo tee -a /etc/caddy/Caddyfile > /dev/null
fi
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl daemon-reload
sudo systemctl enable --now elanous-grant-relay.service
sudo systemctl restart elanous-grant-relay.service
sudo systemctl enable --now caddy.service
sudo systemctl reload caddy.service
${bootstrap}`;
  let token: string;
  try { token = (await deps.run(input.host, script)).trim(); }
  catch { return { ok: false, status: 'error', reason: 'service host installation failed', next: 'Inspect SSH and service host logs, then retry.' }; }
  if (!/^egs_[A-Za-z0-9_-]{20,80}$/.test(token)) return { ok: false, status: 'error', reason: 'probe seat creation failed', next: 'Inspect the relay host and retry.' };
  let result: GrantDeployResult;
  try {
    const status = await deps.probe(`https://${input.domain}/v1/grant/me`, token, policy);
    result = status === 200
      ? { ok: true, status: 'ready', reason: 'public relay answered HTTP 200', next: 'Share a grant link.' }
      : { ok: false, status: 'error', reason: `public relay returned HTTP ${status}`, next: 'Check DNS, TLS, the relay service and the seat token, then retry.' };
  } catch { result = { ok: false, status: 'error', reason: 'public relay unreachable', next: 'Check DNS, TLS and the relay service, then retry.' }; }
  {
    const cleanup = `set -euo pipefail
cd "$HOME/.local/share/elanous/current/node_modules/elanous"
bun_exec=$(command -v bun || printf '%s' "$HOME/.bun/bin/bun")
env -u BUN_OPTIONS ELANOUS_STATE_DIR="$HOME/.elanous" ELN_DEPLOY_PROBE_TOKEN=${token} "$bun_exec" -e '
import { GrantStore } from "./src/kit/compute-grant/store.ts";
import { join } from "node:path";
const store = new GrantStore(join(process.env.ELANOUS_STATE_DIR, "compute-grant", "grants.db"));
const seat = store.seatByToken(process.env.ELN_DEPLOY_PROBE_TOKEN);
if (!seat || !store.revokeGrant(seat.grant_id)) throw new Error("probe seat cleanup failed");
store.close();
'
`;
    try { await deps.run(input.host, cleanup); }
    catch { return { ok: false, status: 'error', reason: 'probe seat cleanup failed', next: 'Revoke the temporary relay deploy verification grant on the service host.' }; }
  }
  return result;
}

export const liveGrantDeployDeps: GrantDeployDeps = {
  run: (host, script) => new Promise((resolveRun, reject) => {
    const child = spawn('ssh', ['--', host, 'bash', '-s'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { stdout += chunk; });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolveRun(stdout) : reject(new Error('ssh failed')));
    child.stdin.on('error', () => {});
    child.stdin.end(script);
  }),
  // Reuse the existing network timeout and per-peer rate policy while Caddy obtains its certificate.
  probe: async (url, token, policy) => {
    const deadline = Date.now() + policy.files.timeoutMs;
    const retryMs = Math.ceil(60_000 / policy.relay.redeemFailPerDevicePerMin);
    let lastStatus: number | undefined;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        if (lastStatus !== undefined) return lastStatus;
        throw new Error('public relay timed out');
      }
      try {
        const response = await fetch(url, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(remaining) });
        if (response.status < httpStatus.HTTP_STATUS_INTERNAL_SERVER_ERROR) return response.status;
        lastStatus = response.status;
      } catch { /* Retry transient DNS and TLS failures until the deadline. */ }
      const wait = Math.min(retryMs, deadline - Date.now());
      if (wait > 0) await new Promise((resolveWait) => setTimeout(resolveWait, wait));
    }
  },
};

/** GRANT-CLASS-WORKSPACE-REQUIRED — the provider workspace a class's keys are made in, decided before anything is written: with
 *  `require_workspace` on and no workspace named (flag or policy/host overlay) the class is refused, so no key lands in the account
 *  Default workspace outside the workspace budget cap (fence 2) by accident · `--workspace default` = Default on purpose. */
export function classWorkspace(spec: LlmKeyProviderSpec, flag: string | undefined):
  { ok: true; workspace: string | null } | { ok: false; code: 'workspace-required'; message: string } {
  const workspace = flag?.trim() || spec.workspace;
  if (!workspace && spec.requireWorkspace) {
    return { ok: false, code: 'workspace-required', message: 'workspace-required: Pick the provider workspace whose budget cap fences these keys:' +
      ` --workspace <slug> (or set llm_keys.${spec.id}.workspace in the host overlay) · keys in the account Default workspace on purpose: --workspace ${DEFAULT_WORKSPACE}` };
  }
  return { ok: true, workspace: workspace || null };
}

/** CLASS-MODEL-LUNA-TERRA — the class grant `eln grant class` makes: `model` (a policy choice name like «terra», or none = the policy
 *  default) is checked before anything is written, so a name the policy does not offer leaves the store as it was. */
export function createClassGrant(store: GrantStore, spec: LlmKeyProviderSpec, g: { label: string; provider: string; secretRef: string; budgetMicros: number; perSeatMicros: number; expiresAt: string; validFrom: string | null; keyPrefix: string; workspace: string | null; model?: string }):
  { ok: true; grant: GrantRow; model: string } | { ok: false; message: string } {
  const model = g.model === undefined ? spec.codex.model : pickClassModel(spec, String(g.model));
  if (!model) return { ok: false, message: `--model must be one of: ${Object.keys(spec.codex.choices).join(' · ')}` };
  const { model: _name, ...rest } = g;
  return { ok: true, model, grant: store.createGrant({ ...rest, allow: ['llm-key'], runsPerHour: 0, concurrent: 0, model }) };
}

export function createClassCode(store: GrantStore, policy: GrantPolicy, spec: LlmKeyProviderSpec,
  input: Parameters<typeof createClassGrant>[2], seats: number, credits: ReturnType<typeof classCreditSpecs>) {
  const bundles = new ClassBundles(store);
  return store.db.transaction(() => {
    const made = createClassGrant(store, spec, input);
    if (!made.ok) return made;
    const code = seats > 0 ? bundles.share(made.grant, seats, credits, policy.defaults) : null;
    return { ...made, code };
  }).immediate();
}

interface IssueOptions {
  codeOut?: string; printCode?: boolean; json?: boolean; qrPng?: string; base?: string;
  sheet?: string; sheetHtml?: string;
}

function issueOptions(command: Command) {
  return command.option('--code-out <path>', 'new owner-only file for the code and link (default: compute-grant/codes/<grant>.txt)')
    .option('--print-code', 'also expose the code and link on stdout (with terminal QR in text mode)')
    .option('--json', 'write issuance metadata as JSON');
}

// Keep the descriptor from exclusive creation through the write. A collision must roll back issuance too.
function issuePrivate(store: GrantStore, o: IssueOptions, policy: GrantPolicy, make: () => { grant: GrantRow; code: string | null }, root = effectiveInstanceRoot()) {
  const created: string[] = [];
  function save(path: string, data: string | Buffer) {
    const fd = openSync(path, 'wx', 0o600);
    created.push(path);
    try {
      if (process.platform === 'win32') ownerOnly(process.platform)(path);
      else fchmodSync(fd, 0o600);
      writeFileSync(fd, data);
    } finally { closeSync(fd); }
  }
  try {
    return store.db.transaction(() => {
      const { grant, code } = make();
      if (!code) return { grant, delivery: null };
      const codes = join(dirname(grantDbPath(root)), 'codes');
      // Default path: one fresh file per issue (a second share on the same grant must not collide) · an explicit --code-out stays exclusive.
      let codeFile = o.codeOut ? resolve(o.codeOut) : join(codes, grant.id + '.txt');
      const qrFile = o.qrPng ? resolve(o.qrPng) : undefined;
      // Checked against the final code path too (a default fallback like <grant>-2.txt must not be a sheet path either).
      const conflicts = (file: string | undefined) => [o.sheet, o.sheetHtml].some(p => p && file && resolve(p) === file);
      if (conflicts(codeFile) || conflicts(qrFile)) throw new Error('output-path-conflict');
      const base = relayBase(policy, o.base);
      const origin = new URL(base).origin;
      const link = `${base}/g/${code}`;
      if (!o.codeOut) mkdirSync(codes, { recursive: true, mode: 0o700 });
      for (let n = 2; ; n++) {
        try { save(codeFile, `${code}\n${link}\n`); break; } catch (error) {
          if (o.codeOut || (error as NodeJS.ErrnoException).code !== 'EEXIST' || n > 999) throw error;
          codeFile = join(codes, `${grant.id}-${n}.txt`);
          if (conflicts(codeFile)) throw new Error('output-path-conflict');
        }
      }
      if (qrFile) save(qrFile, qrPng(link));
      const terminal = o.printCode && !o.json ? qrText(link) : undefined;
      return { grant, delivery: { code, link, origin, codeFile, qrFile, terminal } };
    }).immediate();
  } catch (error) {
    for (const path of created) {
      try { unlinkSync(path); } catch { /* retain the original failure */ }
    }
    store.close();
    const e = error as NodeJS.ErrnoException;
    if (e.code === 'EEXIST') return fail('code-file-exists: that file already holds a code — nothing was issued · issue again with --code-out <new file>');
    if (e.message === 'output-path-conflict') return fail(e.message);
    if (error instanceof ClassInputError) return fail(error.message);
    return fail('code-issue-failed: check the relay URL and output paths');
  }
}

class ClassInputError extends Error {}

function reportIssue(result: ReturnType<typeof issuePrivate>, o: IssueOptions, seats: number, until: string, sheets?: string[]) {
  const { grant, delivery } = result;
  const metadata = { grant: grant.id, seats, until, codeFile: delivery?.codeFile, qrFile: delivery?.qrFile, sheets };
  if (o.json) {
    out(JSON.stringify(o.printCode && delivery ? { ...metadata, code: delivery.code, link: delivery.link } : metadata));
    return;
  }
  out(`grant ${grant.id} · ${seats} seats · until ${until}`);
  if (delivery) {
    out(`file  ${delivery.codeFile}`);
    if (delivery.qrFile) out(`qr    ${delivery.qrFile}`);
    if (o.printCode) {
      out(`code  ${delivery.code}`);
      out(`link  ${delivery.link}`);
      out(`app   elanous://grant/${delivery.code}?relay=${encodeURIComponent(delivery.origin)}`);
      out(delivery.terminal!);
    }
  }
  for (const path of sheets ?? []) out(`sheet ${path}`);
}

/** A private test universe. No production store, provider adapters, vault reads or public relay settings. */
export function startGrantRehearsal(root: string, policy = loadGrantPolicy(), options: IssueOptions = {},
  listen: (opts: Parameters<typeof serveGrantRelay>[0]) => Pick<ReturnType<typeof serveGrantRelay>, 'port' | 'stop'> = serveGrantRelay) {
  const config = policy.rehearsal;
  if (!config || !isIPv4(config.bind) || !config.bind.startsWith('127.')) {
    throw new Error('Rehearsal requires an IPv4 loopback address in compute-grant.yaml');
  }
  const store = new GrantStore(':memory:');
  const audit = (row: object) => appendAudit(grantAuditPath(root), 'compute-grant.audit.v1',
    { ...row, rehearsal: true }, { mode: 0o600 });
  const relay = makeGrantRelay({
    store, policy: () => policy, adapters: {}, keyFor: async () => null,
    peer: req => req.headers.get('x-eln-peer'), record: audit,
  });
  const server = listen({ relay, hostname: config.bind, port: 0, trustedProxies: [] });
  let closed = false;
  const stop = () => {
    if (closed) return;
    closed = true;
    void server.stop(true);
    store.close();
  };
  try {
    const ttl = config.ttlMinutes * 60_000;
    const until = new Date(Date.now() + ttl).toISOString();
    const base = `http://${config.bind}:${server.port}`;
    const result = issuePrivate(store, { ...options, base }, policy, () => {
      const grant = store.createGrant({
        label: 'Internal rehearsal', provider: 'rehearsal', secretRef: '', allow: [],
        budgetMicros: 0, perSeatMicros: 0, expiresAt: until,
        runsPerHour: policy.defaults.runsPerSeatPerHour, concurrent: policy.defaults.concurrentPerSeat,
      });
      return { grant, code: store.share(grant.id, 1, until).code };
    }, root);
    try {
      audit({ event: 'issue', grant: result.grant.id, outcome: 'ok', until });
    } catch (error) {
      unlinkSync(result.delivery!.codeFile);
      throw error;
    }
    const timer = setTimeout(stop, ttl);
    return { result, until, close() { clearTimeout(timer); stop(); } };
  } catch (error) { stop(); throw error; }
}

export function registerGrantVersions(g: Command, open = openStore, write: (line: string) => void = out, get?: FeedFetch) {
  g.command('versions [grant]').description('Desktop versions and stable feed status by seat').option('--json')
    .action(async (grant: string | undefined, options) => {
      const store = open();
      try {
        if (grant && !store.grant(grant)) fail(`no grant ${grant}`);
        const latest = await desktopFeed(get).refresh(loadGrantPolicy().desktopHint.pointerCacheMs);
        write(formatVersions(store.desktopSeen(grant), latest, !!options.json));
      } finally { store.close(); }
    });
}

export function registerGrantCommands(program: Command): void {
  const g = program.command('grant').description('Share your compute credit (e.g. a RunPod key) without handing anyone the key — COMPUTE-GRANT');

  registerRunpodGpuCommands(g);
  registerGrantVersions(g);

  issueOptions(g.command('rehearse'))
    .description('Start a temporary local relay. Paste the full link into Special code on this computer. No paid credit.')
    .action((options: IssueOptions) => {
      const { result, until, close } = startGrantRehearsal(effectiveInstanceRoot(), loadGrantPolicy(), options);
      process.once('SIGTERM', close);
      process.once('SIGINT', close);
      reportIssue(result, options, 1, until);
      if (!options.json) out('Paste the full link from the file into Special code on this computer. Keep this terminal open.');
    });

  g.command('deploy')
    .description('Install a public HTTPS grant relay on an SSH service host')
    .requiredOption('--host <ssh>', 'SSH service host')
    .requiredOption('--domain <name>', 'public DNS name pointing at the host')
    .action(async (options: { host: string; domain: string }) => {
      const result = await deployGrantRelay(options, liveGrantDeployDeps);
      debug.log('grant.deploy', result.status, { reason: result.reason, next: result.next });
      try {
        getDefaultLogStore()?.insertBatch([{ rec: { ts: new Date().toISOString(), category: 'grant.deploy', event: result.status,
          level: result.ok ? 'info' : 'warn', data: { reason: result.reason, next: result.next } }, surface: 'cli' }]);
      } catch { /* the deploy result remains available on stdout */ }
      out(`${result.status} · ${result.reason} · ${result.next}`);
      if (!result.ok) process.exitCode = 1;
    });

  g.command('create')
    .description('Create a grant from a key you stored with `eln secret set` (the key never leaves this machine)')
    .requiredOption('--provider <id>', 'provider (runpod · openrouter = one official key per seat)')
    .option('--secret <id>', 'eln secret id of the key, e.g. RUNPOD_API_KEY (openrouter: the management key · default from policy)', '-')
    .requiredOption('--budget <amount>', 'hard stop for the whole grant, e.g. 30 or 100000krw')
    .requiredOption('--per-member <amount>', 'most one seat may use, e.g. 1 or 3000krw')
    .requiredOption('--expires <date>', 'end of the grant (YYYY-MM-DD = end of that day — UTC, or the policy zone for key grants — or ISO time)')
    .option('--allow <jobs>', 'comma list of jobs from graphs/policies/compute-grant.yaml, e.g. image-to-3d (not for key grants)')
    .option('--label <text>', 'what people see as the giver, e.g. "Joosung\'s GPU credit"')
    .option('--runs-per-hour <n>', 'per seat')
    .option('--workspace <slug>', 'key grants: provider workspace the keys are made in (its budget cap = fence 2) · `default` = the account Default on purpose')
    .action(async (o) => {
      const policy = loadGrantPolicy();
      const spec = policy.llmKeys[o.provider];
      if (spec) {
        // class code v1 — one official key per seat (budget/per-member may be in won: «100000krw» · «₩3000»)
        const ws = classWorkspace(spec, o.workspace);
        if (!ws.ok) return fail(ws.message);
        const secret = o.secret === '-' ? spec.managementSecret : o.secret;
        if (!/^[A-Za-z0-9_.:/-]{1,128}$/.test(secret)) fail('bad secret id');
        if (!(await secretPresent(secret))) fail(missingManagementKeyMessage(secret, o.provider));
        const budget = parseMoney(o.budget, policy.display.krwPerUsd);
        const per = Math.min(parseMoney(o.perMember, policy.display.krwPerUsd), spec.maxPerSeatMicros);
        const store = openStore();
        const row = store.createGrant({ label: o.label ?? `${hostname().split('.')[0]}'s class credit`, provider: o.provider, secretRef: secret, budgetMicros: budget, perSeatMicros: per, expiresAt: endOfDay(o.expires, policy.display.expiryUtcOffsetMinutes), allow: ['llm-key'], runsPerHour: 0, concurrent: 0, workspace: ws.workspace });
        store.close();
        out(`grant ${row.id} · ${row.label} · ${o.provider} keys · budget ${usdKrw(row.budget_micros, policy.display.krwPerUsd)} · per seat ${usdKrw(row.per_seat_micros, policy.display.krwPerUsd)} · keys end ${row.expires_at} · up to ${Math.floor(row.budget_micros / Math.max(1, row.per_seat_micros))} seats`);
        out(`next: eln grant share ${row.id} --seats <n>   (or a printed sheet: eln grant sheet ${row.id} --count <n> --out <file.csv>)`);
        return;
      }
      if (!o.allow) fail('--allow is required for this provider');
      const allow = String(o.allow).split(',').map((s: string) => s.trim()).filter(Boolean);
      for (const j of allow) { const spec = policy.jobs[j]; if (!spec) fail(`unknown job «${j}» — jobs: ${Object.keys(policy.jobs).join(', ')}`); else if (spec.provider !== o.provider) fail(`job «${j}» runs on ${spec.provider}, not ${o.provider}`); }
      if (o.secret === '-') fail('--secret is required for this provider');
      if (!/^[A-Za-z0-9_.:/-]{1,128}$/.test(o.secret)) fail('bad secret id');
      if (!(await secretPresent(o.secret))) fail(`secret ${o.secret} is not stored — run: eln secret set ${o.secret}`);
      const expires = /^\d{4}-\d{2}-\d{2}$/.test(o.expires) ? `${o.expires}T23:59:59.000Z` : new Date(o.expires).toISOString();
      const store = openStore();
      const row = store.createGrant({ label: o.label ?? `${hostname().split('.')[0]}'s ${o.provider} credit`, provider: o.provider, secretRef: o.secret, budgetMicros: parseUsd(o.budget), perSeatMicros: parseUsd(o.perMember), expiresAt: expires, allow, runsPerHour: Number(o.runsPerHour ?? policy.defaults.runsPerSeatPerHour), concurrent: policy.defaults.concurrentPerSeat });
      store.close();
      out(`grant ${row.id} · ${row.label} · budget ${usd(row.budget_micros)} · per seat ${usd(row.per_seat_micros)} · until ${row.expires_at} · jobs ${allow.join(',')}`);
      out(`next: eln grant share ${row.id} --seats <n>`);
    });

  issueOptions(g.command('share <grant>'))
    .description('Mint a code for N seats — save the code and link privately')
    .requiredOption('--seats <n>', 'how many people may redeem this code')
    .option('--expires <date>', 'code ends earlier than the grant')
    .option('--base <url>', 'relay address people reach (default: compute-grant.yaml relay.public_base)')
    .option('--qr-png <path>', 'also write the QR as a PNG (for a lecture screen)')
    .action((grantId: string, o) => {
      const seats = Number(o.seats);
      if (!Number.isInteger(seats) || seats < 1 || seats > 1000) fail('--seats must be 1..1000');
      const store = openStore();
      const grant = store.grant(grantId) ?? fail(`no grant ${grantId}`);
      if (grant.status !== 'active') fail('grant is revoked');
      const expires = o.expires ? (/^\d{4}-\d{2}-\d{2}$/.test(o.expires) ? `${o.expires}T23:59:59.000Z` : new Date(o.expires).toISOString()) : null;
      const result = issuePrivate(store, o, loadGrantPolicy(), () => ({ grant, code: store.share(grantId, seats, expires).code }));
      store.close();
      reportIssue(result, o, seats, expires && expires < grant.expires_at ? expires : grant.expires_at);
    });

  g.command('list').description('Your grants').action(() => {
    const store = openStore();
    for (const r of store.grants()) out(`${r.id}  ${r.status.padEnd(7)}  ${usd(store.spent(r.id)).padStart(8)} / ${usd(r.budget_micros)}  seats ${store.seats(r.id).length}  until ${r.expires_at.slice(0, 10)}  ${r.label}`);
    store.close();
  });

  g.command('seat-limit').description('Manage per-seat spending limits')
    .command('set <grant> [amount] [budget]')
    .description('Set the limit for future runs and new keys and optionally the grant budget (USD or KRW)')
    .option('--per-seat <amount>', 'per-seat limit (USD or KRW)')
    .option('--budget <amount>', 'grant budget (USD or KRW)')
    .action((grantId: string, amount: string | undefined, budget: string | undefined, o) => {
      if ((amount !== undefined && o.perSeat !== undefined) || (budget !== undefined && o.budget !== undefined)) return fail('Do not mix positional and option values for the same limit');
      const perSeat = o.perSeat ?? amount;
      const grantBudget = o.budget ?? budget;
      if (perSeat === undefined) return fail('--per-seat is required');
      const policy = loadGrantPolicy();
      const store = openStore();
      try {
        const grant = store.grant(grantId);
        if (!grant) throw new Error('Unknown grant');
        const per = parseMoney(perSeat, policy.display.krwPerUsd);
        const spec = policy.llmKeys[grant.provider];
        if (spec && per > spec.maxPerSeatMicros) throw new Error('Amount exceeds the provider seat limit');
        const { change, total, previous } = store.setSeatLimit(grantId, per,
          grantBudget === undefined ? undefined : parseMoney(grantBudget, policy.display.krwPerUsd));
        out(`change ${change} · per seat ${usd(per)} · budget ${usd(total)} · existing keys keep their limits`);
        const undoLimits = o.perSeat !== undefined
          ? `--per-seat ${previous.per_seat_micros / 1e6} --budget ${previous.budget_micros / 1e6}`
          : `${previous.per_seat_micros / 1e6} ${previous.budget_micros / 1e6}`;
        out(`Undo: eln grant seat-limit set ${grantId} ${undoLimits}`);
      } catch (error) {
        store.close();
        return fail((error as Error).message);
      }
      store.close();
    });

  g.command('usage <grant>').description('Who used how much (per seat) · codes · what is left').option('--json').action((grantId: string, o) => {
    const store = openStore();
    const policy = loadGrantPolicy();
    const session = buildInstructorSessions(store, policy, grantId).sessions[0];
    if (!session) { store.close(); return fail(`no grant ${grantId}`); }
    const runs = store.runs(session.grant);
    const seats = session.seats.map((s) => ({ seat: s.seatId, name: s.name, redeemed: s.redeemedAt, revoked: s.revoked, runs: s.totalRuns, spent: s.totalUsed, remaining: s.totalRemaining, providers: s.providers }));
    const view = { grant: session.grant, label: session.label, status: session.status, budget: session.budget, spent: session.spent, held: usd(Math.max(0, session.totalCommittedMicros - session.totalSpentMicros)), left: session.remainingShare, remainingShare: session.remainingShare, perSeatShare: session.perSeatShare, providers: session.providers, runs: runs.length, seats, codes: session.codes };
    store.close();
    if (o.json) { out(JSON.stringify(view, null, 2)); return; }
    out(`${view.grant} · ${view.label} · ${view.status} · spent ${view.spent} · held ${view.held} · left ${view.left} of ${view.budget} · per-seat ${view.perSeatShare} · runs ${view.runs}`);
    for (const p of view.providers) out(`  provider ${p.provider}  left ${p.remainingShare} / ${p.budget}  (per seat ${p.perSeatShare} · spent ${p.spent})`);
    for (const c of view.codes) out(`  code ${c.code}  ${c.used}/${c.seats} seats${c.revoked ? ' · revoked' : ''}`);
    for (const s of seats) out(`  seat ${s.seat}  ${s.name.padEnd(16)} runs ${String(s.runs).padStart(3)}  spent ${s.spent}  left ${s.remaining}${s.revoked ? ' · revoked' : ''}`);
  });

  g.command('keys <grant>').description('Key grants dashboard: per-seat used · left · totals (pulled from the provider) · expired/withdrawn keys switched off')
    .option('--json')
    .action(async (grantId: string, o) => {
      const policy = loadGrantPolicy();
      const store = openStore();
      const grant = store.grant(grantId) ?? fail(`no grant ${grantId}`);
      const client = await llmKeysClientFor(policy, grant);
      if (!client) fail(`not a key grant, or management key ${grant.secret_ref} is not stored`);
      const sync = await syncGrantKeys(store, client!, grantId);
      const seats = new Map(store.seats(grantId).map((x) => [x.id, x.name]));
      const krw = policy.display.krwPerUsd;
      const all = store.keys(grantId);
      const usedOf = (k: (typeof all)[number]) => (k.disabled_at ? (k.final_usage_micros ?? k.limit_micros) : k.usage_micros);
      const rows = all.map((k) => ({ seat: k.seat_id, name: seats.get(k.seat_id) ?? '', key: k.name, used: usd(usedOf(k)), left: usd(k.disabled_at ? 0 : Math.max(0, k.limit_micros - k.usage_micros)), limit: usd(k.limit_micros), state: k.disabled_at ? 'off' : k.waiting_until ? 'waiting' : 'live' }));
      const totalUsed = all.reduce((a, k) => a + usedOf(k), 0);
      const view = { grant: grantId, ...sync, used: usdKrw(totalUsed, krw), committed: usdKrw(store.committed(grantId), krw), budget: usdKrw(grant.budget_micros, krw), keys: rows };
      store.close();
      if (o.json) { out(JSON.stringify(view, null, 2)); return; }
      out(`${grantId} · ${grant.label} · keys live ${sync.live} · switched off now ${sync.disabled}${sync.unresolved ? ` · ${sync.unresolved} could not be switched off` : ''}`);
      out(`  used ${view.used} · committed ${view.committed} of ${view.budget}`);
      for (const r of rows) out(`  ${r.name.padEnd(16)} ${r.key.padEnd(10)} used ${r.used.padStart(8)} · left ${r.left.padStart(8)} / ${r.limit} · ${r.state}`);
    });

  const writeSheetFiles = (r: { csv: string; html: string }, csvPath?: string, htmlPath?: string): string[] => {
    const wrote: string[] = [];
    for (const [path, text] of [[csvPath, r.csv], [htmlPath, r.html]] as const) {
      if (!path) continue;
      const p = resolve(path);
      writeSecretFile(p, text);
      wrote.push(p);
    }
    return wrote;
  };

  g.command('sheet <grant>').description('Key grants without the app: mint N keys → a CSV and/or a printable page with one QR per key (files 0600)')
    .requiredOption('--count <n>').option('--out <file.csv>').option('--html <file.html>').option('--prefix <name>', 'seat names', 'sheet')
    .action(async (grantId: string, o) => {
      const policy = loadGrantPolicy();
      const n = Number(o.count);
      if (!Number.isInteger(n) || n < 1 || n > 500) fail('--count must be 1..500');
      if (!o.out && !o.html) fail('give --out <file.csv> and/or --html <file.html>');
      const store = openStore();
      const grant = store.grant(grantId) ?? fail(`no grant ${grantId}`);
      const spec = policy.llmKeys[grant.provider];
      const client = await llmKeysClientFor(policy, grant);
      if (!spec || !client) fail(`not a key grant, or management key ${grant.secret_ref} is not stored`);
      const r = await mintSheet(store, client!, spec!, grant, n, o.prefix, (t) => qrPng(t, 4));
      store.close();
      const wrote = writeSheetFiles(r, o.out, o.html);
      out(`${r.made} key(s) → ${wrote.join(' · ')} (0600 · the files hold the keys: hand them out, then delete them · withdraw all: eln grant revoke ${grantId})${r.stopped ? ` · stopped: ${r.stopped}` : ''}`);
    });

  issueOptions(g.command('class')).description('Issue relay seats for a class and optionally print a key sheet')
    .option('--provider <id>', 'override compute-grant.yaml class_default_provider (relay by default)')
    .option('--allow-direct-key', 'allow direct-key seats without image/3D relay or output clamp, including --with bundles')
    .requiredOption('--seats <n>', 'people who redeem the code in the Elanous desktop')
    .requiredOption('--per-seat-limit <amount>', 'hard limit of each key, e.g. 2 or 2800krw')
    .requiredOption('--valid-until <time>', 'keys end — YYYY-MM-DD = 23:59:59 that day (KST) · or 2027-01-04T18:00 (KST)')
    .option('--valid-from <time>', 'keys open — 2027-01-04T09:00 (KST) · no key works before')
    .option('--budget <amount>', 'whole-class stop (default: seats × limit) — keep the provider workspace cap at or under it')
    .option('--key-prefix <name>', 'key names <prefix>-001 …', 'class')
    .option('--workspace <slug>', 'provider workspace the keys are made in (its budget cap = fence 2) — required unless the policy names one · `default` = the account Default on purpose')
    .option('--label <text>', 'what students see as the giver')
    .option('--secret <id>', 'eln secret id of the workspace management key (default from policy)')
    .option('--with <providers>', 'add credit providers from class-bundle.yaml: meshy,runpod (each at --per-seat-limit) or meshy=0.60,runpod=0.40 (each its own per-seat share)')
    .option('--model <name>', 'class model — one of the policy choices (compute-grant.yaml codex.model_choices: luna · terra) · default = the policy model')
    .option('--sheet-count <n>', 'also mint N keys on a printed sheet (no app)', '0')
    .option('--sheet <file.csv>').option('--sheet-html <file.html>')
    .option('--base <url>', 'relay address people reach').option('--qr-png <path>', 'QR of the redeem link (lecture screen)')
    .action(async (o) => {
      const policy = loadGrantPolicy();
      const provider = o.provider ?? policy.classDefaultProvider ?? fail('missing class_default_provider in compute-grant.yaml');
      if (!Object.hasOwn(policy.llmKeys, provider)) fail(`no key provider «${provider}» in compute-grant.yaml llm_keys`);
      const spec = policy.llmKeys[provider]!;
      const seats = Number(o.seats);
      const sheetCount = Number(o.sheetCount);
      if (!Number.isInteger(seats) || seats < 0 || seats > 1000) fail('--seats must be 0..1000');
      if (!Number.isInteger(sheetCount) || sheetCount < 0 || sheetCount > 500) fail('--sheet-count must be 0..500');
      if (sheetCount > 0 && !o.sheet && !o.sheetHtml) fail('--sheet-count needs --sheet <file.csv> and/or --sheet-html <file.html>');
      const credits = o.with === undefined ? [] : (() => {
        try { return classCreditSpecs(o.with, policy); } catch (error) { return fail((error as Error).message); }
      })();
      if (credits.length && seats === 0) fail('--with requires at least one redeemable seat');
      const ws = classWorkspace(spec, o.workspace);
      // Every redeemable seat can use Codex tools, even without a credit bundle.
      if (seats > 0 && spec.delivery === 'key') {
        process.stderr.write('Warning: direct-key seats — image/3D tools not relayed, no output clamp. Requires --allow-direct-key.\n');
        if (ws.ok && !o.allowDirectKey) process.exit(1);
      }
      if (!ws.ok) return fail(ws.message);
      for (const credit of credits) {
        if (!(await secretPresent(credit.secretRef))) fail(`secret ${credit.secretRef} is not stored — run: eln secret set ${credit.secretRef}`);
      }
      const secret = o.secret ?? spec.managementSecret;
      if (!(await secretPresent(secret))) fail(missingManagementKeyMessage(secret, provider));
      const per = Math.min(parseMoney(o.perSeatLimit, policy.display.krwPerUsd), spec.maxPerSeatMicros);
      const budget = o.budget ? parseMoney(o.budget, policy.display.krwPerUsd) : per * (seats + sheetCount);
      const until = localTime(o.validUntil, policy.display.expiryUtcOffsetMinutes);
      const from = o.validFrom ? localTime(o.validFrom, policy.display.expiryUtcOffsetMinutes) : null;
      if (from && Date.parse(from) >= Date.parse(until)) fail('--valid-from must be before --valid-until');
      if (!/^[a-z0-9][a-z0-9-]{0,23}$/.test(o.keyPrefix)) fail('--key-prefix: lowercase letters, digits, dashes');
      const store = openStore();
      const result = issuePrivate(store, o, policy, () => {
        const made = createClassCode(store, policy, spec, { label: o.label ?? `${hostname().split('.')[0]}'s class credit`, provider, secretRef: secret, budgetMicros: budget, perSeatMicros: per, expiresAt: until, validFrom: from, keyPrefix: o.keyPrefix, workspace: ws.workspace, model: o.model }, seats, credits);
        if (!made.ok) throw new ClassInputError(made.message);
        return made;
      });
      const { grant } = result;
      const sheetOnly = !result.delivery && !o.json;
      const k = policy.display.krwPerUsd;
      if (sheetOnly) {
        const model = grant.model;
        out(`grant ${grant.id} · ${grant.label} · ${provider} keys ${o.keyPrefix}-001… · model ${model} · per seat ${usdKrw(per, k)} · budget ${usdKrw(budget, k)}${from ? ` · opens ${from}` : ''} · ends ${until}`);
      }
      let sheets: string[] | undefined;
      // The grant and code file are committed above. A sheet failure must still say what exists and how to end it (never the code itself).
      const issuedAlready = (why: string): never => {
        store.close();
        const files = [result.delivery?.codeFile, result.delivery?.qrFile].filter(Boolean).join(' · ');
        return fail(`${why}: grant ${grant.id} is already issued${files ? ` · code file ${files}` : ''} · hand it out as is, or withdraw: eln grant end ${grant.id}`);
      };
      if (sheetCount > 0) {
        let r: Awaited<ReturnType<typeof mintSheet>>;
        try {
          const client = await llmKeysClientFor(policy, grant);
          if (!client) return issuedAlready('sheet-issuance-failed (management key unreadable)');
          r = await mintSheet(store, client, spec, grant, sheetCount, 'sheet', (t) => qrPng(t, 4));
          sheets = writeSheetFiles(r, o.sheet, o.sheetHtml);
        } catch { return issuedAlready('sheet-issuance-failed'); }
        if (sheetOnly) out(`sheet ${r.made} key(s) → ${sheets.join(' · ')} (0600)${r.stopped ? ` · stopped: ${r.stopped}` : ''}`);
        else if (r.stopped) { process.stderr.write('sheet-issuance-stopped\n'); process.exitCode = 1; }
      }
      store.close();
      if (sheetOnly) {
        out(`watch: eln grant keys ${grant.id}   ·   withdraw all: eln grant end ${grant.id}`);
        out(`fence 2: set the provider workspace budget cap to ≤ ${usdKrw(budget, k)} in its console`);
      } else reportIssue(result, o, seats, until, sheets);
    });

  g.command('revoke <grant>').description('Stop a grant now (or one seat / one code) — the next call is refused')
    .option('--seat <seatId>').option('--code <code>')
    .action(async (grantId: string, o) => {
      const store = openStore();
      const done = o.seat ? store.revokeSeat(grantId, o.seat) : o.code ? store.revokeCode(grantId, String(o.code).toUpperCase()) : store.revokeGrant(grantId);
      out(done ? `revoked ${o.seat ? `seat ${o.seat}` : o.code ? `code ${o.code}` : `grant ${grantId}`}` : 'nothing to revoke (unknown or already revoked)');
      // key grants: the keys already handed out are disabled at the provider now (a code revoke only stops new seats)
      const grant = store.grant(grantId);
      if (grant && !o.code && store.keys(grantId, { seatId: o.seat, live: true }).length) {
        const client = await llmKeysClientFor(loadGrantPolicy(), grant);
        if (!client) { store.close(); fail(`management key ${grant.secret_ref} is not stored — keys stay live until it is (eln secret set ${grant.secret_ref})`); }
        const w = await withdrawKeys(store, client!, grantId, o.seat);
        out(`keys disabled ${w.disabled}${w.failed ? ` · ${w.failed} could not be disabled — run again` : ''}`);
      }
      store.close();
    });

  // SESSION-RESET (grant side · 대표 12-10): the class is over — every seat stops at once, every key is switched off, every code is
  // closed, and the session-end row is the clear signal (devices see `status: revoked` on /v1/grant/me and their tools get
  // «The class session has ended.» from the relay; the device-side clear is `eln grant release` / the desktop's Remove).
  g.command('end <codeOrGrant>').description('End a class session: withdraw every seat ⊕ key ⊕ code now and record the clear signal')
    .action(async (grantId: string) => {
      const store = openStore();
      const r = await endClassSession({ store, grantId, keysClient: (grant) => llmKeysClientFor(loadGrantPolicy(), grant), auditPath: grantAuditPath(), out });
      store.close();
      if (r.exitCode) process.exit(1);
    });

  g.command('resume <grant>').description('Resume a paused grant (paused when a run could not confirm its GPU stopped — check RunPod first)')
    .action((grantId: string) => {
      const store = openStore();
      const done = store.resumeGrant(grantId);
      store.close();
      out(done ? `resumed grant ${grantId}` : 'nothing to resume (unknown, active or revoked)');
    });

  g.command('device-key').description('Create a DPAPI-held worker key; print its public key for HQ enrollment')
    .action(async () => { out((await import('./worker-device.js')).deviceIdentity().publicKey); });
  g.command('device-worker <host> <base>').option('--install-logon', 'Keep the worker running after user logon')
    .action(async (host: string, base: string, opts: { installLogon?: boolean }) => {
      if (process.platform !== 'win32') throw Error('Owned workers require Windows');
      if (opts.installLogon) {
        const { installWindowsLogonTask, resolveWindowsDaemonCommand } = await import('../../nexus/install/windows-logon.js');
        const { workerPolicy } = await import('./worker-local.js');
        const command = [...resolveWindowsDaemonCommand().slice(0, 2), 'grant', 'device-worker', host, base];
        out(JSON.stringify(await installWindowsLogonTask({ taskName: workerPolicy().task_name, command })));
      } else while (true) {
        try { await (await import('./spot-cell.js')).runSpotHeartbeat(base, base + '/v1/spot/nonce', fetch, { deviceHost: host }); }
        catch {
          (await import('../../debug/log.js')).debug.log('worker.device', 'disconnected', { host });
          process.stderr.write('Worker disconnected; retrying enrollment heartbeat.\n');
        }
        await Bun.sleep(loadGrantPolicy().spot!.heartbeat);
      }
    });
  g.command('spot-user-data <base>').description('Render signed turnkey cloud user-data')
    .action(async (base: string) => { out((await import('./spot-bootstrap.js')).spotUserData(base)); });
  g.command('spot-cell <base> <nonce>').description('Start the outbound AWS spot heartbeat')
    .option('--ready-deadline <epochMs>', 'Bootstrap readiness deadline')
    .option('--turnkey', 'Require scoped credentials and pinned runtime readiness')
    .action(async (base: string, nonce: string, opts: { turnkey?: boolean; readyDeadline?: string }) => (await import('./spot-cell.js')).runSpotHeartbeat(base, nonce, fetch, { turnkey: !!opts.turnkey, ...(opts.readyDeadline ? { readyDeadline: Number(opts.readyDeadline) } : {}) }));
  g.command('spot <action> [instance]').description('Relay-local spot control (expect/enroll from stdin, status, revoke, revoke-all)')
    .action(async (action: string, instance?: string) => {
      const store = openStore();
      try {
        if (action === 'revoke-all' || action === 'revoke' && instance) {
          revokeSpot(store.db, action === 'revoke' ? instance : undefined);
          return;
        }
        const p = loadGrantPolicy().spot;
        if (!p) throw Error('Missing spot policy');
        if (['enqueue', 'result', 'event', 'demand'].includes(action)) {
          const { spotJobs, pullPolicy } = await import('./spot-jobs.js');
          out(JSON.stringify(spotJobs(store.db, pullPolicy(p)).admin(action, JSON.parse(await Bun.stdin.text()))));
        } else if (action === 'enroll' && instance) {
          const { enrollDevice } = await import('./worker-device.js');
          enrollDevice(store.db, p, instance, await Bun.stdin.text());
        } else if (action === 'expect') expectSpot(store.db, p, JSON.parse(await Bun.stdin.text()));
        else if (action === 'status' && instance) out(JSON.stringify(spotStatus(store.db, p, instance)));
        else throw Error('Expected expect, status <instance>, revoke <instance> or revoke-all');
      } finally { store.close(); }
    });
  g.command('bind-org <grant> <org>').description('Bind an unused server-defined grant to an organization')
    .action((grant: string, org: string) => {
      const store = openStore();
      try { new OrgCodeBatches(store, () => { throw new Error('Not needed for server binding'); }).bind(grant, org); }
      finally { store.close(); }
    });
  g.command('serve-office').description('Run only the door for enrolled office PCs (loopback; closed until its operating values open it)')
    .action(async () => {
      const { officeDoorPolicy, serveOfficeDoor } = await import('./office-door.js');
      if (!officeDoorPolicy().enabled) fail('The office PC door is closed (office_door in compute-grant.yaml · eln ops-value).');
      const server = serveOfficeDoor({ store: openStore(), grant: loadGrantPolicy, door: officeDoorPolicy,
        record: (row) => { appendAuditSafe(grantAuditPath(), 'compute-grant.audit.v1', row as unknown as Record<string, unknown>, { mode: 0o600 }); } });
      out(`office PC door on http://${server.hostname}:${server.port} · ${officeDoorPolicy().pcs.length} PC(s)`);
    });
  g.command('serve').description('Run the relay on this machine (holds the key · runs jobs for seat holders)')
    .option('--bind <addr>').option('--port <n>')
    .action(async (o) => {
      const policy = loadGrantPolicy();
      const store = openStore();
      settleUnfinishedRuns(store, (id) => { const job = policy.jobs[id]; return job ? holdMicros(job) : 0; }); // before the sweep: a run that only waited cost nothing
      const swept = store.sweepStaleHolds(Math.max(...Object.values(policy.jobs).map((j) => j.maxSeconds), 60) * 1000 + 120_000);
      const files = new GrantFiles(store.db, join(effectiveInstanceRoot(), 'compute-grant', 'files'), () => policy.files); // GRANT-MESHY-GLB-KEEP
      const expired = files.sweep();
      const { getSecretAsync } = await import('../../nexus/config/secrets/index.js');
      const record = (row: object) => appendAuditSafe(grantAuditPath(), 'compute-grant.audit.v1', row as unknown as Record<string, unknown>, { mode: 0o600 });
      // GRANT-CLASS-LLM-ALL-TOOLS — `/llm/<surface>/…` for `delivery: relay` grants (seat token in · seat key only in this memory)
      const llm = makeLlmRelay({ store, policy: () => policy, llmKeysFor: (grant) => llmKeysClientFor(policy, grant), record });
      const { relayUrlHere } = await import('../../llm/brain-relay/serve-facts.js');
      const { openMemberServerStore } = await import('../../nexus/members/open-member-store.js');
      let orgMembers: ReturnType<typeof openMemberServerStore> | undefined;
      const relay = makeGrantRelay({
        orgMembers: () => orgMembers ??= openMemberServerStore(),
        spot: { url: relayUrlHere, token: async () => (await getSecretAsync('brain-relay')) ?? null },
        store, policy: () => policy, adapters: { runpod: runpodAdapter(), meshy: meshyAdapter({ maxConcurrent: policy.line?.lanes.meshy?.atOnce }), higgsfield: higgsfieldAdapter(), 'runpod-serverless': runpodServerlessAdapter({ host: policy.runpodServerlessHost }) }, llm,
        keyFor: async (grant) => (await getSecretAsync(grant.secret_ref)) ?? null,
        // set below from the socket (any client-sent value is overwritten) · behind a proxy all callers share one address
        peer: (req) => req.headers.get('x-eln-peer') || null,
        record,
        llmKeysFor: (grant) => llmKeysClientFor(policy, grant),
        files,
      });
      // key grants: every 5 minutes pull usage and disable keys past their day (the provider's expiry is the first fence)
      const sweepKeys = async () => {
        for (const gr of store.grants()) {
          if (!policy.llmKeys[gr.provider] || store.keys(gr.id, { live: true }).length === 0) continue;
          try { const c = await llmKeysClientFor(policy, gr); if (c) await syncGrantKeys(store, c, gr.id); } catch { /* next round */ }
        }
      };
      // the same 5-minute tick also runs the file retention sweep once a day (files.sweepIfDue · §9e)
      setInterval(() => { void sweepKeys(); files.sweepIfDue(); }, 300_000); // 출처: 내부 문서 `COMPUTE-GRANT` §9b — expiry sweep cadence
      const server = serveGrantRelay({
        relay,
        hostname: o.bind ?? policy.relay.bind,
        port: Number(o.port ?? policy.relay.port),
        trustedProxies: policy.relay.trustedProxies,
      });
      out(`compute-grant relay on http://${server.hostname}:${server.port}${swept ? ` · closed ${swept} stale hold(s)` : ''}${expired ? ` · removed ${expired} expired file(s)` : ''}${files.stuck().length ? ` · ${files.stuck().length} expired file(s) could not be removed` : ''}`);
    });

  // — seat holder —
  const seatsPath = () => seatsFile(effectiveInstanceRoot());
  g.command('redeem <codeOrLink>').description('Accept a shared credit on this device (shows what you get first)')
    .option('--relay <url>', 'relay address when you only have the code').option('--name <name>', 'how the sharer sees you').option('--yes', 'accept without asking')
    .action(async (input: string, o) => {
      const p = await previewCode(input, { relay: bareCodeRelay(o.relay), seatsPath: seatsPath() }); // bare code → policy relay
      if (!p.ok) fail(p.message);
      const ok = p as Extract<typeof p, { ok: true }>;
      out(ok.held ? `This device already has a seat on this code — Credit by ${ok.offer.from}${ok.offer.until ? ` · until ${untilLocal(ok.offer.until)}` : ''}`
        : `Use ${ok.offer.from} for ${ok.offer.jobs.join(', ')} · up to ${ok.offer.perSeat} · until ${untilLocal(ok.offer.until)}`);
      if (ok.offers) out(`Benefits: ${ok.offers.map((offer) => `${offer.provider} (up to ${offer.perSeat})`).join(' · ')}`);
      if (!o.yes) {
        process.stdout.write('Accept? [y/N] ');
        // stdin closed (a script, a pipe) = no answer = not accepted — never wait forever (CLASS-CODE-EDGES-1212)
        const line = await new Promise<string>((r) => { process.stdin.once('data', (d) => r(String(d))); process.stdin.once('end', () => r('')); process.stdin.resume(); })
          .finally(() => { process.stdin.removeAllListeners('data'); process.stdin.removeAllListeners('end'); process.stdin.pause(); });
        if (!/^y/i.test(line.trim())) { out('not accepted'); process.exit(0); }
      }
      let given: (ClassLlmSetup & { via?: string }) | null = null;
      const r = await redeemCode(input, { meshyCodex: localCodexDeps(), relay: ok.relay, install: installId(effectiveInstanceRoot()), name: o.name ?? hostname().split('.')[0]!, seatsPath: seatsPath(),
        onLlm: (llm, ctx) => { given = llm; return applyClassLlm(llm, localCodexDeps(), ctx.grant); } });
      if (!r.ok) fail(r.message);
      const done = r as Extract<typeof r, { ok: true }>;
      showRedeemed(done, out);
      if (done.llm) out(done.llm.applied ? 'Codex desktop is set up for this credit — restart Codex (sign in with your ChatGPT account as usual).' : `Codex setup: ${done.llm.detail}`);
      const llmGiven = given as (ClassLlmSetup & { via?: string }) | null;
      if (llmGiven && done.llm?.applied) {
        const brainSeat = readSeats(seatsPath()).find((x) => x.seat === done.seat);
        out(brainLine(await applyClassBrain(llmGiven, brainSeat?.grant ?? '', liveBrainDeps(seatsPath()), brainSeat).catch((e) => ({ ok: false as const, detail: String((e as Error)?.message ?? e).replaceAll(llmGiven.key, '[key]') }))));
      }
      process.exit(0);
    });

  // DESKTOP-WIN-CODE-BRAIN-WSL: the Windows desktop redeems once and hands the seat ⊕ its key to the eln inside WSL (where the
  // daemon — the Elanous brain — runs). JSON on stdin only (never argv · never printed). One seat per PC.
  g.command('adopt').description('Take a seat this PC already redeemed on its other side (the Windows desktop → WSL) — JSON on stdin')
    .requiredOption('--stdin', 'read {seat, llm} from stdin')
    .option('--json')
    .action(async (o: { json?: boolean }) => {
      const input = await new Promise<string>((res) => { let t = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (d) => { t += d; }); process.stdin.on('end', () => res(t)); });
      const r = await adoptOnDevice(input, { seatsPath: seatsPath() });
      out(o.json ? JSON.stringify({ ok: r.ok, message: r.message, ...(r.brain ? { brain: { ok: r.brain.ok, detail: r.brain.detail } } : {}) }) : r.message);
      if (!r.ok) process.exitCode = 1;
    });

  g.command('codex').description('Class credit in Codex desktop: --undo removes what redeem set up (config section ⊕ environment variable)')
    .option('--undo')
    .option('--undo-own-key', 'undo the personal key setup')
    .option('--own-key <provider>', 'configure a direct provider key read from stdin (never argv)')
    .action(async (o) => {
      if (o.ownKey && (o.undo || o.undoOwnKey)) { fail('choose --own-key or --undo'); return; }
      if (o.ownKey) {
        const input = await new Promise<string>((resolve) => { let text = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (d) => { text += d; }); process.stdin.on('end', () => resolve(text)); });
        const { applyOwnCodexKey } = await import('../../codex/setup.js');
        const result = await applyOwnCodexKey(o.ownKey, input.trim(), localCodexDeps());
        if (!result.ok) { fail('reason' in result ? result.reason : result.detail ?? 'Could not configure Codex'); return; }
        out('Codex direct key configured · undo with eln grant codex --undo-own-key');
        return;
      }
      const seat = readSeats(seatsPath()).find((s) => s.llm);
      if (o.undoOwnKey) {
        const u = await undoClassLlm('', localCodexDeps(), 'personal-key');
        out(u.notOwner ? 'Codex is set up by another code — left as it is.' : 'Personal Codex setup undone.');
        return;
      }
      if (!o.undo) { out(seat?.llm ? `Codex uses ${seat.llm.provider} (${seat.llm.model}) as its default provider · key ${seat.llm.envKey} in its .env · until ${seat.llm.expiresAt ?? seat.until}` : 'No class credit on this device.'); return; }
      if (configureMeshySeat(localCodexDeps())) {
        out('Meshy seat removed from Codex.');
        if (!seat?.llm) return;
      }
      const envKey = seat?.llm?.envKey ?? Object.values(loadGrantPolicy().llmKeys)[0]?.codex.envKey ?? 'ELANOUS_OPENROUTER_KEY';
      const u = await undoClassLlm(envKey, localCodexDeps(), seat?.grant);
      if (u.notOwner) { out('Codex is set up by another code now — left as it is.'); return; }
      out(`config ${u.configChanged ? 'restored' : 'unchanged'} · ${envKey} ${u.envCleared ? 'removed' : 'could not be removed'}`);
    });

  g.command('release [grant]').description('Give your class seat back (e.g. you have a paid ChatGPT account): key switched off · Codex setup undone')
    .action(async (grant?: string) => {
      const r = await releaseClassSeat({ seatsPath: seatsPath(), codexDeps: localCodexDeps(), grant, out });
      // a named code that is not (or no longer) on this device is already released — idempotent, exit 0 (the desktop's Remove
      // asks this side for the same grant after a chat turn may already have cleared it · 12-12 run)
      if (!r.ok && grant && r.message === 'No class credit on this device.') { out(r.message); return; }
      if (!r.ok) fail(r.message);
    });

  // GRANT-CLASS-LLM-ALL-TOOLS: one code, every tool — what the relay seat gives each tool on this device (never a provider key)
  g.command('tools').description('Class credit in your AI tools: Codex · Claude Code · Claude Desktop · Antigravity (--apply claude-code · --undo claude-code)')
    .option('--apply <tool>').option('--undo <tool>')
    .action(async (o: { apply?: string; undo?: string }) => {
      if (o.undo) { // no seat needed — the setup may outlive a released seat
        if (o.undo !== 'claude-code') fail('only claude-code is undone here (Codex: eln grant codex --undo)');
        const u = undoClaudeCodeOnDevice({ seatsPath: seatsPath(), codexDeps: localCodexDeps() });
        if (!u.ok) fail(u.message);
        out(u.message);
        return;
      }
      const picked = classToolsSeat(readSeats(seatsPath()));
      if (!picked) fail('No class credit on this device — redeem a code first.');
      const seat = picked!.seat;
      const relaySeat = picked!.relay;
      if (!relaySeat) fail('This class credit gives a key to Codex only — other tools need a relay class code.');
      if (o.apply) {
        if (o.apply !== 'claude-code') fail('only claude-code is written here (Claude Desktop: enter the values shown by `eln grant tools`)');
        const r = await applyClaudeCodeFromSeat(seat!);
        if (!r.ok) fail(r.detail ?? 'could not set up Claude Code');
        const model = r.model;
        out(`Claude Code uses the class credit${model ? ` (${model})` : ''} — start a new session${r.detail ? ` · ${r.detail}` : ''}`);
        return;
      }
      for (const row of toolPlan({ relay: seat!.relay, token: seat!.token })) {
        out(`${row.tool.padEnd(15)} ${row.how.padEnd(13)} ${row.detail}`);
        if (row.values) for (const [k, v] of Object.entries(row.values)) out(`${''.padEnd(29)}${k} = ${v}`);
      }
    });

  g.command('me').description('Your seats on shared credits (badge)').action(async () => {
    for (const s of readSeats(seatsPath())) {
      const b = await seatBadge(s).catch((e) => ({ ok: false as const, code: 'unreachable', message: String((e as Error).message) }));
      const ended = b.ok ? b.badge.ended : undefined;
      // CLASS-CODE-EDGES-1212: a withdrawn / ended credit says so — and how to clear this device — instead of showing money left
      out(!b.ok ? `${s.from}: ${b.message || b.code}`
        : ended ? `Credit by ${b.badge.from} · ${b.badge.left} left · ${ended === 'withdrawn' ? 'withdrawn by the person who shared it' : `ended ${untilLocal(String(b.badge.until))}`} · clear this device: eln grant release`
        : `Credit by ${b.badge.from} · ${b.badge.left} left · until ${untilLocal(String(b.badge.until))} · ${b.badge.jobs.join(',')}`);
    }
  });

  g.command('run <job>').description('Run one job on a shared credit (e.g. gpu-probe · text-to-3d --prompt "a wooden chair")')
    .option('--prompt <text>', 'the prompt for a generation job (text-to-3d)')
    .action(async (job: string, o: { prompt?: string }) => {
    const seat = readSeats(seatsPath()).find((s) => s.jobs.includes(job));
    if (!seat) fail(`no seat allows ${job} — redeem a code first`);
    const r = await runOnSeat(seat!, job, o.prompt ? { prompt: o.prompt } : undefined);
    if (!r.ok) fail(`${r.message || r.code}${r.left ? ` · ${r.left} left` : ''}`);
    out(`ok · ${JSON.stringify((r as { output?: unknown }).output)} · cost ${(r as { cost?: string }).cost} · ${(r as { left?: string }).left} left`);
  });
}
