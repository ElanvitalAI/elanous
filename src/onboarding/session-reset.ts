// Session reset: partial Codex class cleanup on Windows/Linux; full macOS session reset (grant links, keys, caches) -> doctor clean.
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { dirname, join, resolve } from 'node:path';
import { stdin, stdout } from 'node:process';
import { brainStatePath, undoClassBrain, type BrainSetupDeps } from '../kit/compute-grant/brain-setup.js';
import { liveBrainDeps, releaseClassSeat } from '../kit/compute-grant/cli.js';
import { codexClassStatePath, codexConfigPath, codexEnvPath, localCodexDeps, undoClassLlm, type CodexSetupDeps } from '../kit/compute-grant/codex-setup.js';
import { undoClaudeCode } from '../kit/compute-grant/tool-connect.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { deviceSeatsFile, seatsFile, updateState } from '../kit/compute-grant/seat-state.js';
import { runCli } from '../nexus/config/secrets/cli-helper.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { grantLinksPath, inspectClassSession, macOsSessionCacheDirs, sessionCachesManifestPath, sessionKeychainManifestPath } from './class-session-inspection.js';

interface ResetSeats { seatsPath: string; additionalSeatsPaths?: string[]; fetch?: (url: string, init?: RequestInit) => Promise<Response> }
export interface SessionKeychainItem { service: string; account?: string }
export interface MacOsKeychainOps {
  has(service: string, account?: string): Promise<boolean>;
  get(service: string, account?: string): Promise<string | undefined>;
  delete(service: string, account?: string): Promise<boolean>;
}
export interface MacOsSessionResetOpts {
  seatsPath?: string;
  additionalSeatsPaths?: string[];
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  keychain?: MacOsKeychainOps;
  brain?: Pick<BrainSetupDeps, 'vault' | 'statePath'>;
}

const DEFAULT_KEYCHAIN_ACCOUNT = 'elanous';

