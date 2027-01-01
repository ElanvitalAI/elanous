import { hostname } from 'node:os';
import { prodInstanceRoot, sameInstanceRoot } from '../instance/resolve.js';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { getTestStateRoot } from '../nexus/paths.js';
import { debug } from '../debug/log.js';
import { logWhenChanged } from '../debug/log-change.js';
import { getUserConfig } from '../user-config/reader.js';
import { readUserConfigObject } from '../user-config/read.js';
import { CODEX_CREDENTIAL_SLOT, credentialOwnerLedgerPath, normalizeCredentialHost, readCredentialOwner, recordCredentialMirror, resolveCodexCredentialOwnerHost, type CredentialOwnerRecord } from '../nexus/config/secrets/cred-owner.js';
import { loadTokens, type ProviderAuthState } from './store.js';
import { decodeJWTPayload } from './jwt.js';
import { assertCodexLeaseUsable, isCodexLeaseEntry } from '../secret/codex-lease-guard.js';

export const CODEX_OWNER_MIRROR_RELATIVE_PATH = join('remote-parent-credentials', 'cli-mirror', 'auth.json');
export const CODEX_OWNER_MIRROR_REQUIRED = 'Codex owner access mirror rejected — inspect llm.codex/owner-mirror-rejected for the precise reason';

/** The host's operational owner access mirror exists (`<prod root>/remote-parent-credentials/cli-mirror/auth.json`) — a fleet
 *  nonowner whose mirror was delivered carries it even when its config names no owner host (aws1 12-04: prod uses it from its
 *  own root, a child universe could not see it). */
export function hostOwnerMirrorExists(root: string = prodInstanceRoot()): boolean {
  try {
    const st = lstatSync(join(root, CODEX_OWNER_MIRROR_RELATIVE_PATH));
    return st.isFile() && !st.isSymbolicLink();
  } catch { return false; }
}

/** Only a test child — explicit (`--test-state-dir` · ELANOUS_TEST_HOME) or DERIVED by its harness parent
 *  (`ELANOUS_STATE_DIR_SOURCE=derived`, the same rule as codexCredentialRoot) — uses the host mirror outside its isolated root.
 *  HARNESS-CHILD-PROVIDER-BLOCKED (12-04 aws1 · `harness orchestrate --concurrency 8` → 10/12 children «openai-codex not
 *  configured»): the host mirror counts when the config names an owner host OR the host's own mirror file exists. */
export function shouldPreferHostCodexMirror(): boolean {
  if (!isHostMirrorTestChild()) return false;
  if (process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY !== '1') return true;
  // A derived access-only capsule must discover accounts in the fresh host
  // snapshot before examining any fallback store. Keep the existing ladder
  // when the snapshot is absent or unusable.
  if (process.env.ELANOUS_STATE_DIR_SOURCE?.trim() !== 'derived'
      || process.env.CODEX_HOME?.trim() || process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH?.trim()) return false;
  return usableOwnerMirror(join(prodInstanceRoot(), CODEX_OWNER_MIRROR_RELATIVE_PATH));
}

/** The test-child half of shouldPreferHostCodexMirror, without the access-only exclusion. FLEET-CHILD-ACCESS-ONLY-MIRROR
 *  (12-04 minih · 17+ fleet capsules «Codex owner access mirror rejected (reason=missing-file)» with 0 tool calls): an
 *  access-only host (ELANOUS_REMOTE_CODEX_ACCESS_ONLY=1 in its shell profile) passes neither CODEX_HOME nor
 *  ELANOUS_REMOTE_CODEX_MIRROR_PATH to a capsule child, so the child looked for the mirror inside its own isolated root. */
function isHostMirrorTestChild(): boolean {
  return isIsolatedCodexChild() && !derivedCodexOwnerStorePath()
    && (shouldUseCodexOwnerMirror() || hostOwnerMirrorExists());
}

