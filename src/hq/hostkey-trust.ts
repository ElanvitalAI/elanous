// DR-HQ-HOSTKEY-TRUST — signed advance distribution of a prepared standby HQ's SSH host key to every server
// before promotion, so all servers already trust the new HQ when the switch occurs and still reject unknown keys.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir } from '../kit/ops-values/reader.js';
import { hostKeySendPolicy, type LeftServer, type SendToMany } from './hostkey-reach.js';
import type { SshRunner } from './lease.js';

const HOST_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SSH_PUBLIC_KEY_RE = /^(ssh-ed25519|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521|ssh-rsa)\s+([A-Za-z0-9+/=]+)(?:\s+[^\r\n\0]*)?$/;

function policyHostkeyBundleTtlSeconds(): number {
  const path = join(policiesDir(), 'hq-standby.yaml');
  const doc = parse(readFileSync(path, 'utf8')) as { replication?: { hostkey_bundle_ttl_sec?: unknown } } | null;
  const ttl = doc?.replication?.hostkey_bundle_ttl_sec;
  if (typeof ttl !== 'number' || !Number.isFinite(ttl) || ttl <= 0) {
    throw new Error('hq-standby policy: replication.hostkey_bundle_ttl_sec must be a positive number');
  }
  return ttl;
}

export interface StandbyHostKeyPayload {
  readonly version: 1;
  readonly host: string;
  readonly hostAliases: readonly string[];
  readonly publicKey: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly generation: number;
}

export interface SignedStandbyHostKeyBundle {
  readonly payload: StandbyHostKeyPayload;
  readonly keyId: string;
  readonly algorithm: 'ed25519';
  readonly signature: string;
}

export interface HostKeySigner {
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
}

function canonicalPayloadBytes(payload: StandbyHostKeyPayload): Buffer {
  return Buffer.from(JSON.stringify({
    expiresAt: payload.expiresAt,
    generation: payload.generation,
    host: payload.host,
    hostAliases: [...payload.hostAliases],
    issuedAt: payload.issuedAt,
    publicKey: payload.publicKey,
    version: payload.version,
  }), 'utf8');
}

export function signerKeyId(publicKeyPem: string): string {
  const pub = createPublicKey(publicKeyPem);
  return createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('hex');
}

export function isValidHostName(host: string): boolean {
  return HOST_NAME_RE.test(host) && !host.includes('..');
}

/** Normalize a single-line SSH host public key to `<type> <base64>` (stripping any comment). */
export function normalizeSshHostPublicKey(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\n') || trimmed.includes('\r') || trimmed.includes('\0')) return null;
  const match = SSH_PUBLIC_KEY_RE.exec(trimmed);
  if (!match) return null;
  return `${match[1]} ${match[2]}`;
}

