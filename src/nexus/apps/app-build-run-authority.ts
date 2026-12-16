import { syncParentDirectory } from '../../platform/durable-dir.js';
import { readBoundedFd } from '../../platform/read-bounded-fd.js';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { openToOthers } from '../../platform/private-mode.js';
import { closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, renameSync, rmSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import * as currentUser from '../../platform/dpapi.js';
import { nexusRootDir } from '../paths.js';
import type { TuiMemberSession } from '../../tui/member-session-contract.js';
import { readRelayMemberKeyFile } from '../../relay/member-token-provider.js';
import { DeploymentGrantAuthorizationError,
  type DeploymentGrantBinding, type DeploymentGrantProvider, type DynamicOwner } from './dynamic-app-publish.js';

const RUN = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/u;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$/u;
const HEAD = /^[a-f0-9]{40}$/u;
const TTL_MS = 2 * 60 * 60 * 1_000;
type Grant = { ownerId: string; userSlug: string; runId: string; appSlug: string;
  issuerExpiresAt: string; sourceHead: string };
type Seal = { version: 1; ownerId: string; userSlug: string; runId: string; appSlug: string;
  sourceHead: string; issuedAt: number; expiresAt: number; sessionHash: string;
  previousSessionHash: string | null; relayKeyHash: string | null };
/** Stored seals either carry the full 12-field shape or the base 11-field v1 shape. */
type SealLike = Omit<Seal, 'previousSessionHash'> & { previousSessionHash?: string | null };
/** A verified session-retirement ledger: absent (nothing retired yet) stays distinct from unreadable. */
type SessionLedger = { present: boolean; hashes: string[] };
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const sessionHash = (session: TuiMemberSession) => sha(session.nexusUrl + '\0' + (session.appSlug ?? '')
  + '\0' + session.sessionToken);
function refuse(): never { throw new Error('BUILD_RUN_AUTHORITY_REFUSED'); }
const payload = (value: SealLike) => JSON.stringify({ version: value.version, ownerId: value.ownerId,
  userSlug: value.userSlug, runId: value.runId, appSlug: value.appSlug, sourceHead: value.sourceHead,
  issuedAt: value.issuedAt, expiresAt: value.expiresAt, sessionHash: value.sessionHash,
  previousSessionHash: value.previousSessionHash, relayKeyHash: value.relayKeyHash });

/** A removed or replaced local EMK invalidates every seal tied to it. */
export function relayMemberKeyFingerprint(configDir: string): string | undefined {
  try {
    const configPath = join(configDir, 'config.json'); const stat = lstatSync(configPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024
      || process.getuid && stat.uid !== process.getuid()) return undefined;
    const config = JSON.parse(readFileSync(configPath, 'utf8')) as { nexus?: { relay?: { memberKeyFile?: unknown } } };
    const keyFile = config.nexus?.relay?.memberKeyFile;
    if (typeof keyFile !== 'string' || !keyFile) return undefined;
    const path = isAbsolute(keyFile) ? keyFile : resolve(configDir, keyFile);
    return sha(path + '\0' + readRelayMemberKeyFile(path, { configDir }));
  } catch { return undefined; }
}

type KeyOptions = {
  root: string;
  platform?: NodeJS.Platform;
  dpapi?: currentUser.Dpapi;
  warn?: (message: string) => void;
};

const keyHeader = Buffer.from('NEXUS-DPAPI-v1\0');
const keyBytes = 32;
// 16 KiB leaves ample room for DPAPI metadata around the 64-byte binding and key.
const maxEnvelopeBytes = 16 * 1024;

function windowsAuthorityKey(path: string, options: KeyOptions): string | undefined {
  const { root, dpapi = currentUser, warn = console.warn } = options;
  let reason = 'unsafe key path';
  try {
    // Check every component before creating anything. realpath alone would accept a junction.
    if (!isAbsolute(root) || !isAbsolute(path) || resolve(root) !== root
      || path !== join(root, 'app-build-authority.key') || resolve(path) !== path) refuse();
    const directories: string[] = [];
    for (let dir = root; dirname(dir) !== dir; dir = dirname(dir)) directories.push(dir);
    for (const dir of directories.reverse()) {
      const stat = lstatSync(dir, { throwIfNoEntry: false });
      if (!stat) mkdirSync(dir);
      else if (!stat.isDirectory() || stat.isSymbolicLink()) refuse();
    }
    if (realpathSync(root) !== root) refuse();

    // Bind even a same-user envelope to this Nexus path. The digest stays inside DPAPI.
    const binding = Buffer.from(sha('app-build-authority\0' + path), 'hex');
    const wrap = (key: Buffer) => {
      reason = 'DPAPI protection failed';
      const payload = Buffer.concat([binding, key]);
      const encrypted = dpapi.protect(payload);
      if (!encrypted.length || !payload.equals(dpapi.unprotect(encrypted))) refuse();
      return Buffer.concat([keyHeader, encrypted]);
    };
    const read = () => {
      reason = 'unsafe key file';
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || realpathSync(path) !== path) refuse();
      const fd = openSync(path, 'r');
      try {
        const opened = fstatSync(fd);
        if (!opened.isFile() || opened.size > maxEnvelopeBytes) refuse();
        if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.nlink !== 1) refuse();
        return readBoundedFd(fd, maxEnvelopeBytes);
      } finally { closeSync(fd); }
    };
    if (!lstatSync(path, { throwIfNoEntry: false })) {
      const envelope = wrap(randomBytes(keyBytes));
      reason = 'key creation failed';
      try { writeFileSync(path, envelope, { flag: 'wx' }); }
      catch (error) {
        // A concurrent creator won. Validate its file through the same read below.
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    let stored = read();
    if (stored.length === keyBytes && !stored.subarray(0, keyHeader.length).equals(keyHeader)) {
      // Replace atomically so a failed DPAPI write never destroys the only legacy signing key.
      const envelope = wrap(stored);
      reason = 'key migration failed';
      const temp = path + '.' + randomUUID();
      writeFileSync(temp, envelope, { flag: 'wx' });
      try {
        if (!read().equals(stored)) refuse();
        renameSync(temp, path);
      } finally { rmSync(temp, { force: true }); }
      stored = read();
      warn('[nexus] migrated plaintext build run authority key to DPAPI for current-user protection');
    }
    reason = 'invalid DPAPI envelope';
    if (!stored.subarray(0, keyHeader.length).equals(keyHeader)) refuse();
    reason = 'DPAPI user or key binding failed';
    const clear = Buffer.from(dpapi.unprotect(stored.subarray(keyHeader.length)));
    if (clear.length !== binding.length + keyBytes || !clear.subarray(0, binding.length).equals(binding)) refuse();
    return clear.subarray(binding.length).toString('hex');
  } catch {
    warn('[nexus] build run authority disabled: ' + reason);
    return undefined;
  }
}

/** Persistent Nexus-only signing material, separate from the ACP control bearer. */
export function loadAppBuildRunAuthorityKey(path: string): string;
export function loadAppBuildRunAuthorityKey(path: string, options: KeyOptions): string | undefined;
export function loadAppBuildRunAuthorityKey(path: string, options?: KeyOptions): string | undefined {
  if ((options?.platform ?? process.platform) === 'win32') {
    const key = windowsAuthorityKey(path, options ?? { root: nexusRootDir() });
    if (!options && !key) refuse();
    return key;
  }
  try {
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const keyPath = join(realpathSync(directory), basename(path));
    try { writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    const stat = lstatSync(keyPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size !== 32
      || openToOthers(stat.mode, options?.platform) || process.getuid && stat.uid !== process.getuid()
      || realpathSync(keyPath) !== keyPath) refuse();
    return readFileSync(keyPath).toString('hex');
  } catch { refuse(); }
}

/** Nexus alone issues this run-bound capability after the live official owner check.
 * Its local key and private file never enter a graph input or public response. */
export function createAppBuildRunAuthority(options: {
  root: string; hostKey: string; platform?: NodeJS.Platform; retainedSession: () => TuiMemberSession | undefined;
  relayKeyFingerprint: () => string | undefined; now?: () => number;
  writeRevocationMarker?: (path: string) => void;
}) {
  const now = options.now ?? Date.now;
  const revokedInProcess = new Set<string>();
  if (!isAbsolute(options.root) || options.hostKey.length < 32) refuse();
  // Pin the configured root so later checks detect links introduced after setup.
  mkdirSync(options.root, { recursive: true, mode: 0o700 });
  const root = realpathSync(options.root);
  const signature = (value: SealLike) => createHmac('sha256', options.hostKey)
    .update('elanous-app-build-run-authority-v1\0').update(payload(value)).digest('hex');
  const pathFor = (runId: string) => { if (!RUN.test(runId)) refuse(); return join(root, runId + '.json'); };
  const revokedFor = (runId: string) => pathFor(runId) + '.revoked';
  const isRevoked = (runId: string) => {
    if (revokedInProcess.has(runId)) return true;
    try { lstatSync(revokedFor(runId)); return true; }
    catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
  };
  const revoke = (runId: string) => {
    revokedInProcess.add(runId);
    const marker = revokedFor(runId);
    try {
      if (options.writeRevocationMarker) options.writeRevocationMarker(marker);
      else writeFileSync(marker, 'revoked\n', { flag: 'wx', mode: 0o600 });
      return;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return; }
    // ENOSPC may prevent marker creation while rename/unlink still work.
    // Retire the signed source itself so restoring credentials cannot revive it.
    try { renameSync(pathFor(runId), marker); return; }
    catch { try { rmSync(pathFor(runId)); } catch { /* in-process tombstone still refuses */ } }
  };
  // APP-BUILD-SESSION-OUTLIVES-BUILD: every superseded session generation stays
  // refused across restarts and later rebinds. The seal file only remembers its
  // own two hashes, so each retired generation is also appended to a monotonic
  // sidecar ledger next to it. A ledger that cannot be verified — read failure,
  // abnormal file, over 4096 bytes, one malformed history row — refuses the
  // rebinding instead of silently continuing past that row (fail-closed). A
  // seal that itself records a retired generation never accepts an absent
  // sidecar: that is an unverifiable history, not an empty one.
  const ledgerFor = (runId: string) => pathFor(runId) + '.sessions';
  const readLedger = (runId: string): SessionLedger | null => {
    try {
      const stat = lstatSync(ledgerFor(runId));
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || openToOthers(stat.mode, options.platform)
        || stat.size > 4096 || process.getuid && stat.uid !== process.getuid()) return null;
      const lines = readFileSync(ledgerFor(runId), 'utf8').split('\n');
      if (lines[lines.length - 1] === '') lines.pop(); // the trailing newline of the last append
      // One malformed history row corrupts the whole history: it is never
      // filtered into silence — a single bad row refuses the rebinding.
      for (const line of lines) if (!/^[a-f0-9]{64}$/u.test(line)) return null;
      return { present: true, hashes: lines };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { present: false, hashes: [] }; // absent: nothing retired yet
      return null; // unreadable or torn: verification failure — refuse the rebinding
    }
  };
  const appendLedger = (runId: string, retiredHash: string): boolean => {
    if (!/^[a-f0-9]{64}$/u.test(retiredHash)) return false;
    try { writeFileSync(ledgerFor(runId), retiredHash + '\n', { flag: 'a', mode: 0o600 }); return true; }
    catch { return false; } // persistence failure (ENOSPC): the caller refuses the rebinding
  };
  const privateRoot = () => {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const stat = lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink() || openToOthers(stat.mode, options.platform)
      || process.getuid && stat.uid !== process.getuid() || realpathSync(root) !== root) refuse();
  };
  return {
    issue(grant: Grant, liveSession: TuiMemberSession): void {
      if (!grant.ownerId || !grant.userSlug || !RUN.test(grant.runId) || !SLUG.test(grant.appSlug)
        || !HEAD.test(grant.sourceHead) || liveSession.appSlug !== grant.appSlug
        || liveSession.nexusUrl !== 'https://api.elanous.ai') refuse();
      const retained = options.retainedSession();
      const relayKeyHash = options.relayKeyFingerprint() ?? null;
      if (!retained || retained.sessionToken !== liveSession.sessionToken || retained.appSlug !== grant.appSlug
        || relayKeyHash !== null && !/^[a-f0-9]{64}$/u.test(relayKeyHash)) refuse();
      const issuedAt = now();
      const expiresAt = Math.min(issuedAt + TTL_MS, Date.parse(grant.issuerExpiresAt));
      if (!Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt) refuse();
      const seal: Seal = { version: 1, ownerId: grant.ownerId, userSlug: grant.userSlug,
        runId: grant.runId, appSlug: grant.appSlug, sourceHead: grant.sourceHead, issuedAt, expiresAt,
        sessionHash: sessionHash(liveSession), previousSessionHash: null, relayKeyHash };
      privateRoot();
      if (isRevoked(grant.runId)) refuse();
      writeFileSync(pathFor(grant.runId), JSON.stringify({ ...seal, signature: signature(seal) }) + '\n',
        { flag: 'wx', mode: 0o600 });
    },
    resolve(runId: string, appSlug: string, sourceHead: string): DynamicOwner | null {
      try {
        if (!SLUG.test(appSlug) || !HEAD.test(sourceHead)) return null;
        privateRoot();
        if (isRevoked(runId)) return null;
        const path = pathFor(runId); const stat = lstatSync(path);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || openToOthers(stat.mode, options.platform)
          || stat.size > 2048 || process.getuid && stat.uid !== process.getuid() || realpathSync(path) !== path) return null;
        const item = JSON.parse(readFileSync(path, 'utf8')) as SealLike & { signature?: string };
        if (!item || typeof item !== 'object' || !['appSlug,expiresAt,issuedAt,ownerId,previousSessionHash,relayKeyHash,runId,sessionHash,signature,sourceHead,userSlug,version',
          'appSlug,expiresAt,issuedAt,ownerId,relayKeyHash,runId,sessionHash,signature,sourceHead,userSlug,version'].includes(Object.keys(item).sort().join(','))
          || item.version !== 1 || item.runId !== runId || item.appSlug !== appSlug || item.sourceHead !== sourceHead
          || typeof item.ownerId !== 'string' || !item.ownerId || typeof item.userSlug !== 'string' || !item.userSlug
          || !Number.isSafeInteger(item.issuedAt) || !Number.isSafeInteger(item.expiresAt)
          || item.expiresAt <= now() || item.expiresAt > item.issuedAt + TTL_MS
          || typeof item.sessionHash !== 'string'
          || item.previousSessionHash !== undefined && item.previousSessionHash !== null
            && (typeof item.previousSessionHash !== 'string'
              || !/^[a-f0-9]{64}$/u.test(item.previousSessionHash) || item.previousSessionHash === item.sessionHash)
          || item.relayKeyHash !== null
            && (typeof item.relayKeyHash !== 'string' || !/^[a-f0-9]{64}$/u.test(item.relayKeyHash))
          || typeof item.signature !== 'string' || !/^[a-f0-9]{64}$/u.test(item.signature)) return null;
        const expected = Buffer.from(signature(item), 'hex'); const actual = Buffer.from(item.signature, 'hex');
        if (!timingSafeEqual(expected, actual)) return null;
        const retained = options.retainedSession();
        if (!retained || retained.nexusUrl !== 'https://api.elanous.ai' || retained.appSlug !== appSlug) {
          revoke(runId); return null;
        }
        // APP-BUILD-SESSION-OUTLIVES-BUILD: the same app's replacement session keeps this run.
        // A missing session, a different app, or a different nexus still revokes it above.
        const currentKeyHash = options.relayKeyFingerprint();
        const nextSessionHash = sessionHash(retained);
        const ledger = readLedger(runId);
        // History verification failure (unreadable/abnormal/oversized sidecar,
        // or a single malformed history row) refuses the rebinding: an
        // unprovable history must never pass.
        if (ledger === null) return null;
        const refusedSessionHashes = ledger.hashes;
        if (item.previousSessionHash !== null && item.previousSessionHash !== undefined) {
          // The seal's own retired generation proves history exists, so an
          // absent sidecar is an unverifiable history — never an empty one —
          // and a present ledger without that required row is corrupted.
          if (!ledger.present || !refusedSessionHashes.includes(item.previousSessionHash)) return null;
          refusedSessionHashes.push(item.previousSessionHash);
        }
        if (refusedSessionHashes.includes(nextSessionHash)) { revoke(runId); return null; }
        const sessionChanged = nextSessionHash !== item.sessionHash;
        if (!currentKeyHash || !/^[a-f0-9]{64}$/u.test(currentKeyHash)) {
          if (item.relayKeyHash !== null) revoke(runId);
          return null;
        }
        if (item.relayKeyHash !== null && item.relayKeyHash !== currentKeyHash) { revoke(runId); return null; }
        if (sessionChanged || item.relayKeyHash === null) {
          // One write keeps a rebound sessionHash. A second write from the old
          // item used to drop it. A null relay binds the first observed key here.
          // Every replaced generation is retired into the monotonic sidecar
          // ledger so A→B→C→A can never re-approve A, across restarts too.
          // A failed retirement append refuses the rebinding and leaves the seal
          // untouched: an unpersisted history must never launder into a new seal.
          if (sessionChanged && !appendLedger(runId, item.sessionHash)) return null;
          const bound: Seal = {
            ...item,
            sessionHash: nextSessionHash,
            previousSessionHash: sessionChanged ? item.sessionHash : item.previousSessionHash ?? null,
            relayKeyHash: item.relayKeyHash === null ? currentKeyHash : item.relayKeyHash,
          };
          const temporary = path + '.' + randomUUID() + '.tmp';
          try {
            writeFileSync(temporary, JSON.stringify({ ...bound, signature: signature(bound) }) + '\n',
              { flag: 'wx', mode: 0o600 });
            renameSync(temporary, path);
          } finally { rmSync(temporary, { force: true }); }
        }
        if (isRevoked(runId)) return null;
        return { memberId: item.ownerId, userSlug: item.userSlug };
      } catch { return null; }
    },
  };
}
export type AppBuildRunAuthority = ReturnType<typeof createAppBuildRunAuthority>;