function isIsolatedCodexChild(): boolean {
  if (
    process.env.ELANOUS_LLM_MODE !== 'real'
    && (
      process.env.ELANOUS_SIM_UNIVERSE === '1'
      || Boolean(process.env.ELANOUS_UX_SIM_RUN_ID?.trim())
      || process.env.ELANOUS_LLM_MODE === 'fake'
      || (process.env.ELANOUS_TEST_FAKE_LLM === '1' && process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER === '1')
    )
  ) return false;
  const stateRoot = getElanousConfigDir();
  const testUniverse = hasExplicitCodexTestRoot(stateRoot)
    || (process.env.NODE_ENV === 'test' && basename(stateRoot) === '.elanous-test')
    || ((process.env.ELANOUS_STATE_DIR_SOURCE?.trim() === 'derived'
      || (process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY === '1' && process.env.ELANOUS_STATE_DIR_SOURCE?.trim() === 'explicit'
        && !existsSync(join(stateRoot, CODEX_OWNER_MIRROR_RELATIVE_PATH)) && hostOwnerMirrorExists()))
      && Boolean(process.env.ELANOUS_STATE_DIR?.trim())
      && resolve(process.env.ELANOUS_STATE_DIR!.trim()) === resolve(stateRoot));
  return testUniverse && !sameInstanceRoot(stateRoot, prodInstanceRoot());
}

function hasExplicitCodexTestRoot(stateRoot: string): boolean {
  const explicitTestRoot = getTestStateRoot();
  return Boolean(process.env.ELANOUS_TEST_HOME?.trim())
    || (explicitTestRoot !== undefined && resolve(explicitTestRoot) === stateRoot);
}

/** A real derived capsule or placed review can read the owner store with ELANOUS_TEST_HOME or
 *  a test-state root. Explicit remote bindings (CODEX_HOME or ELANOUS_REMOTE_CODEX_MIRROR_PATH)
 *  take precedence, including on the owner host. Fake and simulated children stay isolated. */
export function derivedCodexOwnerStorePath(): string | undefined {
  const state = process.env.ELANOUS_STATE_DIR?.trim();
  const stateRoot = getElanousConfigDir();
  const capsule = process.env.ELANOUS_HARNESS_ENTRANCE === 'fleet-child-harness'
    && basename(stateRoot) === '.elanous-test';
  const realExecutionChild = process.env.ELANOUS_LLM_MODE === 'real'
    && process.env.ELANOUS_TEST_FAKE_LLM !== '1'
    && process.env.ELANOUS_SIM_UNIVERSE !== '1' && !process.env.ELANOUS_UX_SIM_RUN_ID?.trim()
    && (capsule || process.env.ELANOUS_REVIEW_PLACED === '1');
  if (process.env.ELANOUS_STATE_DIR_SOURCE?.trim() !== 'derived'
      || !state || !sameInstanceRoot(state, stateRoot)
      || (!realExecutionChild && (process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY === '1' || hasExplicitCodexTestRoot(stateRoot)))
      || process.env.CODEX_HOME?.trim() || process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH?.trim()
      || !isIsolatedCodexChild()) return undefined;
  return installedRootOwnsCodex() ? join(prodInstanceRoot(), 'auth.json') : undefined;
}

/** Does the machine itself own the codex logins: this process's config says so, or (an isolated child) the installed one does. */
export function hostOwnsCodexLogins(): boolean {
  return isCodexTokenOwnerHost() || (isIsolatedCodexChild() && installedRootOwnsCodex());
}

function installedRootOwnsCodex(): boolean {
  const root = prodInstanceRoot();
  // The capsule config can omit the owner or inherit another host's identity.
  const config = readUserConfigObject(join(root, 'config.json'));
  const llm = config?.llm as { codexTokenOwnerHost?: unknown } | undefined;
  const hq = config?.hq as { hostName?: unknown } | undefined;
  if (typeof llm?.codexTokenOwnerHost !== 'string') return false;
  const ownerConfig = { llm: { codexTokenOwnerHost: llm.codexTokenOwnerHost },
    hq: { hostName: typeof hq?.hostName === 'string' ? hq.hostName : undefined } };
  return isCodexTokenOwnerHost(ownerConfig);
}