export function generateHostKeySigner(): HostKeySigner {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

/** Load or atomically initialize the HQ host-key distribution signer under `<configDir>/hq/`. */
export function ensureHqHostKeySigner(configDir: string): HostKeySigner {
  const dir = join(configDir, 'hq');
  const privPath = join(dir, 'hostkey-signer.pkcs8.pem');
  const pubPath = join(dir, 'hostkey-signer.pub.pem');
  if (existsSync(privPath) && existsSync(pubPath)) {
    return {
      privateKeyPem: readFileSync(privPath, 'utf8'),
      publicKeyPem: readFileSync(pubPath, 'utf8'),
    };
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const generated = generateHostKeySigner();
  try {
    writeFileSync(privPath, generated.privateKeyPem, { flag: 'wx', mode: 0o600 });
    writeFileSync(pubPath, generated.publicKeyPem, { flag: 'wx', mode: 0o644 });
    return generated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'EEXIST' && existsSync(privPath) && existsSync(pubPath)) {
      return {
        privateKeyPem: readFileSync(privPath, 'utf8'),
        publicKeyPem: readFileSync(pubPath, 'utf8'),
      };
    }
    throw error;
  }
}

export function signStandbyHostKey(payload: StandbyHostKeyPayload, signer: HostKeySigner): SignedStandbyHostKeyBundle {
  if (payload.version !== 1) throw new Error('hostkey bundle: unsupported version');
  if (!isValidHostName(payload.host)) throw new Error(`hostkey bundle: invalid host "${payload.host}"`);
  for (const alias of payload.hostAliases) {
    if (!isValidHostName(alias)) throw new Error(`hostkey bundle: invalid alias "${alias}"`);
  }
  const normalizedKey = normalizeSshHostPublicKey(payload.publicKey);
  if (!normalizedKey) throw new Error('hostkey bundle: invalid SSH host public key');
  if (!Number.isSafeInteger(payload.generation) || payload.generation < 0) {
    throw new Error('hostkey bundle: invalid generation');
  }
  const cleanPayload: StandbyHostKeyPayload = {
    ...payload,
    hostAliases: [...new Set(payload.hostAliases.filter((a) => a !== payload.host))],
    publicKey: normalizedKey,
  };
  const priv = createPrivateKey(signer.privateKeyPem);
  const pub = createPublicKey(signer.publicKeyPem);
  if (priv.asymmetricKeyType !== 'ed25519' || pub.asymmetricKeyType !== 'ed25519') {
    throw new Error('hostkey bundle: signer must be ed25519');
  }
  const bytes = canonicalPayloadBytes(cleanPayload);
  const signature = sign(null, bytes, priv).toString('base64');
  return {
    payload: cleanPayload,
    keyId: signerKeyId(signer.publicKeyPem),
    algorithm: 'ed25519',
    signature,
  };
}

export function verifySignedStandbyHostKey(
  bundle: SignedStandbyHostKeyBundle,
  trustedSignerPublicKeys: readonly string[],
  nowMs = Date.now(),
): { ok: true; payload: StandbyHostKeyPayload } | { ok: false; reason: string } {
  if (!bundle || typeof bundle !== 'object') return { ok: false, reason: 'missing bundle' };
  if (bundle.algorithm !== 'ed25519') return { ok: false, reason: `unsupported algorithm: ${String(bundle.algorithm)}` };
  if (!bundle.payload || bundle.payload.version !== 1) return { ok: false, reason: 'unsupported payload version' };
  if (!isValidHostName(bundle.payload.host)) return { ok: false, reason: 'invalid host name' };
  if (!Array.isArray(bundle.payload.hostAliases) || bundle.payload.hostAliases.some((a) => typeof a !== 'string' || !isValidHostName(a))) {
    return { ok: false, reason: 'invalid host alias' };
  }
  const normalizedKey = normalizeSshHostPublicKey(bundle.payload.publicKey);
  if (!normalizedKey) return { ok: false, reason: 'invalid SSH host public key' };
  if (!Number.isSafeInteger(bundle.payload.generation) || bundle.payload.generation < 0) {
    return { ok: false, reason: 'invalid generation' };
  }
  const issuedMs = Date.parse(bundle.payload.issuedAt);
  const expiresMs = Date.parse(bundle.payload.expiresAt);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs) || expiresMs <= issuedMs) {
    return { ok: false, reason: 'invalid bundle timestamps' };
  }
  if (nowMs >= expiresMs) return { ok: false, reason: 'bundle expired' };
  if (!trustedSignerPublicKeys.length) return { ok: false, reason: 'no trusted signer public keys' };

  const bytes = canonicalPayloadBytes({ ...bundle.payload, publicKey: normalizedKey });
  let sigBytes: Buffer;
  try {
    sigBytes = Buffer.from(bundle.signature, 'base64');
  } catch {
    return { ok: false, reason: 'invalid signature encoding' };
  }
  if (sigBytes.length === 0) return { ok: false, reason: 'empty signature' };

  for (const pem of trustedSignerPublicKeys) {
    try {
      const id = signerKeyId(pem);
      if (id !== bundle.keyId) continue;
      if (verify(null, bytes, pem, sigBytes)) {
        return { ok: true, payload: { ...bundle.payload, publicKey: normalizedKey } };
      }
    } catch {
      // Try next trusted signer key.
    }
  }
  return { ok: false, reason: 'untrusted or invalid signature' };
}

