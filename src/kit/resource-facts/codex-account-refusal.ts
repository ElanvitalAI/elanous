// CODEX-PAID-REFUSE-UNREAD — may this codex account run here at all? One answer for every road that picks a codex login
// (codex CLI child · mission · codex app-server child · the direct provider · the owner's mirror push).
// Observation: `llm-policy/codex-account-refused` names the account and the reason (no login, no id).
// Judgment: a ban outranks a named account (ELANOUS_CODEX_ACCOUNT). A host that borrows the owner's login and has not read HQ's
//   decision does not know whether paid credits are banned, so an account that may bill credits is refused there.
// Recovery: the caller picks another account or fails with the reason — it never falls back to the host's ~/.codex.
// 12-22: a ban set at HQ 06:18 never reached the remote hosts (their own ledgers were empty = «no ban»); ~3,500 credits left after it.
import type { AccountDecision, LlmAccountDecision } from './llm-decide.js';
import { existsSync } from 'node:fs';
import { prodInstanceRoot, sameInstanceRoot } from '../../instance/resolve.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { isUnderTestRunner } from '../../oauth/store.js';
import { debug } from '../../debug/log.js';

const CODEX = 'openai-codex';
/** Layers whose skip is a ban, not a ranking hint (levels and phases only re-order accounts). */
const BAN_LAYERS: ReadonlySet<string> = new Set(['CEO', 'OP', 'RES', 'GUARDIAN', 'safety']);
/** Said by a person or the guardian, not by a level or a phase. */
export const isBanLayer = (layer: string): boolean => BAN_LAYERS.has(layer);
/** Layers of the shipped pack and its rules — everything else is an override somebody set. */
const RULE_LAYERS: ReadonlySet<string> = new Set(['pack', 'phase', 'level']);

const ROOM_UNREAD = 'subscription room unknown on this host', HQ_UNREAD = 'this account may bill paid credits and this host has not read HQ\'s decision';
/** Pure: did the server refuse only because it could not read the numbers? The account itself is not banned by that. */
export const hostCouldNotRead = (refusal: string): boolean => refusal.includes(ROOM_UNREAD) || refusal.includes(HQ_UNREAD);

export interface RefusalFacts {
  /** the guardian's subscription levels are measured and fresh here */
  readonly levelsKnown: boolean;
  /** this host borrows the owner's login and could not read HQ's decision */
  readonly hqUnread: boolean;
  /** the pack says the account may bill credits */
  readonly mayBill: boolean;
}

/** Pure: why this account may not run (null = it may). */
export function codexAccountRefusalOf(a: AccountDecision, f: RefusalFacts): string | null {
  if (a.skip.value && a.skip.winner && BAN_LAYERS.has(a.skip.winner.layer)) return a.skip.winner.why;
  if (!a.credits.value && (a.level === 'L3' || (f.mayBill && !f.levelsKnown)))
    return `${a.credits.winner?.why ?? 'credits denied'}${a.level === 'L3' ? '' : ` — ${ROOM_UNREAD}`}`;
  if (f.hqUnread && f.mayBill && a.credits.value && (!a.credits.winner || RULE_LAYERS.has(a.credits.winner.layer)))
    return HQ_UNREAD;
  return null;
}

/** Pure: did the host itself ban this account? `skip` closes any account (the 85 % stop of a free one too); credits denied by somebody
 *  closes one that may bill. The host's layers are already ranked in the row, so an allow above a deny opens it again. */
export function hostBanOf(a: AccountDecision, mayBill: boolean): string | null {
  if (a.skip.value && a.skip.winner && BAN_LAYERS.has(a.skip.winner.layer)) return a.skip.winner.why;
  return mayBill && !a.credits.value && a.credits.winner && BAN_LAYERS.has(a.credits.winner.layer) ? a.credits.winner.why : null;
}

/** CODEX-UNNAMED-NEVER-DEFAULT — on a fleet host that knows another codex account, nobody lands on `default` without naming it:
 *  its owner may pay credits for it. 12-22: a union body and six hand tabs started there because no account was named; a ban was the
 *  only thing in the way, and only where it could be read. An install with one login, or with no fleet, keeps its own login. */