export function codexOwnerMirrorAuthPath(): string {
  const stateRoot = getElanousConfigDir();
  // A --test child has its own config root. The access snapshot belongs to the
  // host, so a fleet nonowner must resolve it outside that isolated universe.
  // An access-only test child with no explicit path below falls back to the host root too (FLEET-CHILD-ACCESS-ONLY-MIRROR).
  const accessOnly = process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY === '1';
  const mirrorRoot = isHostMirrorTestChild() ? prodInstanceRoot() : stateRoot;
  const derivedPath = join(mirrorRoot, CODEX_OWNER_MIRROR_RELATIVE_PATH);
  const explicitCodexHome = accessOnly ? process.env.CODEX_HOME?.trim() : undefined;
  const codexHomePath = explicitCodexHome ? join(resolve(explicitCodexHome), 'auth.json') : undefined;
  const configuredPath = accessOnly
    ? process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH?.trim()
    : undefined;
  const path = codexHomePath ?? (configuredPath && isAbsolute(configuredPath) ? configuredPath : derivedPath);
  try {
    logWhenChanged('llm.codex', 'owner-mirror-path-compared', stateRoot, {
      source: path === codexHomePath ? 'codex-home' : path === derivedPath
        ? mirrorRoot === stateRoot ? 'state-root' : 'host-root' : 'remote-explicit',
      stateRootSha256: rootFingerprint(stateRoot),
      derivedMirrorRootSha256: rootFingerprint(dirname(dirname(dirname(derivedPath)))),
      resolvedMirrorRootSha256: rootFingerprint(dirname(dirname(dirname(path)))),
      explicitPathAccepted: Boolean(configuredPath && path === configuredPath),
    });
  } catch { /* diagnostics must not block auth */ }
  return path;
}

function rootFingerprint(root: string): string {
  return createHash('sha256').update(root).digest('hex').slice(0, 16);
}

/** The HQ-configured machine identity is compared to the configured fleet owner. */
export function isCodexTokenOwnerHost(
  config: { llm?: { codexTokenOwnerHost?: string }; hq?: { hostName?: string } } = getUserConfig(),
  machine = hostname(),
): boolean {
  try {
    const owner = resolveCodexCredentialOwnerHost(config);
    if (!owner) return false;
    const local = normalizeCredentialHost(config.hq?.hostName || machine);
    return local === owner;
  } catch { return false; }
}

/** A standalone install owns its local login; only explicit access-only or configured fleet nonowners consume a mirror. */
export function shouldUseCodexOwnerMirror(config = getUserConfig(), machine = hostname()): boolean {
  if (process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY === '1') return true;
  return Boolean(resolveCodexCredentialOwnerHost(config) && !isCodexTokenOwnerHost(config, machine));
}

/** Run the existing install on an owner host, then record only slot and host metadata. */
export function deliverCodexMirrorAndRecord(
  targetHost: string,
  deliver: () => void,
  options: { readonly config?: ReturnType<typeof getUserConfig>; readonly machine?: string; readonly ledgerPath?: string } = {},
): CredentialOwnerRecord {
  const config = options.config ?? getUserConfig();
  const ledgerPath = options.ledgerPath ?? credentialOwnerLedgerPath();
  const ownerHost = resolveCodexCredentialOwnerHost(config);
  if (!ownerHost || !isCodexTokenOwnerHost(config, options.machine ?? hostname()))
    throw new Error('Codex mirror push requires the configured or leased owner host');
  const mirrorHost = normalizeCredentialHost(targetHost);
  if (mirrorHost === ownerHost) throw new Error('credential owner cannot be a mirror');
  readCredentialOwner(CODEX_CREDENTIAL_SLOT, ledgerPath); // Parse the local receipt before side effects; it is not the owner authority.
  try { deliver(); }
  catch (error) {
    const candidate = error as { code?: unknown; rc?: unknown } | null;
    const safeCode = ['ETIMEDOUT', 'ECONNREFUSED', 'EHOSTUNREACH', 'SSH_FAILED'].includes(String(candidate?.code))
      ? String(candidate?.code) : undefined;
    const safeRc = Number.isInteger(candidate?.rc) && Number(candidate?.rc) >= 0 && Number(candidate?.rc) <= 255
      ? Number(candidate?.rc) : undefined; // Source: SSH process exit status is an unsigned byte; never include raw error text.
    throw new Error(`CODEX_MIRROR_DELIVERY_FAILED (reason=${safeCode ?? 'unknown'}${safeRc === undefined ? '' : `; rc=${safeRc}`})`);
  }
  return recordCredentialMirror({ slot: CODEX_CREDENTIAL_SLOT, ownerHost, mirrorHost }, ledgerPath);
}

