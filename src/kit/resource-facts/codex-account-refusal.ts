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
import type { LlmOverrideSet, LlmPolicyLedgerEvent } from '../../resource-ledger/llm-policy-events.js';
import { debug } from '../../debug/log.js';

const CODEX = 'openai-codex';
/** Layers whose skip is a ban, not a ranking hint (levels and phases only re-order accounts). */
const BAN_LAYERS: ReadonlySet<string> = new Set(['CEO', 'OP', 'RES', 'GUARDIAN', 'safety']);
/** Layers of the shipped pack and its rules — everything else is an override somebody set. */
const RULE_LAYERS: ReadonlySet<string> = new Set(['pack', 'phase', 'level']);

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
    return `${a.credits.winner?.why ?? 'credits denied'}${a.level === 'L3' ? '' : ' — subscription room unknown on this host'}`;
  if (f.hqUnread && f.mayBill && a.credits.value && (!a.credits.winner || RULE_LAYERS.has(a.credits.winner.layer)))
    return 'this account may bill paid credits and this host has not read HQ\'s decision';
  return null;
}

export interface CodexRefusalPorts {
  readonly decision: () => LlmAccountDecision;
  readonly hqUnread: () => boolean;
  readonly mayBill: (account: string) => boolean;
  /** a ban in the host's own ledger that this isolated child does not carry */
  readonly hostBan?: (account: string) => string | null;
}

/* eslint-disable @typescript-eslint/no-require-imports */
/** A host with the owner's borrowed login whose policy read did not come from HQ. The owner itself, and an install with its own
 *  login and no fleet, decide with their own ledger. A Pod carries the host's decided snapshot. */
function liveHqUnread(): boolean {
  const mirror = require('../../oauth/codex-owner-mirror.js') as typeof import('../../oauth/codex-owner-mirror.js');
  if (process.env.ELANOUS_SUBSTRATE === 'pod' || mirror.isCodexTokenOwnerHost()) return false;
  if (!mirror.shouldUseCodexOwnerMirror() && !mirror.hostOwnerMirrorExists()) return false;
  const { readLlmPolicyEvents } = require('./llm-decide.js') as typeof import('./llm-decide.js');
  return readLlmPolicyEvents().hqStateUnavailable !== false;
}
/** A capsule or a test-state child keeps its own ledger, so the bans set on its host are not in it: the host's active overrides that
 *  reach this account (skip · credits_deny). Read once per process per ledger TTL; the operating universe itself has nothing to add. */
let hostBans: { at: number; rows: readonly LlmOverrideSet[] } | null = null;
function liveHostBan(account: string): string | null {
  const root = prodInstanceRoot();
  if (isUnderTestRunner(process.env) || sameInstanceRoot(root, elanousStateRoot())) return null;
  const D = require('./llm-decide.js') as typeof import('./llm-decide.js');
  const now = Date.now();
  if (!hostBans || now - hostBans.at >= D.LEDGER_TTL_MS) {
    const L = require('../../resource-ledger/resource-ledger.js') as typeof import('../../resource-ledger/resource-ledger.js');
    const file = L.resourceLedgerPath(root);
    const events = existsSync(file) ? L.readResourceLedgerShared(file).filter((e): e is LlmPolicyLedgerEvent => e.event === 'llm-override' || e.event === 'llm-state') : [];
    hostBans = { at: now, rows: D.foldOverrides(events, D.latestState(events), new Date(now)).active };
  }
  const id = `${CODEX}:${account}`;
  const ban = hostBans.rows.find(o => ((o.action === 'skip' || o.action === 'credits_deny') && [id, CODEX, '*'].includes(o.scope)) || (o.action === 'credits_deny' && o.scope === `${id}:credits`));
  return ban ? `this host's ban by ${ban.by} until ${ban.until} («${ban.why}»)` : null;
}

export const liveCodexRefusalPorts: CodexRefusalPorts = {
  // the pure decision: this runs before every codex turn, so no pace read, no stale-state report, nothing written
  decision: () => {
    const D = require('./llm-decide.js') as typeof import('./llm-decide.js');
    const { events } = D.readLlmPolicyEvents();
    return D.decideLlmAccounts({ loaded: (require('./llm-accounts.js') as typeof import('./llm-accounts.js')).loadLlmAccountPack(), state: D.latestState(events), events, now: new Date() });
  },
  hostBan: liveHostBan,
  hqUnread: liveHqUnread,
  mayBill: (account) => {
    const row = (require('./llm-accounts.js') as typeof import('./llm-accounts.js')).loadLlmAccountPack().pack?.providers[CODEX]?.accounts[account];
    return row !== undefined && row.credits !== false;
  },
};
/* eslint-enable @typescript-eslint/no-require-imports */

/** Why `account` may not run on this host now (null = it may · an install without the account pack keeps its config keys). */
export function codexAccountRefusal(account: string, ports: CodexRefusalPorts = liveCodexRefusalPorts, decided?: LlmAccountDecision): string | null {
  const d = decided ?? ports.decision();
  const row = d.accounts.find(a => a.provider === CODEX && a.account === account);
  if (!d.revision || !row) return null;
  const mayBill = ports.mayBill(account);
  const why = codexAccountRefusalOf(row, { levelsKnown: d.stateAt !== null && !d.stateStale, hqUnread: ports.hqUnread(), mayBill })
    ?? (mayBill ? ports.hostBan?.(account) ?? null : null);
  if (why) { try { debug.log('llm-policy', 'codex-account-refused', { account, why }, { level: 'warn' }); } catch { /* observation only */ } }
  return why;
}

export class CodexAccountRefusedError extends Error {
  constructor(readonly account: string, why: string) { super(`Codex account refused: ${account} — ${why}`); this.name = 'CodexAccountRefusedError'; }
}
/** Throw instead of running on a banned account. */
export function assertCodexAccountAllowed(account: string, ports?: CodexRefusalPorts): void {
  const why = codexAccountRefusal(account, ports);
  if (why) throw new CodexAccountRefusedError(account, why);
}