/**
 * Idempotently upsert host key entries for `hosts` into `known_hosts` text.
 * Preserves all unrelated hosts; replaces stale keys for `hosts` when the signed key changes.
 */
export function mergeKnownHostsEntry(
  existing: string,
  hosts: readonly string[],
  publicKey: string,
): { next: string; changed: boolean } {
  const normalizedKey = normalizeSshHostPublicKey(publicKey);
  if (!normalizedKey) throw new Error('known_hosts: invalid SSH host public key');
  const uniqueHosts = [...new Set(hosts.filter((h) => isValidHostName(h)))];
  if (uniqueHosts.length === 0) throw new Error('known_hosts: at least one valid host required');

  const lines = existing.split(/\r?\n/).filter((line) => line.length > 0);
  const hostSet = new Set(uniqueHosts);
  const kept: string[] = [];
  const presentExact = new Set<string>();
  let removedStale = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      kept.push(line);
      continue;
    }
    const parts = trimmed.split(/\s+/);
    const entryHosts = (parts[0] ?? '').split(',');
    const entryKey = parts.length >= 3 ? `${parts[1]} ${parts[2]}` : '';
    const matchesTarget = entryHosts.length === 1 && hostSet.has(entryHosts[0]!);
    if (matchesTarget) {
      if (entryKey === normalizedKey && !presentExact.has(entryHosts[0]!)) {
        presentExact.add(entryHosts[0]!);
        kept.push(line);
      } else {
        removedStale = true;
      }
    } else {
      kept.push(line);
    }
  }

  let added = false;
  for (const host of uniqueHosts) {
    if (!presentExact.has(host)) {
      kept.push(`${host} ${normalizedKey}`);
      added = true;
    }
  }

  const next = kept.length > 0 ? `${kept.join('\n')}\n` : '';
  return { next, changed: added || removedStale || next !== existing };
}