export function unnamedDefaultRefusalOf(i: { readonly account: string; /** the account the caller named */ readonly name?: string; readonly fleet: boolean;
  /** the other accounts this host knows, usable or not */ readonly others: readonly string[]; /** the rotation answered «a rate-limit reset is available» */ readonly resetting?: boolean }): string | null {
  if (i.account !== 'default' || i.name === 'default' || !i.fleet || !i.others.length) return null;
  if (i.resetting) return `every one of ${i.others.join(' · ')} is used up and has a rate-limit reset that may be in use now; try again shortly`;
  if (i.name) return `${i.name} was named but its login is not on this host, and default is not its substitute`;
  return `nobody named an account and none of ${i.others.join(' · ')} can run now; name one with ELANOUS_CODEX_ACCOUNT`;
}
/** The route order without `default`; never empty while another account is known (an empty order means «no limit»). */
export function orderWithoutDefault(order: readonly string[] | undefined, others: readonly string[]): readonly string[] {
  const kept = (order ?? []).filter(name => name !== 'default');
  return kept.length ? kept : others;
}
/** Does this host share codex logins with a fleet: it owns them, borrows them, or holds the pushed mirror. */
export function codexFleetHost(): boolean {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const m = require('../../oauth/codex-owner-mirror.js') as typeof import('../../oauth/codex-owner-mirror.js');
  return m.isCodexTokenOwnerHost() || m.shouldUseCodexOwnerMirror() || existsSync(m.codexOwnerMirrorAuthPath());
}

/** DEFAULT-ACCOUNT-ON-OWNER-HOST: why this account may not run on `host` (absent = here) · null = it may. An account marked
 *  `only_on: owner` keeps its login on the token owner host: no copy is sent, so every other host would answer «refused».
 *  12-23 06:52: its window reopened, the brain door offered it to servers first and seven minutes of reviews ended with no verdict. */
export function codexOwnerOnlyRefusal(account: string, host?: string): string | null {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const row = (require('./llm-accounts.js') as typeof import('./llm-accounts.js')).loadLlmAccountPack().pack?.providers[CODEX]?.accounts[account];
  if (!row?.ownerOnly) return null;
  const m = require('../../oauth/codex-owner-mirror.js') as typeof import('../../oauth/codex-owner-mirror.js');
  const { getUserConfig } = require('../../user-config.js') as typeof import('../../user-config.js');
  const { normalizeCredentialHost, resolveCodexCredentialOwnerHost } = require('../../nexus/config/secrets/cred-owner.js') as typeof import('../../nexus/config/secrets/cred-owner.js');
  /* eslint-enable @typescript-eslint/no-require-imports */
  if (host === undefined) return codexFleetHost() && !m.hostOwnsCodexLogins() ? `the login of ${account} stays on its owner host` : null;
  let owner: string | undefined;
  try { owner = resolveCodexCredentialOwnerHost(getUserConfig()); if (owner && normalizeCredentialHost(host) === owner) return null; } catch { /* a name that is no host name is not the owner */ }
  // A host that borrows logins does not know the owner's name: for its own name the answer is the one above.
  return owner || !m.hostOwnsCodexLogins() && codexFleetHost() ? `the login of ${account} stays on its owner host, not on ${host}` : null;
}
/** May a run that named no account use `default` here: the owner host, for an account kept there, while nothing refuses it. */
export function ownerMayUseDefault(observeOnly = false): boolean {
  /* eslint-disable @typescript-eslint/no-require-imports */
  const m = require('../../oauth/codex-owner-mirror.js') as typeof import('../../oauth/codex-owner-mirror.js');
  const row = (require('./llm-accounts.js') as typeof import('./llm-accounts.js')).loadLlmAccountPack().pack?.providers[CODEX]?.accounts.default;
  /* eslint-enable @typescript-eslint/no-require-imports */
  return row?.ownerOnly === true && m.isCodexTokenOwnerHost() && codexAccountRefusal('default', undefined, undefined, observeOnly) === null;
}

export interface CodexRefusalPorts {
  /** the account's login is kept on another host */
  readonly elsewhere?: (account: string) => string | null;
  readonly decision: () => LlmAccountDecision;
  readonly hqUnread: () => boolean;
  readonly mayBill: (account: string) => boolean;
  /** a ban in the host's own ledger that this isolated child does not carry */
  readonly hostBan?: (account: string, mayBill: boolean) => string | null;
}

/* eslint-disable @typescript-eslint/no-require-imports */
/** A host with the owner's borrowed login whose policy read did not come from HQ. The owner itself, and an install with its own
 *  login and no fleet, decide with their own ledger. A Pod carries the host's decided snapshot. */
