// CODEX-OWNER-SELF-REFRESH — production wiring of `recoverCodexAuthOnOwner` for the Next TUI preflight.
// Loaded lazily (only when a Codex preflight already failed on the owner host).
import { accountNameFromStoreKey, DEFAULT_CODEX_ACCOUNT, isValidAccountName } from '../oauth/codex-account.js';
import { recoverCodexAuthOnOwner, type CodexOwnerRecoveryResult } from '../oauth/codex-owner-self-refresh.js';

/** Route order: the configured `llm.codexAccountOrder` first, then every other account in the store, then default.
 *  `noDefault` (a fleet host with a named account): default is no fallback — nobody named it and it may bill credits. */
export function ownerAccountOrder(configured: unknown, inStore: readonly string[], noDefault = false): string[] {
  const out: string[] = [];
  const add = (name: unknown) => {
    if (typeof name !== 'string') return;
    if (name !== DEFAULT_CODEX_ACCOUNT && !isValidAccountName(name)) return;
    if (!out.includes(name)) out.push(name);
  };
  if (Array.isArray(configured)) for (const name of configured) add(name);
  for (const name of inStore) add(name);
  add(DEFAULT_CODEX_ACCOUNT);
  return noDefault ? out.filter(name => name !== DEFAULT_CODEX_ACCOUNT) : out;
}

export async function recoverOwnerCodexAuthLive(selectedStoreKey: string | undefined): Promise<CodexOwnerRecoveryResult> {
  const { debug } = await import('../debug/log.js');
  const { getUserConfig } = await import('../user-config.js');
  const { authStorePath, loadTokens } = await import('../oauth/store.js');
  const { fleetNamedCodexAccounts, listCodexAccountsInStore } = await import('../oauth/codex-account-store.js');
  const { withCodexAccountOverride } = await import('../oauth/codex-account-override.js');
  const { codexHealthCredential, recordCodexUnauthorized } = await import('../oauth/codex-account-health.js');
  const codex = await import('../oauth/codex.js');
  const storePath = authStorePath();
  const keyOf = (name: string) => (name === DEFAULT_CODEX_ACCOUNT ? 'openai-codex' : `openai-codex:${name}`);
  return recoverCodexAuthOnOwner({
    selected: () => (selectedStoreKey ? accountNameFromStoreKey(selectedStoreKey) : undefined),
    accounts: () => {
      let configured: unknown;
      try { configured = (getUserConfig().llm as { codexAccountOrder?: unknown }).codexAccountOrder; } catch { configured = undefined; }
      const fleetNamed = fleetNamedCodexAccounts(storePath);
      return ownerAccountOrder(configured, [...listCodexAccountsInStore(storePath).map((row) => row.name), ...fleetNamed], fleetNamed.length > 0);
    },
    refreshAccount: async (name) => {
      const lockPath = codex.codexAccountRefreshLockPath(name, storePath);
      if (!lockPath) return { ok: false, kind: 'unknown-account' };
      try {
        const result = await codex.withCodexAccountRefreshLock(lockPath, () => codex.refreshCodexAccountHome(name, { storePath }));
        return result.ok ? { ok: true } : { ok: false, kind: result.kind };
      } catch (error) {
        if (error instanceof codex.CodexRefreshLockUnavailableError) return { ok: false, kind: 'lock' };
        throw error;
      }
    },
    loadAccount: (name) => withCodexAccountOverride(name, () => codex.loadFreshCodexAuthState()),
    markUnusable: (name) => {
      const tokens = loadTokens(keyOf(name), storePath)?.tokens ?? {};
      recordCodexUnauthorized(storePath, keyOf(name), codexHealthCredential(tokens));
    },
    log: (event, data) => { debug.log('llm.auth', event, data, { level: event === 'owner-recovery-failed' ? 'warn' : 'info' }); },
  });
}