/** Verify a signed standby host-key bundle and atomically install it into `knownHostsPath`. */
export function installSignedStandbyHostKeyToKnownHosts(
  knownHostsPath: string,
  bundle: SignedStandbyHostKeyBundle,
  trustedSignerPublicKeys: readonly string[],
  nowMs = Date.now(),
): { ok: true; changed: boolean } | { ok: false; reason: string } {
  const verified = verifySignedStandbyHostKey(bundle, trustedSignerPublicKeys, nowMs);
  if (!verified.ok) return verified;

  const sshDir = dirname(knownHostsPath);
  mkdirSync(sshDir, { recursive: true, mode: 0o700 });
  const existing = existsSync(knownHostsPath) ? readFileSync(knownHostsPath, 'utf8') : '';
  const merged = mergeKnownHostsEntry(
    existing,
    [verified.payload.host, ...verified.payload.hostAliases],
    verified.payload.publicKey,
  );
  if (!merged.changed) return { ok: true, changed: false };

  const tmp = `${knownHostsPath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, merged.next, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, knownHostsPath);
  return { ok: true, changed: true };
}

export interface DistributeStandbyHostKeyInput {
  readonly standbyHost: string;
  readonly hostAliases?: readonly string[];
  readonly generation: number;
  readonly servers: readonly string[];
  readonly readStandbyHostKey: (host: string) => string;
  readonly signer: HostKeySigner;
  readonly trustedSignerPublicKeys?: readonly string[];
  /** Send to all servers and answer for each. A server without an answer counts as not sent. */
  readonly installOnServers: (
    servers: readonly string[],
    bundle: SignedStandbyHostKeyBundle,
    trustedSigners: readonly string[],
  ) => ReadonlyMap<string, { ok: boolean; detail?: string }>;
  readonly nowMs?: number;
  readonly ttlSeconds?: number;
}

export interface DistributeStandbyHostKeyResult {
  readonly ok: boolean;
  readonly bundle?: SignedStandbyHostKeyBundle;
  readonly installed: readonly string[];
  /** Servers that did not get the key, each with its reason. Only a refused signature stops the move. */
  readonly left: readonly LeftServer[];
  readonly measurement: string;
}

/**
 * Read the prepared standby HQ host key, sign it, and send it to the servers before promotion.
 * It fails when the new HQ's own key cannot be read, and when a server read the key and refused its signature: then the key or the signer
 * is wrong, and the same is waiting on every other server. A server that is off or late is named in `left` and the move goes on: a spot can
 * vanish at any time, and one missing server must not keep the HQ where it is.
 */
export function distributeStandbyHostKey(input: DistributeStandbyHostKeyInput): DistributeStandbyHostKeyResult {
  if (!isValidHostName(input.standbyHost)) {
    return { ok: false, installed: [], left: [], measurement: `invalid standby host: ${input.standbyHost}` };
  }
  const named = [...new Set(input.servers.filter((s) => s.trim().length > 0))];
  const servers = named.filter(isValidHostName);
  const left: LeftServer[] = named.filter((s) => !isValidHostName(s)).map((server) => ({ server, why: 'invalid server name' }));

  let rawKey: string;
  try {
    rawKey = input.readStandbyHostKey(input.standbyHost);
  } catch (error) {
    return { ok: false, installed: [], left, measurement: `read standby host key failed: ${error instanceof Error ? error.message : String(error)}` };
  }
  const normalizedKey = normalizeSshHostPublicKey(rawKey);
  if (!normalizedKey) {
    return { ok: false, installed: [], left, measurement: `invalid or empty standby host key from ${input.standbyHost}` };
  }

  const nowMs = input.nowMs ?? Date.now();
  const ttlSeconds = input.ttlSeconds ?? policyHostkeyBundleTtlSeconds();
  const bundle = signStandbyHostKey({
    version: 1,
    host: input.standbyHost,
    hostAliases: input.hostAliases ?? [],
    publicKey: normalizedKey,
    issuedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + ttlSeconds * 1000).toISOString(),
    generation: input.generation,
  }, input.signer);

  const trustedSigners = input.trustedSignerPublicKeys?.length
    ? input.trustedSignerPublicKeys
    : [input.signer.publicKeyPem];

  let answers: ReadonlyMap<string, { ok: boolean; detail?: string }> = new Map();
  let broke = 'no answer';
  try { answers = input.installOnServers(servers, bundle, trustedSigners); }
  catch (error) { broke = error instanceof Error ? error.message : String(error); }
  const installed: string[] = [];
  for (const server of servers) {
    const answer = answers.get(server);
    if (answer?.ok) installed.push(server);
    else left.push({ server, why: answer?.detail ?? broke });
  }

  const refused = left.filter((l) => l.why.split('\n').at(-1) === SIGNATURE_REFUSED).map((l) => l.server);
  return {
    ok: refused.length === 0,
    bundle,
    installed,
    left,
    measurement: `standby=${input.standbyHost} keyId=${bundle.keyId.slice(0, 12)} servers=${installed.length}/${named.length}${refused.length ? ` · signature refused by ${refused.join(', ')}` : ''}`,
  };
}

const remoteReadHostKeyScript = `set -eu
for f in "$HOME/.ssh/ssh_host_ed25519_key.pub" /etc/ssh/ssh_host_ed25519_key.pub /etc/ssh/ssh_host_ecdsa_key.pub /etc/ssh/ssh_host_rsa_key.pub; do
  if [ -r "$f" ]; then head -n 1 "$f"; exit 0; fi
done
echo "no readable ssh host public key" >&2
exit 1`;

/** What a server answers when the key it got is not signed by the headquarters it trusts. */
const SIGNATURE_REFUSED = 'untrusted signature';

const remoteInstallScript = `set -eu
payload=$(cat)
if command -v bun >/dev/null 2>&1; then rt=bun; elif command -v node >/dev/null 2>&1; then rt=node; else echo "no js runtime for signed hostkey verification" >&2; exit 1; fi
printf '%s' "$payload" | "$rt" -e '
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { bundle, trustedSigners, nowMs } = JSON.parse(fs.readFileSync(0, "utf8"));
if (!bundle || bundle.algorithm !== "ed25519" || !bundle.payload || bundle.payload.version !== 1) process.exit(2);
const p = bundle.payload;
if (Date.parse(p.expiresAt) <= nowMs) { console.error("bundle expired"); process.exit(3); }
const bytes = Buffer.from(JSON.stringify({ expiresAt: p.expiresAt, generation: p.generation, host: p.host, hostAliases: p.hostAliases, issuedAt: p.issuedAt, publicKey: p.publicKey, version: p.version }), "utf8");
const sig = Buffer.from(bundle.signature, "base64");
let ok = false;
for (const pem of trustedSigners || []) {
  try {
    const id = crypto.createHash("sha256").update(crypto.createPublicKey(pem).export({ type: "spki", format: "der" })).digest("hex");
    if (id === bundle.keyId && crypto.verify(null, bytes, pem, sig)) { ok = true; break; }
  } catch {}
}
if (!ok) { console.error("${SIGNATURE_REFUSED}"); process.exit(4); }
const home = process.env.HOME;
if (!home) { console.error("HOME missing"); process.exit(5); }
const sshDir = path.join(home, ".ssh");
fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });
const kh = path.join(sshDir, "known_hosts");
const existing = fs.existsSync(kh) ? fs.readFileSync(kh, "utf8") : "";
const targets = [...new Set([p.host, ...(p.hostAliases || [])])];
const targetSet = new Set(targets);
const lines = existing.split(/\\r?\\n/).filter(Boolean);
const kept = [];
const seen = new Set();
for (const line of lines) {
  const t = line.trim();
  if (!t || t.startsWith("#")) { kept.push(line); continue; }
  const parts = t.split(/\\s+/);
  const hs = (parts[0] || "").split(",");
  const k = parts.length >= 3 ? parts[1] + " " + parts[2] : "";
  if (hs.length === 1 && targetSet.has(hs[0])) {
    if (k === p.publicKey && !seen.has(hs[0])) { seen.add(hs[0]); kept.push(line); }
  } else kept.push(line);
}
for (const h of targets) if (!seen.has(h)) kept.push(h + " " + p.publicKey);
const next = kept.join("\\n") + "\\n";
if (next !== existing) {
  const tmp = kh + ".tmp." + process.pid;
  fs.writeFileSync(tmp, next, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, kh);
}
'`;

