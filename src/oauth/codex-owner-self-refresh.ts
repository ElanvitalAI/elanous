// CODEX-OWNER-SELF-REFRESH — the Codex token owner host recovers its own auth.
//
// S: the owner host holds refresh authority and pushes access mirrors to every other host.
// C: on 12-03 (HQ moved mshq → gcp1) the Next TUI preflight on the owner treated a broken credential as «ask the owner
//    for a mirror», found that the owner is itself, and showed «refresh the mirror on the owner host» on every turn —
//    46+ failures in 2 h across OP · TC · UX while a usable account sat in the same store.
// Q: what does the owner do instead?
// A: (1) refresh the selected account locally (named accounts: refresh token in its home; default: re-adopt ~/.codex —
//    the official CLI owns that refresh), (2) if that fails, mark the account unhealthy so rotation skips it and use
//    the next usable account, (3) only then fail, naming each account and its reason code. Never a mirror request.
import { refusedByHeadquarters } from './headquarters-refusal.js';
import { DEFAULT_CODEX_ACCOUNT, isValidAccountName } from './codex-account.js';

export type CodexOwnerRecoveryReason =
  | 'expired' | 'missing' | 'unauthorized' | 'no-tokens' | 'default-refused' | 'unknown-account'
  | 'unreadable' | 'refresh-failed' | 'write-failed' | 'import-failed' | 'lock' | 'unusable' | 'other';

export type CodexOwnerRecoveryResult =
  | { ok: true; account: string; via: 'refreshed' | 'fallback'; from?: string }
  | { ok: false; detail: string };

export interface CodexOwnerRecoveryDeps {
  /** The account the failed load selected (name, e.g. `default` · `team`), if known. */
  selected: () => string | undefined;
  /** Usable account names in route order (config / policy order first, the rest after). */
  accounts: () => readonly string[];
  /** Local refresh of one named account (refresh token in its own home). `default` is never refreshed here. */
  refreshAccount: (name: string) => Promise<{ ok: true } | { ok: false; kind: string }>;
  /** Load one account's fresh credential with that account forced for this call. Truthy = usable. */
  loadAccount: (name: string) => Promise<unknown>;
  /** Record the account as unusable so rotation (the child turn's own resolution) skips it. */
  markUnusable: (name: string) => void;
  log?: (event: string, data: Record<string, unknown>) => void;
}

const KNOWN: ReadonlySet<string> = new Set<CodexOwnerRecoveryReason>([
  'expired', 'missing', 'unauthorized', 'no-tokens', 'default-refused', 'unknown-account',
  'unreadable', 'refresh-failed', 'write-failed', 'import-failed', 'lock', 'unusable', 'other',
]);

/** Reason code from a refresh kind or a load error — a fixed enum, never provider or credential text. */
export function codexOwnerRecoveryReasonOf(input: unknown): CodexOwnerRecoveryReason {
  if (typeof input === 'string') return KNOWN.has(input) ? input as CodexOwnerRecoveryReason : 'other';
  if (input instanceof TypeError) return 'unusable';
  const message = input instanceof Error ? input.message : String(input ?? '');
  if (/\b(?:401|unauthori[sz]ed)\b/i.test(message)) return 'unauthorized';
  if (/reason=expiry|\bexpired\b/i.test(message)) return 'expired';
  if (/reason=missing-file|\bmissing\b|\babsent\b/i.test(message)) return 'missing';
  return 'other';
}

/** `name:reason` pairs joined — names are re-validated so nothing but an account name can reach the screen. */
export function codexOwnerRecoveryDetail(tried: ReadonlyArray<readonly [string, CodexOwnerRecoveryReason]>): string {
  const parts = tried.map(([name, reason]) => `${isValidAccountName(name) || name === DEFAULT_CODEX_ACCOUNT ? name : '?'}:${reason}`);
  return parts.length > 0 ? parts.join(', ') : 'no-account';
}

export async function recoverCodexAuthOnOwner(deps: CodexOwnerRecoveryDeps): Promise<CodexOwnerRecoveryResult> {
  const tried: Array<[string, CodexOwnerRecoveryReason]> = [];
  const log = (event: string, data: Record<string, unknown>) => { try { deps.log?.(event, data); } catch { /* observation only */ } };
  let selected: string | undefined;
  try { selected = deps.selected(); } catch { selected = undefined; }

  if (selected) {
    let reason: CodexOwnerRecoveryReason | undefined;
    if (selected !== DEFAULT_CODEX_ACCOUNT) {
      try {
        const refreshed = await deps.refreshAccount(selected);
        if (!refreshed.ok) reason = codexOwnerRecoveryReasonOf(refreshed.kind);
      } catch (error) { reason = codexOwnerRecoveryReasonOf(error); }
    }
    if (!reason) {
      try {
        if (await deps.loadAccount(selected)) {
          log('owner-self-refresh', { account: selected, via: 'refreshed' });
          return { ok: true, account: selected, via: 'refreshed' };
        }
        reason = 'missing';
      } catch (error) { if (refusedByHeadquarters(error)) throw error; reason = codexOwnerRecoveryReasonOf(error); }
    }
    tried.push([selected, reason]);
    try { deps.markUnusable(selected); } catch { /* the fallback below still runs */ }
  }

  let order: readonly string[] = [];
  try { order = deps.accounts(); } catch { order = []; }
  for (const name of order) {
    if (name === selected || tried.some(([t]) => t === name)) continue;
    try {
      if (await deps.loadAccount(name)) {
        log('owner-account-fallback', { account: name, from: selected ?? null, tried: codexOwnerRecoveryDetail(tried) });
        return { ok: true, account: name, via: 'fallback', ...(selected ? { from: selected } : {}) };
      }
      tried.push([name, 'missing']);
    } catch (error) { if (refusedByHeadquarters(error)) throw error; tried.push([name, codexOwnerRecoveryReasonOf(error)]); }
  }
  const detail = codexOwnerRecoveryDetail(tried);
  log('owner-recovery-failed', { detail });
  return { ok: false, detail };
}