/** Did the operator select a universe the operational default root would *escape*?
 *  Two escape shapes (#126554):
 *   ① a state stamp (`ELANOUS_STATE_DIR`) pointing outside `~/.elanous` — the default root
 *     is then a different universe's store (fleet remote must read only its stamped mirror).
 *     An ambient stamp inherited from the spawning runner does NOT count when the config-dir
 *     override sits inside the home this process pinned at spawn and the default root still
 *     follows that same home (bun caches homedir at process start; probe 2026-11-22);
 *   ② a config-dir override in a process whose `homedir()` no longer matches `$HOME`
 *     (bun's homedir is cached at startup, so a mid-run `$HOME` edit leaves the default-root
 *     rung pointing at the real host store where it wins by mere file existence).
 *  A config-dir selection keeps the same-user default root when that root still sits inside
 *  the home this process pinned at spawn — the first-turn fallback contract (#37169). */
export function explicitlySelectedUniverse(): boolean {
  try {
    const prodRoot = prodInstanceRoot();
    const { getElanousConfigDirOverride } = require('../elanous-config-dir.js') as typeof import('../elanous-config-dir.js');
    const override = getElanousConfigDirOverride();
    const envHome = process.env.HOME?.trim();
    // #37169 first-turn contract: when the config-dir selection lives inside the home
    // this process pinned at spawn and the default root still follows that same home,
    // the default-root rung is this user's own store — an ambient inherited stamp
    // (test runner / harness session) must not erase it (#126554).
    const resolvedHome = envHome ? resolve(envHome) : undefined;
    const sameUserDefaultRoot = Boolean(override && resolvedHome
      && resolve(prodRoot) === join(resolvedHome, '.elanous')
      && resolve(override).startsWith(resolvedHome + sep));
    const stamp = process.env.ELANOUS_STATE_DIR?.trim();
    if (stamp && resolve(stamp) !== resolve(prodRoot) && !sameUserDefaultRoot) return true;
    if (override !== undefined) {
      if (!envHome) return true;
      return resolve(prodRoot) !== resolve(join(envHome, '.elanous'));
    }
    return false;
  } catch { return false; }
}