function liveHqUnread(): boolean {
  // A proof universe under the test runner must not read the real host's owner mirror — the same isolation rule as
  // liveHostBan below. Without this, BUN_TEST reads the operator host's real mirror state and refuses every paid
  // account («HQ unread») in universes that never carried that decision.
  if (isUnderTestRunner(process.env)) return false;
  const mirror = require('../../oauth/codex-owner-mirror.js') as typeof import('../../oauth/codex-owner-mirror.js');
  if (process.env.ELANOUS_SUBSTRATE === 'pod' || mirror.isCodexTokenOwnerHost()) return false;
  if (!mirror.shouldUseCodexOwnerMirror() && !mirror.hostOwnerMirrorExists()) return false;
  const { readLlmPolicyEvents } = require('./llm-decide.js') as typeof import('./llm-decide.js');
  const read = readLlmPolicyEvents();
  return read.hqStateUnavailable !== false && read.hqPolicy !== 'fresh';   // the bundle HQ sent is HQ's decision too
}
/** A capsule or a test-state child keeps its own ledger, so what was decided on its host is not in it: the host's own answer, from the
 *  host's ledger. Decided once per process per ledger TTL; the operating universe itself has nothing to add. */
let hostDecision: { at: number; accounts: readonly AccountDecision[] } | null = null;
function liveHostBan(account: string, mayBill: boolean): string | null {
  const root = prodInstanceRoot();
  if (isUnderTestRunner(process.env) || sameInstanceRoot(root, elanousStateRoot())) return null;
  const D = require('./llm-decide.js') as typeof import('./llm-decide.js');
  const now = Date.now();
  if (!hostDecision || now - hostDecision.at >= D.LEDGER_TTL_MS) {
    const L = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    const K = require('../../resource-ledger/kind-reader.js') as typeof import('../../resource-ledger/kind-reader.js');
    const file = L.resourceLedgerPath(root);
    const events = existsSync(file) ? K.readResourceLedgerKinds(['llm-override', 'llm-state'], file) : [];
    const loaded = (require('./llm-accounts.js') as typeof import('./llm-accounts.js')).loadLlmAccountPack();
    hostDecision = { at: now, accounts: events.length ? D.decideLlmAccounts({ loaded, state: D.latestState(events), events, now: new Date(now) }).accounts : [] };
  }
  const row = hostDecision.accounts.find(a => a.provider === CODEX && a.account === account);
  const why = row ? hostBanOf(row, mayBill) : null;
  return why && `this host's ban: ${why}`;
}

export const liveCodexRefusalPorts: CodexRefusalPorts = {
  // the pure decision: this runs before every codex turn, so no pace read, no stale-state report, nothing written
  decision: () => {
    const D = require('./llm-decide.js') as typeof import('./llm-decide.js');
    const { events } = D.readLlmPolicyEvents();
    return D.decideLlmAccounts({ loaded: (require('./llm-accounts.js') as typeof import('./llm-accounts.js')).loadLlmAccountPack(), state: D.latestState(events), events, now: new Date() });
  },
  elsewhere: account => codexOwnerOnlyRefusal(account),
  hostBan: liveHostBan,
  hqUnread: liveHqUnread,
  mayBill: (account) => {
    const row = (require('./llm-accounts.js') as typeof import('./llm-accounts.js')).loadLlmAccountPack().pack?.providers[CODEX]?.accounts[account];
    return row !== undefined && row.credits !== false;
  },
};
/* eslint-enable @typescript-eslint/no-require-imports */

/** Why `account` may not run on this host now (null = it may · an install without the account pack keeps its config keys). */
export function codexAccountRefusal(account: string, ports: CodexRefusalPorts = liveCodexRefusalPorts, decided?: LlmAccountDecision, observeOnly = false): string | null {
  const d = decided ?? ports.decision();
  const row = d.accounts.find(a => a.provider === CODEX && a.account === account);
  if (!d.revision || !row) return null;
  const mayBill = ports.mayBill(account);
  const why = ports.elsewhere?.(account) ?? codexAccountRefusalOf(row, { levelsKnown: d.stateAt !== null && !d.stateStale, hqUnread: ports.hqUnread(), mayBill })
    ?? ports.hostBan?.(account, mayBill) ?? null;
  if (why && !observeOnly) { try { debug.log('llm-policy', 'codex-account-refused', { account, why }, { level: 'warn' }); } catch { /* observation only */ } }
  return why;
}

/** The account a refusal text names (null = the text is not a refusal). */
export const codexRefusedAccount = (text: string): string | null => /Codex account refused: ([a-z0-9][a-z0-9_-]*) —/u.exec(text)?.[1] ?? null;
export class CodexAccountRefusedError extends Error {
  constructor(readonly account: string, why: string) { super(`Codex account refused: ${account} — ${why}`); this.name = 'CodexAccountRefusedError'; }
}
/** Throw instead of running on a banned account. */
export function assertCodexAccountAllowed(account: string, ports?: CodexRefusalPorts, observeOnly = false): void {
  const why = codexAccountRefusal(account, ports, undefined, observeOnly);
  if (why) throw new CodexAccountRefusedError(account, why);
}