export function distributeStandbyHostKeyOverRunner(input: {
  readonly standbyHost: string;
  readonly hostAliases?: readonly string[];
  readonly generation: number;
  readonly servers: readonly string[];
  readonly run: SshRunner;
  /** Sends side by side under the policy's limits. Without it the servers are asked one by one through `run`. */
  readonly sendToMany?: SendToMany;
  /** The key when it is already known (the return path); otherwise it is read from the standby. */
  readonly publicKey?: string;
  readonly signer: HostKeySigner;
  readonly trustedSignerPublicKeys?: readonly string[];
  readonly nowMs?: number;
}): DistributeStandbyHostKeyResult {
  const nowMs = input.nowMs ?? Date.now();
  return distributeStandbyHostKey({
    standbyHost: input.standbyHost,
    hostAliases: input.hostAliases,
    generation: input.generation,
    servers: input.servers,
    signer: input.signer,
    trustedSignerPublicKeys: input.trustedSignerPublicKeys,
    nowMs,
    readStandbyHostKey(host) {
      if (input.publicKey) return input.publicKey;
      const r = input.run(host, remoteReadHostKeyScript);
      if (r.status !== 0) {
        throw new Error(r.stderr.trim() || r.stdout.trim() || `exit=${r.status}`);
      }
      return r.stdout.trim();
    },
    installOnServers(servers, bundle, trustedSigners) {
      const payload = JSON.stringify({ bundle, trustedSigners, nowMs });
      if (input.sendToMany) return input.sendToMany(servers, remoteInstallScript, payload, hostKeySendPolicy());
      return new Map(servers.map((server) => {
        const r = input.run(server, remoteInstallScript, payload);
        return [server, r.status === 0 ? { ok: true } : { ok: false, detail: r.stderr.trim() || r.stdout.trim() || `exit=${r.status}` }];
      }));
    },
  });
}