/** A server-issued deployment grant is distinct from the two-hour local build seal.
 * Only this adapter sees the one-time dpg_ credential; the publisher sees metadata. */
export function createAppDeploymentGrantProvider(options: {
  root: string; getSession: () => TuiMemberSession | undefined;
  fetcher?: typeof fetch; now?: () => number;
}): DeploymentGrantProvider {
  const now = options.now ?? Date.now;
  const fetcher = options.fetcher ?? fetch;
  const grantIdPattern = /^[A-Za-z0-9_-]{1,128}$/u;
  const approvalIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
  const digestPattern = /^[a-f0-9]{64}$/u;
  const relayKeyPattern = /^[A-Za-z0-9_-]{1,128}$/u;
  const endpoint = 'https://api.elanous.ai/v1/members/deployment-grants';
  const denied = (): never => { throw new Error('DEPLOYMENT_GRANT_REFUSED'); };
  const authDenied = (): never => { throw new DeploymentGrantAuthorizationError(); };
  if (!isAbsolute(options.root)) denied();
  mkdirSync(options.root, { recursive: true, mode: 0o700 });
  const root = realpathSync(options.root);
  const privateRoot = () => {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const stat = lstatSync(root);
    if (!stat.isDirectory() || stat.isSymbolicLink() || openToOthers(stat.mode)
      || process.getuid && stat.uid !== process.getuid() || realpathSync(root) !== root) denied();
  };
  const pathFor = (grantId: string) => {
    if (!grantIdPattern.test(grantId)) denied();
    return join(root, grantId + '.json');
  };
  const writeCredential = (grantId: string, binding: DeploymentGrantBinding, credential: string) => {
    const path = pathFor(grantId);
    let file: number | undefined;
    let created = false;
    try {
      file = openSync(path, 'wx', 0o600); created = true;
      const bytes = Buffer.from(JSON.stringify({ binding, credential }) + '\n');
      for (let offset = 0; offset < bytes.length;) {
        const count = writeSync(file, bytes, offset, bytes.length - offset);
        if (count <= 0) denied();
        offset += count;
      }
      fsyncSync(file); closeSync(file); file = undefined;
      syncParentDirectory(path);
    } catch {
      if (file !== undefined) { try { closeSync(file); } catch { /* preserve denial */ } }
      if (created) { try { unlinkSync(path); } catch { /* no activation receipt was written */ } }
      denied();
    }
  };
  const sessionFor = (appSlug: string) => {
    const session = options.getSession();
    if (session?.nexusUrl !== 'https://api.elanous.ai' || session.appSlug !== appSlug
      || !/^aps_[A-Za-z0-9_-]+$/u.test(session.sessionToken)) return authDenied();
    return session;
  };
  const revokeIssued = async (grantId: string, owner: DynamicOwner, appSlug: string): Promise<void> => {
    if (!grantIdPattern.test(grantId) || !owner.memberId || !SLUG.test(appSlug)) denied();
    const session = sessionFor(appSlug);
    const response = await fetcher(endpoint + '/' + encodeURIComponent(grantId), {
      method: 'DELETE', redirect: 'manual', credentials: 'omit', cache: 'no-store',
      signal: AbortSignal.timeout(5_000), headers: { authorization: 'Bearer ' + session.sessionToken,
        accept: 'application/json' },
    });
    if ([401, 403, 404].includes(response.status)) { await response.body?.cancel(); authDenied(); }
    if (response.status !== 200 || (await json(response)).revoked !== true) denied();
  };
  const json = async (response: Response): Promise<Record<string, unknown>> => {
    const reader = response.body?.getReader(); if (!reader) return denied();
    const parts: Uint8Array[] = []; let size = 0;
    try { for (;;) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength; if (size > 8192) denied();
      parts.push(part.value);
    } } finally { reader.releaseLock(); }
    const value: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) denied();
    return value as Record<string, unknown>;
  };
  const readPrivate = (grantId: string): { binding: DeploymentGrantBinding; credential: string } | null => {
    try {
      privateRoot();
      const path = pathFor(grantId);
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 8192
        || openToOthers(stat.mode) || process.getuid && stat.uid !== process.getuid()
        || realpathSync(path) !== path) return null;
      const row = JSON.parse(readFileSync(path, 'utf8')) as { binding?: DeploymentGrantBinding; credential?: unknown };
      if (!row.binding || row.binding.grantId !== grantId
        || typeof row.credential !== 'string' || !/^dpg_[A-Za-z0-9_-]{43,128}$/u.test(row.credential)) return null;
      try { lstatSync(path + '.revoked'); return null; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null; }
      return { binding: row.binding, credential: row.credential };
    } catch { return null; }
  };
  return {
    async issue(input) {
      if (!input.ownerId || !/^dyn-[0-9a-f-]{36}$/u.test(input.deploymentId)
        || !SLUG.test(input.appSlug) || !RUN.test(input.runId)
        || !HEAD.test(input.sourceHead) || !digestPattern.test(input.artifactDigest)
        || !relayKeyPattern.test(input.relayKeyId)
        || !approvalIdPattern.test(input.approvalId ?? '')
        || !Number.isFinite(Date.parse(input.expiresAt)) || Date.parse(input.expiresAt) <= now()) denied();
      privateRoot();
      const session = sessionFor(input.appSlug);
      const response = await fetcher(endpoint, { method: 'POST', redirect: 'manual', credentials: 'omit',
        cache: 'no-store', signal: AbortSignal.timeout(5_000), headers: {
          authorization: 'Bearer ' + session.sessionToken, 'content-type': 'application/json', accept: 'application/json',
        }, body: JSON.stringify({ deploymentId: input.deploymentId,
          appSlug: input.appSlug, runId: input.runId, sourceHead: input.sourceHead,
          artifactDigest: input.artifactDigest, relayKeyId: input.relayKeyId,
          expiresAt: input.expiresAt, approvalId: input.approvalId }) });
      if (response.status !== 201) { await response.body?.cancel(); denied(); }
      const row = await json(response);
      if (Object.hasOwn(row, 'ownerId') || typeof row.grantId !== 'string' || !grantIdPattern.test(row.grantId)
        || row.memberId !== input.ownerId
        || !Number.isSafeInteger(row.grantVersion) || (row.grantVersion as number) < 1
        || typeof row.credential !== 'string' || !/^dpg_[A-Za-z0-9_-]{43,128}$/u.test(row.credential)
        || row.deploymentId !== input.deploymentId
        || row.appSlug !== input.appSlug || row.runId !== input.runId
        || row.sourceHead !== input.sourceHead || row.artifactDigest !== input.artifactDigest
        || row.relayKeyId !== input.relayKeyId || row.approvalId !== input.approvalId
        || typeof row.expiresAt !== 'string'
        || !Number.isFinite(Date.parse(row.expiresAt)) || Date.parse(row.expiresAt) <= now()
        || Date.parse(row.expiresAt) > Math.min(Date.parse(input.expiresAt), now() + 24 * 60 * 60 * 1_000)) {
        if (typeof row.grantId === 'string' && grantIdPattern.test(row.grantId)) {
          try { await revokeIssued(row.grantId, { memberId: input.ownerId, userSlug: '' }, input.appSlug); }
          catch (cleanupError) { throw new AggregateError([new Error('DEPLOYMENT_GRANT_BINDING_REFUSED'), cleanupError],
            'deployment grant binding and cleanup refused'); }
        }
        denied();
      }
      const binding: DeploymentGrantBinding = { grantId: row.grantId as string, grantVersion: row.grantVersion as number,
        deploymentId: input.deploymentId, ownerId: input.ownerId,
        appSlug: input.appSlug, runId: input.runId,
        sourceHead: input.sourceHead, artifactDigest: input.artifactDigest,
        relayKeyId: input.relayKeyId, expiresAt: row.expiresAt as string, approvalId: input.approvalId };
      // A failed private write leaves no locally usable credential. A 409 never
      // triggers an automatic revoke or reissue of the server's active grant.
      try { writeCredential(binding.grantId, binding, row.credential as string); }
      catch (writeError) {
        try { await revokeIssued(binding.grantId, { memberId: input.ownerId, userSlug: '' }, input.appSlug); }
        catch (cleanupError) { throw new AggregateError([writeError, cleanupError],
          'deployment grant credential persistence and cleanup refused'); }
        throw writeError;
      }
      return binding;
    },
    async introspect(grantId) {
      const local = readPrivate(grantId); if (!local) return null;
      try {
        const response = await fetcher(endpoint + '/introspect', { method: 'POST', redirect: 'manual',
          credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(5_000),
          headers: { authorization: 'Bearer ' + local.credential, accept: 'application/json' } });
        if (response.status !== 200) { await response.body?.cancel(); return null; }
        const row = await json(response); const binding = local.binding;
        return !Object.hasOwn(row, 'ownerId')
          && row.grantId === binding.grantId && row.grantVersion === binding.grantVersion
          && row.deploymentId === binding.deploymentId
          && row.memberId === binding.ownerId && row.appSlug === binding.appSlug
          && row.runId === binding.runId && row.sourceHead === binding.sourceHead
          && row.artifactDigest === binding.artifactDigest && row.relayKeyId === binding.relayKeyId
          && row.expiresAt === binding.expiresAt && row.approvalId === binding.approvalId
          && now() < Date.parse(binding.expiresAt)
          ? binding : null;
      } catch { return null; }
    },
    async revoke(grantId, owner) {
      const local = readPrivate(grantId);
      if (local && local.binding.ownerId !== owner.memberId) return authDenied();
      if (!local) return denied();
      await revokeIssued(grantId, owner, local.binding.appSlug);
      try { writeFileSync(pathFor(grantId) + '.revoked', 'revoked\n', { flag: 'wx', mode: 0o600 }); }
      catch { /* authoritative server revocation already confirmed */ }
    },
    revokeIssued,
  };
}