function readOptionalJson(path: string): unknown | null {
  let text: string;
  try { text = readFileSync(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  return JSON.parse(text);
}

function writeAtomicJson(path: string, data: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

async function withSessionResetLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const handle = await acquireLockAsync(lockPath, { breakDeadHolder: true });
  try { return await fn(); } finally { handle.release(); }
}

/** Never turn corrupt or unreadable seat state into an empty list during a destructive operation. */
function parseSeatLedger(path: string, allowPending: boolean): { ids: string[]; pendingCount: number } {
  const parsed = readOptionalJson(path);
  if (parsed === null) return { ids: [], pendingCount: 0 };
  const state = parsed as { seats?: unknown[]; pending?: unknown[] };
  if (!state || typeof state !== 'object' || !Array.isArray(state.seats) || (state.pending !== undefined && !Array.isArray(state.pending))) {
    throw new Error('invalid seat state');
  }
  const pendingCount = state.pending?.length ?? 0;
  if (!allowPending && pendingCount > 0) throw new Error('pending seat state');
  for (const seat of state.seats as Array<Record<string, unknown>>) {
    if (!seat || !['seat', 'grant', 'token', 'relay'].every(k => typeof seat[k] === 'string' && seat[k]) || !Array.isArray(seat.jobs)) throw new Error('invalid seat');
  }
  return { ids: state.seats.map((seat) => (seat as { seat: string }).seat), pendingCount };
}

function readCodexClassKey(deps: CodexSetupDeps): { ok: true; key: string } | { ok: false } {
  try {
    const state = readOptionalJson(codexClassStatePath(deps.home, deps.env)) as { v?: unknown; env?: { name?: unknown } } | null;
    if (state === null) return { ok: true, key: '' };
    if (!state || typeof state !== 'object' || state.v !== 1 || (state.env && typeof state.env.name !== 'string')) return { ok: false };
    return { ok: true, key: typeof state.env?.name === 'string' ? state.env.name : '' };
  } catch { return { ok: false }; }
}

function liveMacOsKeychain(home: string): MacOsKeychainOps {
  const indexPath = join(home, '.elanous', 'secrets-keychain-index.json');
  const removeFromIndex = (service: string) => {
    try {
      const parsed = readOptionalJson(indexPath) as { ids?: unknown } | null;
      if (!parsed || !Array.isArray(parsed.ids)) return;
      if (parsed.ids.includes(service)) writeAtomicJson(indexPath, { ids: parsed.ids.filter((x) => x !== service) });
    } catch { /* metadata index cleanup is best-effort */ }
  };
  return {
    async has(service, account = DEFAULT_KEYCHAIN_ACCOUNT) {
      const res = await runCli(['security', 'find-generic-password', '-a', account, '-s', service]);
      return res.exitCode === 0;
    },
    async get(service, account = DEFAULT_KEYCHAIN_ACCOUNT) {
      const res = await runCli(['security', 'find-generic-password', '-a', account, '-s', service, '-w']);
      return res.exitCode === 0 ? res.stdout.replace(/\n$/, '') : undefined;
    },
    async delete(service, account = DEFAULT_KEYCHAIN_ACCOUNT) {
      const hasRes = await runCli(['security', 'find-generic-password', '-a', account, '-s', service]);
      if (hasRes.exitCode !== 0) { removeFromIndex(service); return true; }
      const delRes = await runCli(['security', 'delete-generic-password', '-a', account, '-s', service]);
      if (delRes.exitCode !== 0) return false;
      removeFromIndex(service);
      return true;
    },
  };
}

function isSafeCacheTarget(home: string, target: string): boolean {
  const resolved = resolve(target);
  const resolvedHome = resolve(home);
  if (!resolved || resolved === '/' || resolved === resolvedHome) return false;
  if (lstatSync(resolved).isSymbolicLink()) return true;
  return resolved.startsWith(`${resolvedHome}/`) || resolved.startsWith(`${resolvedHome}\\`);
}

export async function resetCodexClassSession(deps: CodexSetupDeps, io: { out: (line: string) => void; confirm: () => Promise<boolean> }, session?: ResetSeats): Promise<'cancelled' | 'partial' | 'failed'> {
  const classKey = readCodexClassKey(deps);
  if (!classKey.ok) {
    io.out('Could not read Codex class state; nothing was removed.');
    return 'failed';
  }
  const ledgers: Array<{ path: string; ids: string[] }> = [];
  if (session) {
    try {
      for (const path of new Set([session.seatsPath, ...(session.additionalSeatsPaths ?? [])])) {
        ledgers.push({ path, ids: parseSeatLedger(path, false).ids });
      }
    } catch { io.out('Could not read class seat state; nothing was removed.'); return 'failed'; }
  }
  io.out('Partial reset preview: remove Elanous-managed class settings and key from:');
  io.out(`  ${codexConfigPath(deps.home, deps.env)}`);
  io.out(`  ${codexEnvPath(deps.home, deps.env)}`);
  io.out(`  ${codexClassStatePath(deps.home, deps.env)}`);
  for (const ledger of ledgers) io.out(`  ${ledger.path} (${ledger.ids.length} class seat(s) to release)`);
  io.out(session ? 'Other session tokens, caches, tool sign-ins and desktop profile are NOT removed.' : 'Grant seats, other session tokens, caches, tool sign-ins and desktop profile are NOT removed.');
  if (!await io.confirm()) { io.out('Cancelled; nothing was removed.'); return 'cancelled'; }
  let seatFailure = false;
  if (session) {
    const send = session.fetch ?? fetch;
    const boundedFetch = (url: string, init?: RequestInit) => send(url, { ...init, signal: AbortSignal.timeout(10_000) });
    for (const ledger of ledgers) for (const id of ledger.ids) {
      try {
        if (!parseSeatLedger(ledger.path, false).ids.includes(id)) continue; // a bundled seat may already have been released
        const result = await releaseClassSeat({ seatsPath: ledger.path, codexDeps: deps, grant: id, fetch: boundedFetch });
        if (!result.ok || result.claudeCodeError) seatFailure = true;
      } catch { seatFailure = true; }
    }
    if (seatFailure) io.out('Some class seats or settings could not be released; retry the reset.');
  }
  try {
    const result = await undoClassLlm(classKey.key, deps);
    if (!result.envCleared) { io.out('Codex class key could not be removed; retry the reset.'); return 'failed'; }
    if (seatFailure) return 'failed';
    if (session && inspectClassSession(deps, session.seatsPath, session.additionalSeatsPaths) !== 'clear') {
      io.out('Class session state remains or could not be checked; retry the reset.');
      return 'failed';
    }
    io.out('Codex class cleanup complete. Session reset is incomplete; other session data remains.');
    return 'partial';
  } catch {
    io.out('Codex class cleanup failed; retry the reset.');
    return 'failed';
  }
}

/** Full macOS session reset: validate -> preview grant links, session keys & caches -> confirm -> remove -> verify doctor clean. */
export async function resetMacOsSession(
  deps: CodexSetupDeps,
  io: { out: (line: string) => void; confirm: () => Promise<boolean> },
  opts: MacOsSessionResetOpts = {},
): Promise<'cancelled' | 'clean' | 'failed'> {
  const classKey = readCodexClassKey(deps);
  if (!classKey.ok) {
    io.out('Could not read Codex class state; nothing was removed.');
    return 'failed';
  }
  const primarySeats = opts.seatsPath ?? seatsFile(effectiveInstanceRoot());
  const additionalSeats = opts.additionalSeatsPaths ?? [deviceSeatsFile(deps.home)];
  const ledgerPaths = [...new Set([primarySeats, ...additionalSeats])];
  const ledgers: Array<{ path: string; ids: string[]; pendingCount: number; brainGrants: string[] }> = [];
  for (const path of ledgerPaths) {
    try {
      const parsed = parseSeatLedger(path, true);
      const brainRaw = readOptionalJson(brainStatePath(path)) as { entries?: unknown[] } | null;
      if (brainRaw !== null && (!brainRaw || typeof brainRaw !== 'object' || !Array.isArray(brainRaw.entries))) {
        io.out('Could not read macOS session brain state; nothing was removed.');
        return 'failed';
      }
      const brainGrants = [...new Set(((brainRaw?.entries ?? []) as Array<{ grant?: unknown }>).map((e) => typeof e?.grant === 'string' ? e.grant : '').filter(Boolean))];
      ledgers.push({ path, ...parsed, brainGrants });
    } catch {
      io.out('Could not read class seat state; nothing was removed.');
      return 'failed';
    }
  }

  let grantLinks: string[] = [];
  const linksFile = grantLinksPath(deps.home);
  try {
    const raw = readOptionalJson(linksFile) as { links?: unknown } | null;
    if (raw !== null) {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.links) || !raw.links.every((x) => typeof x === 'string')) {
        io.out('Could not read macOS grant links state; nothing was removed.');
        return 'failed';
      }
      grantLinks = raw.links;
    }
  } catch {
    io.out('Could not read macOS grant links state; nothing was removed.');
    return 'failed';
  }

  let keychainItems: SessionKeychainItem[] = [];
  const keychainFile = sessionKeychainManifestPath(deps.home);
  try {
    const raw = readOptionalJson(keychainFile) as { items?: unknown } | null;
    if (raw !== null) {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.items) || !raw.items.every((x) => x && typeof x === 'object' && typeof (x as SessionKeychainItem).service === 'string' && ((x as SessionKeychainItem).account === undefined || typeof (x as SessionKeychainItem).account === 'string'))) {
        io.out('Could not read macOS session keychain state; nothing was removed.');
        return 'failed';
      }
      keychainItems = raw.items as SessionKeychainItem[];
    }
  } catch {
    io.out('Could not read macOS session keychain state; nothing was removed.');
    return 'failed';
  }

  let manifestCaches: string[] = [];
  const cachesFile = sessionCachesManifestPath(deps.home);
  try {
    const raw = readOptionalJson(cachesFile) as { paths?: unknown } | null;
    if (raw !== null) {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.paths) || !raw.paths.every((x) => typeof x === 'string')) {
        io.out('Could not read macOS session cache state; nothing was removed.');
        return 'failed';
      }
      manifestCaches = raw.paths;
    }
  } catch {
    io.out('Could not read macOS session cache state; nothing was removed.');
    return 'failed';
  }

  const cacheTargets = [...new Set([
    ...macOsSessionCacheDirs(deps.home).filter((dir) => existsSync(dir)),
    ...manifestCaches,
  ])];

  io.out('macOS session reset preview:');
  io.out('  Grant links & seats:');
  for (const ledger of ledgers) io.out(`    ${ledger.path} (${ledger.ids.length} seat(s), ${ledger.pendingCount} pending)`);
  if (grantLinks.length || existsSync(linksFile)) io.out(`    ${linksFile} (${grantLinks.length} grant link(s))`);
  io.out('  Session keys:');
  io.out(`    ${codexConfigPath(deps.home, deps.env)}`);
  io.out(`    ${codexEnvPath(deps.home, deps.env)}`);
  io.out(`    ${codexClassStatePath(deps.home, deps.env)}`);
  for (const item of keychainItems) io.out(`    keychain: ${item.account ?? DEFAULT_KEYCHAIN_ACCOUNT}/${item.service}`);
  io.out('  Caches:');
  if (cacheTargets.length === 0) io.out('    (none)');
  for (const target of cacheTargets) io.out(`    ${target}`);
  io.out('Personal keychain items, personal Codex/shell settings, and unrelated caches are NOT removed.');

  if (!await io.confirm()) {
    io.out('Cancelled; nothing was removed.');
    return 'cancelled';
  }

  return withSessionResetLock(join(deps.home, '.elanous', 'session-reset.lock'), async () => {
    let hadFailure = false;
    const send = opts.fetch ?? fetch;
    const boundedFetch = (url: string, init?: RequestInit) => send(url, { ...init, signal: AbortSignal.timeout(10_000) });
    const keychain = opts.keychain ?? liveMacOsKeychain(deps.home);
    const brainFor = (seatsPath: string): Pick<BrainSetupDeps, 'vault' | 'statePath'> => opts.brain ?? liveBrainDeps(seatsPath);

    for (const ledger of ledgers) {
      for (const id of ledger.ids) {
        try {
          if (!parseSeatLedger(ledger.path, true).ids.includes(id)) continue;
          const result = await releaseClassSeat({ seatsPath: ledger.path, codexDeps: deps, brain: brainFor(ledger.path), grant: id, fetch: boundedFetch });
          if (!result.ok || result.claudeCodeError) hadFailure = true;
        } catch { hadFailure = true; }
      }
      if (ledger.pendingCount > 0) {
        try {
          await updateState(ledger.path, (s) => ({ seats: s.seats, pending: [] }));
        } catch { hadFailure = true; }
      }
      for (const grant of ledger.brainGrants) {
        try { await undoClassBrain(grant, brainFor(ledger.path)); } catch { hadFailure = true; }
      }
    }

    if (existsSync(linksFile)) {
      try { rmSync(linksFile, { force: true }); } catch { hadFailure = true; }
    }

    try {
      const llm = await undoClassLlm(classKey.key, deps);
      if (!llm.envCleared) hadFailure = true;
    } catch { hadFailure = true; }

    try {
      const claude = undoClaudeCode(deps);
      if (claude.error) hadFailure = true;
    } catch { hadFailure = true; }

    if (keychainItems.length > 0 || existsSync(keychainFile)) {
      const remainingItems: SessionKeychainItem[] = [];
      for (const item of keychainItems) {
        try {
          const deleted = await keychain.delete(item.service, item.account ?? DEFAULT_KEYCHAIN_ACCOUNT);
          if (!deleted) { remainingItems.push(item); hadFailure = true; }
        } catch { remainingItems.push(item); hadFailure = true; }
      }
      try {
        if (remainingItems.length === 0) rmSync(keychainFile, { force: true });
        else writeAtomicJson(keychainFile, { items: remainingItems });
      } catch { hadFailure = true; }
    }

    if (cacheTargets.length > 0 || existsSync(cachesFile)) {
      const remainingCaches: string[] = [];
      for (const target of cacheTargets) {
        try {
          if (!existsSync(target)) continue;
          if (!isSafeCacheTarget(deps.home, target)) { remainingCaches.push(target); hadFailure = true; continue; }
          rmSync(target, { recursive: true, force: true });
          if (existsSync(target)) { remainingCaches.push(target); hadFailure = true; }
        } catch { remainingCaches.push(target); hadFailure = true; }
      }
      try {
        if (remainingCaches.length === 0) rmSync(cachesFile, { force: true });
        else writeAtomicJson(cachesFile, { paths: remainingCaches });
      } catch { hadFailure = true; }
    }

    if (hadFailure) {
      io.out('Some macOS session items could not be removed; retry the reset.');
      return 'failed';
    }
    if (inspectClassSession({ home: deps.home, env: deps.env, platform: deps.platform }, primarySeats, additionalSeats) !== 'clear') {
      io.out('macOS session state remains or could not be checked; retry the reset.');
      return 'failed';
    }
    io.out('macOS session reset complete. Onboarding doctor is clean.');
    return 'clean';
  });
}