/** Account discovery and rotation must read the same remote snapshot as execution. */
export function codexAccountReadStorePath(ownerStorePath: string): string {
  // Never inspect an isolated universe's stale auth before a fleet mirror.
  // The caller validates the access-only snapshot at the point of use.
  const ownerHostStore = derivedCodexOwnerStorePath();
  if (ownerHostStore) return ownerHostStore;
  if (shouldPreferHostCodexMirror()) return codexOwnerMirrorAuthPath();
  // ⛔⭐ 명시적으로 선택된 비운영 우주는 운영 default-root 로 «탈출하지 않는다» (2026-11-22 · #126554).
  //   bun 의 homedir() 은 $HOME 이 아니라 OS 사용자를 따르므로, 격리 우주의 후보 탐색이
  //   실제 호스트의 ~/.elanous/auth.json 을 «파일이 존재한다»는 이유로 이겨 잡을 수 있다 —
  //   그러면 실행 계정이 호스트 신원 상태에 좌우된다(HQ-VAULT 계약 위반: 임대 우주는
  //   host mirror 도 default root 도 밟지 않는다). 명시 우주(config override · state 스탬프)가
  //   아닐 때만 default-root 사다리가 있다.
  const explicitUniverse = explicitlySelectedUniverse();
  const candidates = [
    ['config-dir', ownerStorePath],
    ...(explicitUniverse ? [] : [['default-root', join(prodInstanceRoot(), 'auth.json')]] as const),
    ['owner-mirror', codexOwnerMirrorAuthPath()],
  ] as const;
  for (const [source, path] of candidates) {
    try {
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid())) continue;
      if (source === 'owner-mirror') {
        if (!usableOwnerMirror(path)) continue;
      } else {
        const keys = Object.keys((JSON.parse(readFileSync(path, 'utf8')) as { providers?: Record<string, unknown> }).providers ?? {});
        if (!keys.some(key => {
          if (key !== 'openai-codex' && !key.startsWith('openai-codex:')) return false;
          const state = loadTokens(key, path);
          const expiry = state?.tokens.expiresAt;
          const accountId = state?.chatGPT?.accountId ?? state?.accountUuid;
          return Boolean(state?.authMode === 'chatgpt' && state.tokens.accessToken
            && typeof expiry === 'number' && !codexMirrorExpiryRejected(expiry, Date.now())
            && (source === 'config-dir' || accountId)
            && (!state.chatGPT?.accountId || !state.accountUuid || state.chatGPT.accountId === state.accountUuid));
        })) continue;
      }
      const root = source === 'owner-mirror' ? dirname(dirname(dirname(path))) : dirname(path);
      try { logWhenChanged('llm.auth', 'path-found', ownerStorePath, { source, rootSha256: rootFingerprint(root) }); } catch { /* fail-soft */ }
      return path;
    } catch { continue; }
  }
  return ownerStorePath;
}

function usableOwnerMirror(path: string): boolean {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())) return false;
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { providers?: Record<string, unknown> };
    const keys = Object.keys(parsed.providers ?? {});
    if (keys.length === 0) keys.push('openai-codex'); // native Codex CLI snapshot
    return keys.some(key => {
      if (key !== 'openai-codex' && !key.startsWith('openai-codex:')) return false;
      try { readCodexOwnerAccessMirror(key, { path }); return true; } catch { return false; }
    });
  } catch { return false; }
}

/** Shared consumer cutoff for the access snapshot and the keeper's metadata probe. */
export function codexMirrorExpiryRejected(expiresAt: unknown, now: number): boolean {
  return typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= now + 120_000;
}

/** Read only a fresh, access-only HQ snapshot. This helper never performs OAuth refresh. */
export function readCodexOwnerAccessMirror(
  storeKey: string,
  opts: { path?: string; now?: number } = {},
): ProviderAuthState {
  const path = opts.path ?? codexOwnerMirrorAuthPath();
  const now = opts.now ?? Date.now();
  let state: ProviderAuthState | null = null;
  let parsed: unknown;
  let readFailure: 'missing-file' | 'read-error' | 'invalid-json' | undefined;
  try {
    const raw = readFileSync(path, 'utf8');
    try { parsed = JSON.parse(raw); } catch { readFailure = 'invalid-json'; }
  } catch (error) {
    readFailure = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing-file' : 'read-error';
  }
  if (!readFailure) {
    try { state = loadTokens(storeKey, path) ?? codexHomeAccessState(parsed); } catch { /* classify safely below */ }
  }
  // HQ-VAULT V2: a leased mirror entry is judged by its lease (typed «expired»/«revoked» error, no refresh).
  if (state && isCodexLeaseEntry(state)) return assertCodexLeaseUsable(state, { now, storeKey });
  const tokenFields = state?.tokens as (ProviderAuthState['tokens'] & { refresh_token?: unknown }) | undefined;
  const expiresAt = state?.tokens.expiresAt;
  const reason = readFailure ?? (!state || !state.tokens ? 'no-access'
      : state.authMode !== 'chatgpt' ? 'authMode'
      : !state.tokens.accessToken ? 'no-access'
      : typeof tokenFields?.refreshToken !== 'string' || typeof tokenFields?.refresh_token !== 'string' ? 'refresh-missing'
      : tokenFields.refreshToken !== '' || tokenFields.refresh_token !== '' ? 'refresh-not-empty'
      : codexMirrorExpiryRejected(expiresAt, now) ? 'expiry'
      : undefined);
  if (reason) {
    const root = dirname(dirname(dirname(path)));
    try { debug.log('llm.codex', 'owner-mirror-rejected', { reason, storeKey, rootSha256: rootFingerprint(root) }, { level: 'warn' }); } catch { /* fail-soft */ }
    throw new Error(`${CODEX_OWNER_MIRROR_REQUIRED} (reason=${reason}; storeKey=${storeKey}; rootSha256=${rootFingerprint(root)})`);
  }
  return state!;
}

/** Convert the Codex CLI's native access-only mirror into the shared provider shape. */
export function codexHomeAccessState(value: unknown): ProviderAuthState | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as { auth_mode?: unknown; last_refresh?: unknown; tokens?: Record<string, unknown> };
  const tokens = record.tokens;
  if (record.auth_mode !== 'chatgpt' || !tokens || typeof tokens.access_token !== 'string'
      || typeof tokens.refresh_token !== 'string') return null;
  const expiresAt = decodeJWTPayload(tokens.access_token)?.exp;
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) return null;
  const normalizedTokens = {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    refresh_token: tokens.refresh_token,
    expiresAt: expiresAt * 1000,
    tokenType: 'Bearer',
  } as ProviderAuthState['tokens'] & { refresh_token?: string };
  return {
    source: 'mirror',
    authMode: 'chatgpt',
    lastRefresh: typeof record.last_refresh === 'string' ? record.last_refresh : '',
    ...(typeof tokens.account_id === 'string' ? { accountUuid: tokens.account_id } : {}),
    tokens: normalizedTokens,
  };
}


/** One owner account that `codex mirror push` could not ship, and why (never a token value). */
export interface CodexMirrorSkippedAccount { account: string; reason: 'access-expiring' | 'credential-unavailable' | 'policy-refused' }

/**
 * REMOTE-MIRROR-SKIP-UNUSABLE (11-05) — collect the access-only mirrors for `codex mirror push`, skipping accounts
 * the owner cannot ship right now instead of failing the whole push. 11-05 19:41~ the owner `default` access token
 * fell inside the 3 h window, `hostCredentials` threw for it, and every host lost the fresh `team`·`third` mirrors too.
 * Skipped accounts are logged (`llm.codex/owner-mirror-push-skipped`); only «nothing shippable» is an error.
 */
export function collectCodexMirrorCredentials<T extends object>(
  accounts: readonly string[],
  read: (account: string) => T,
  opts: { allowEmpty?: boolean } = {},
): { mirrors: Array<T & { account: string }>; skipped: CodexMirrorSkippedAccount[] } {
  const mirrors: Array<T & { account: string }> = [];
  const skipped: CodexMirrorSkippedAccount[] = [];
  for (const account of accounts) {
    try {
      mirrors.push({ ...read(account), account });
    } catch (error) {
      const reason = (error as { hoursLeft?: unknown } | null)?.hoursLeft !== undefined ? 'access-expiring' : 'credential-unavailable';
      skipped.push({ account, reason });
      try { debug.log('llm.codex', 'owner-mirror-push-skipped', { account, reason }, { level: 'warn' }); } catch { /* fail-soft */ }
    }
  }
  if (mirrors.length === 0 && !opts.allowEmpty) {
    throw new Error(`쓸 수 있는 주인 Codex 계정이 없다 (${skipped.map((s) => `${s.account}=${s.reason}`).join(', ')})`);
  }
  return { mirrors, skipped };
}