export async function runSessionReset(): Promise<void> {
  if (!stdin.isTTY || !stdout.isTTY) {
    console.error('Session reset requires an interactive terminal for confirmation.');
    process.exitCode = 1;
    return;
  }
  const rl = createInterface({ input: stdin, output: stdout });
  const deps = localCodexDeps();
  try {
    const out = (line: string) => console.log(line);
    if (deps.platform === 'darwin') {
      const result = await resetMacOsSession(deps, {
        out,
        confirm: async () => (await rl.question('Remove the listed macOS session grant links, keys and caches? [y/N] ')).trim().toLowerCase() === 'y',
      }, { seatsPath: seatsFile(effectiveInstanceRoot()), additionalSeatsPaths: [deviceSeatsFile(deps.home)] });
      if (result === 'failed') process.exitCode = 1;
      return;
    }
    const result = await resetCodexClassSession(deps, {
      out,
      confirm: async () => (await rl.question('Remove the listed class settings and release the listed seats? [y/N] ')).trim().toLowerCase() === 'y',
    }, { seatsPath: seatsFile(effectiveInstanceRoot()), additionalSeatsPaths: [deviceSeatsFile(deps.home)] });
    if (result !== 'cancelled') process.exitCode = 1; // partial cleanup is not a complete session reset
  } finally { rl.close(); }
}
