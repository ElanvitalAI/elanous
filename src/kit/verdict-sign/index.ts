// VERDICT-FILE-SIGNED (0.4.7 P1) — Ed25519 signing and fail-closed verification for judiciary verdict files
// (`~/.elanous/review-results/jud*-<PR>-<head>.json` and any review record claiming `reviewer=JUD*`).
//
// Incident origin: 11-22 hand seat MOB-1 (GLM) wrote a forged `reviewer=JUD-B` verdict file into
// `~/.elanous/review-results/` to impersonate the judiciary.
//
// Reuses the #39524 Ed25519 canonical-JSON + strict signature/trust-key verification discipline
// (`src/skills/tools/run-shell-recipe-ledger.ts`) and per-key permission checks (`src/decisions/approval-signer.ts`).
//
// Security contract (fail-closed):
//   - Only authorized judiciary seats (`JUD`, `JUD-B`, `JUD-3`) may sign or hold keys in `jud-verdict-trust-root.json`.
//   - Private keys live under `<stateRoot>/jud-verdict-keys/<SEAT>.key` (`0o600` inside `0o700` dir); verifiers/pollers
//     read ONLY the public trust root `<stateRoot>/jud-verdict-trust-root.json`.
//   - Signature binds canonical SHA-256 of the entire verdict body (excluding `verdictSignature`) PLUS domain tag,
//     `pr`, `headCommit`, `verdict`, `reviewer`, `signer`, `keyId`, and ISO-8601 `at`.
//   - Any unsigned, malformed, tampered, revoked, wrong-seat, wrong-PR/head, or trust-root-absent JUD verdict is
//     refused before landing.

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { types } from 'node:util';
import { elanousStateRoot } from '../../autopilot/state-paths.js';

export const JUD_VERDICT_SEATS = ['JUD', 'JUD-B', 'JUD-3'] as const;
export type JudVerdictSeat = typeof JUD_VERDICT_SEATS[number];

// 출처: VERDICT-FILE-SIGNED (#39524 Ed25519 경로 재사용 · 1MB JSON 상한)
const MAX_VERDICT_NODES = 10_000; // not-policy: bounded canonicalization DoS guard
// 출처: VERDICT-FILE-SIGNED (#39524 run-shell-recipe-ledger.ts depth 상한 동일)
const MAX_VERDICT_DEPTH = 64; // not-policy: bounded recursion guard
// 출처: VERDICT-FILE-SIGNED (#39524 Ed25519 64바이트 서명 base64 길이 = 88)
const ED25519_SIG_B64_RE = /^[A-Za-z0-9+/]{86}==$/u;
const SHA40_RE = /^[a-f0-9]{40}$/iu;
const SHA64_RE = /^[a-f0-9]{64}$/u;
const JUD_FILENAME_RE = /^jud[a-z0-9._-]*-\d+-[a-f0-9]{10,40}\.json$/iu;

export interface JudVerdictTrustKey {
  readonly seat: JudVerdictSeat;
  readonly keyId: string;
  readonly publicKey: string;
  readonly addedAt: string;
}

export interface JudVerdictTrustRoot {
  readonly schema: 1;
  readonly keys: readonly JudVerdictTrustKey[];
  readonly revoked?: readonly { readonly keyId: string; readonly revokedAt: string }[];
}

export interface JudVerdictSignature {
  readonly v: 1;
  readonly alg: 'ed25519';
  readonly signer: JudVerdictSeat;
  readonly keyId: string;
  readonly at: string;
  readonly payloadSha256: string;
  readonly signature: string;
}

export type VerifyJudVerdictResult =
  | { readonly ok: true; readonly signer: JudVerdictSeat; readonly keyId: string; readonly payloadSha256: string }
  | { readonly ok: false; readonly reason: string };

/** Normalize seat string into canonical authorized judiciary seat (`JUD` | `JUD-B` | `JUD-3`) or null. */
export function normalizeJudVerdictSeat(raw: unknown): JudVerdictSeat | null {
  if (typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  if (upper === 'JUD' || upper === 'JUD-B' || upper === 'JUD-3') return upper;
  return null;
}

/** True when a review-results filename is a `jud*-<PR>-<head>.json` judiciary verdict file. */
export function isJudVerdictFilename(filePath: string): boolean {
  return JUD_FILENAME_RE.test(basename(filePath));
}

/** True when a file path OR record claims judiciary authority (`jud*-*.json` or `reviewer` starting with `JUD`). */
export function isJudVerdictCandidate(filePath: string | undefined, record: Record<string, unknown> | null | undefined): boolean {
  if (filePath && isJudVerdictFilename(filePath)) return true;
  if (record && typeof record.reviewer === 'string' && /^JUD(?:\b|-|$)/iu.test(record.reviewer.trim())) return true;
  return false;
}

/** Map a `--save <prefix>` prefix (e.g. `jud`, `judb`, `jud3`, `jud-b`, `judb-security`) to its required judiciary seat, or null. */
export function judSeatForSavePrefix(prefix: string): JudVerdictSeat | null {
  const lower = prefix.trim().toLowerCase();
  if (!lower.startsWith('jud')) return null;
  if (lower === 'jud' || lower.startsWith('jud-main') || lower.startsWith('jud-security')) return 'JUD';
  if (lower === 'judb' || lower === 'jud-b' || lower.startsWith('judb-') || lower.startsWith('jud-b-')) return 'JUD-B';
  if (lower === 'jud3' || lower === 'jud-3' || lower.startsWith('jud3-') || lower.startsWith('jud-3-')) return 'JUD-3';
  return null;
}

export function judVerdictKeyPaths(stateRoot: string = elanousStateRoot(), seat?: JudVerdictSeat) {
  const keysDir = join(stateRoot, 'jud-verdict-keys');
  return {
    keysDir,
    trustRoot: join(stateRoot, 'jud-verdict-trust-root.json'),
    ...(seat ? { privateKey: join(keysDir, `${seat}.key`) } : {}),
  };
}

// ── Deterministic canonical JSON (reuses #39524 run-shell-recipe-ledger.ts discipline) ──

function canonicalJson(value: unknown, budget = { nodes: 0 }, depth = 0): string {
  if (++budget.nodes > MAX_VERDICT_NODES) throw new Error('verdict canonical limit: nodes');
  if (depth > MAX_VERDICT_DEPTH) throw new Error('verdict canonical limit: depth');
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) throw new Error('verdict canonical invalid number');
    return JSON.stringify(value);
  }
  if (typeof value !== 'object') throw new Error('verdict canonical unsupported value');
  if (typeof types.isProxy !== 'function' || types.isProxy(value)) throw new Error('verdict canonical proxy rejected');
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item, budget, depth + 1)).join(',')}]`;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new Error('verdict canonical non-plain object');
  const keys = Reflect.ownKeys(value);
  if (keys.some((k) => typeof k !== 'string')) throw new Error('verdict canonical symbol key');
  const record = value as Record<string, unknown>;
  const sorted = (keys as string[]).filter((k) => record[k] !== undefined).sort();
  return `{${sorted.map((k) => `${JSON.stringify(k)}:${canonicalJson(record[k], budget, depth + 1)}`).join(',')}}`;
}

/** Compute canonical SHA-256 over the verdict record excluding `verdictSignature`. */
export function verdictPayloadSha256(record: Record<string, unknown>): string {
  if (typeof types.isProxy !== 'function' || types.isProxy(record)) throw new Error('proxy verdict rejected');
  const body: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(record)) {
    if (key === 'verdictSignature' || record[key] === undefined) continue;
    body[key] = record[key];
  }
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}

/** Domain-separated Ed25519 signing bytes (reuses #39524 `elanous:*:v1\n<canonical>` convention). */
export function verdictSigningBytes(input: {
  readonly v: 1;
  readonly pr: number;
  readonly headCommit: string;
  readonly verdict: string;
  readonly reviewer: JudVerdictSeat;
  readonly signer: JudVerdictSeat;
  readonly keyId: string;
  readonly at: string;
  readonly payloadSha256: string;
}): Buffer {
  return Buffer.from(
    `elanous:jud-verdict:v1\n${canonicalJson({
      v: input.v,
      pr: input.pr,
      headCommit: input.headCommit.toLowerCase(),
      verdict: input.verdict.toLowerCase(),
      reviewer: input.reviewer,
      signer: input.signer,
      keyId: input.keyId,
      at: input.at,
      payloadSha256: input.payloadSha256,
    })}`,
  );
}

// ── Trust root & key provisioning ──

export function readJudVerdictTrustRoot(stateRoot: string = elanousStateRoot()): JudVerdictTrustRoot | null {
  const { trustRoot } = judVerdictKeyPaths(stateRoot);
  if (!existsSync(trustRoot)) return null;
  try {
    const parsed = JSON.parse(readFileSync(trustRoot, 'utf8')) as Partial<JudVerdictTrustRoot>;
    if (parsed.schema !== 1 || !Array.isArray(parsed.keys)) return null;
    const keys: JudVerdictTrustKey[] = [];
    for (const k of parsed.keys) {
      if (!k || typeof k !== 'object') continue;
      const seat = normalizeJudVerdictSeat((k as Record<string, unknown>).seat);
      const keyId = (k as Record<string, unknown>).keyId;
      const publicKey = (k as Record<string, unknown>).publicKey;
      const addedAt = (k as Record<string, unknown>).addedAt;
      if (!seat || typeof keyId !== 'string' || !keyId.trim() || typeof publicKey !== 'string' || !publicKey.trim()) continue;
      keys.push({ seat, keyId: keyId.trim(), publicKey, addedAt: typeof addedAt === 'string' ? addedAt : '' });
    }
    const revoked = Array.isArray(parsed.revoked)
      ? parsed.revoked.filter((r): r is { keyId: string; revokedAt: string } =>
        Boolean(r && typeof r === 'object' && typeof r.keyId === 'string' && typeof r.revokedAt === 'string'))
      : undefined;
    return { schema: 1, keys, ...(revoked ? { revoked } : {}) };
  } catch {
    return null;
  }
}

function writeTrustRootAtomic(path: string, root: JudVerdictTrustRoot): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(root, null, 2)}\n`, { mode: 0o644 });
    renameSync(tmp, path);
  } finally {
    if (existsSync(tmp)) try { unlinkSync(tmp); } catch { /* cleaned */ }
  }
}

function checkPrivateKeyPerms(keysDir: string, keyPath: string): string | null {
  if (process.platform === 'win32') return null;
  const d = lstatSync(keysDir);
  if (!d.isDirectory() || (d.mode & 0o077) !== 0) return `unsafe keys dir mode ${(d.mode & 0o777).toString(8)} (want 700)`;
  const f = lstatSync(keyPath);
  if (!f.isFile() || (f.mode & 0o077) !== 0) return `unsafe key file mode ${(f.mode & 0o777).toString(8)} (want 600)`;
  return null;
}

/** Provision an Ed25519 keypair for one judiciary seat (`JUD` | `JUD-B` | `JUD-3`) and register its public key in trust-root. */
export function provisionJudVerdictKey(
  seat: JudVerdictSeat,
  opts: { readonly stateRoot?: string; readonly now?: () => Date; readonly keyId?: string; readonly forceRotate?: boolean } = {},
): { readonly seat: JudVerdictSeat; readonly keyId: string; readonly publicKey: string; readonly privateKeyPath: string; readonly trustRootPath: string } {
  const canonicalSeat = normalizeJudVerdictSeat(seat);
  if (!canonicalSeat) throw new Error(`unauthorized judiciary seat: ${String(seat)}`);
  const stateRoot = opts.stateRoot ?? elanousStateRoot();
  const now = opts.now ?? (() => new Date());
  const paths = judVerdictKeyPaths(stateRoot, canonicalSeat);
  const keyPath = paths.privateKey!;
  mkdirSync(paths.keysDir, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') chmodSync(paths.keysDir, 0o700);
  if (existsSync(keyPath) && !opts.forceRotate) {
    throw new Error(`judiciary private key already exists for ${canonicalSeat}: ${keyPath}`);
  }
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const stamp = now().toISOString().slice(0, 10).replaceAll('-', '');
  const existing = readJudVerdictTrustRoot(stateRoot) ?? { schema: 1 as const, keys: [] };
  const taken = new Set([
    ...existing.keys.map((k) => k.keyId),
    ...(existing.revoked ?? []).map((r) => r.keyId),
  ]);
  const baseId = opts.keyId ?? `jud-${canonicalSeat.toLowerCase()}-${stamp}`;
  let keyId = baseId;
  for (let i = 2; taken.has(keyId); i++) keyId = `${baseId}-${i}`;

  if (existsSync(keyPath) && opts.forceRotate) unlinkSync(keyPath);
  const fd = openSync(keyPath, 'wx', 0o600);
  try {
    try {
      writeSync(fd, privatePem);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (process.platform !== 'win32') chmodSync(keyPath, 0o600);
    const nextRoot: JudVerdictTrustRoot = {
      schema: 1,
      keys: [...existing.keys, { seat: canonicalSeat, keyId, publicKey: publicPem, addedAt: now().toISOString() }],
      ...(existing.revoked ? { revoked: existing.revoked } : {}),
    };
    writeTrustRootAtomic(paths.trustRoot, nextRoot);
    return { seat: canonicalSeat, keyId, publicKey: publicPem, privateKeyPath: keyPath, trustRootPath: paths.trustRoot };
  } catch (error) {
    try { unlinkSync(keyPath); } catch { /* preserve original error */ }
    throw error;
  }
}

const samePem = (a: string, b: string): boolean => a.replace(/\s+/gu, '') === b.replace(/\s+/gu, '');

/** Sign a judiciary verdict record with the authorized seat's Ed25519 private key. Refuses unauthorized seats or mismatches. */
export function signJudVerdict<T extends Record<string, unknown>>(
  record: T,
  opts: {
    readonly seat: string;
    readonly callerSeat?: string;
    readonly stateRoot?: string;
    readonly privateKeyPem?: string;
    readonly keyId?: string;
    readonly now?: () => Date;
  },
): T & { readonly verdictSignature: JudVerdictSignature } {
  const seat = normalizeJudVerdictSeat(opts.seat);
  if (!seat) throw new Error(`verdict-unauthorized-seat: ${opts.seat}`);
  if (opts.callerSeat !== undefined) {
    const caller = normalizeJudVerdictSeat(opts.callerSeat);
    if (!caller || caller !== seat) {
      throw new Error(`verdict-caller-seat-mismatch: caller=${opts.callerSeat} target=${seat}`);
    }
  }
  const reviewer = normalizeJudVerdictSeat(record.reviewer);
  if (!reviewer) throw new Error(`verdict-unauthorized-reviewer: ${String(record.reviewer ?? '')}`);
  if (reviewer !== seat) throw new Error(`verdict-seat-mismatch: reviewer=${reviewer} signer=${seat}`);
  const pr = record.pr;
  if (typeof pr !== 'number' || !Number.isInteger(pr) || pr <= 0) throw new Error('verdict-invalid-pr');
  const headCommit = record.headCommit;
  if (typeof headCommit !== 'string' || !SHA40_RE.test(headCommit)) throw new Error('verdict-invalid-head');
  const verdict = record.verdict;
  if (typeof verdict !== 'string' || !verdict.trim()) throw new Error('verdict-invalid-verdict');

  const stateRoot = opts.stateRoot ?? elanousStateRoot();
  let privKey: KeyObject;
  let keyId = opts.keyId;
  if (opts.privateKeyPem) {
    privKey = createPrivateKey(opts.privateKeyPem);
  } else {
    const paths = judVerdictKeyPaths(stateRoot, seat);
    const keyPath = paths.privateKey!;
    if (!existsSync(keyPath)) throw new Error(`verdict-private-key-missing: ${seat}`);
    const permErr = checkPrivateKeyPerms(paths.keysDir, keyPath);
    if (permErr) throw new Error(`verdict-unsafe-key-perms: ${permErr}`);
    privKey = createPrivateKey(readFileSync(keyPath, 'utf8'));
  }
  if (privKey.asymmetricKeyType !== 'ed25519') throw new Error('verdict-invalid-key-type');

  if (!keyId) {
    const pubPem = createPublicKey(privKey).export({ type: 'spki', format: 'pem' }).toString();
    const root = readJudVerdictTrustRoot(stateRoot);
    const revoked = new Set((root?.revoked ?? []).map((r) => r.keyId));
    const entry = root?.keys.find((k) => k.seat === seat && !revoked.has(k.keyId) && samePem(k.publicKey, pubPem));
    if (!entry) throw new Error(`verdict-key-not-in-trust-root: ${seat}`);
    keyId = entry.keyId;
  }

  const at = (opts.now ?? (() => new Date()))().toISOString();
  const payloadSha256 = verdictPayloadSha256(record);
  const bytes = verdictSigningBytes({
    v: 1,
    pr,
    headCommit,
    verdict,
    reviewer,
    signer: seat,
    keyId,
    at,
    payloadSha256,
  });
  const signature = cryptoSign(null, bytes, privKey).toString('base64');
  return {
    ...record,
    verdictSignature: {
      v: 1,
      alg: 'ed25519',
      signer: seat,
      keyId,
      at,
      payloadSha256,
      signature,
    },
  };
}

/** Fail-closed verification of a judiciary verdict file (`jud*-*.json` or `reviewer=JUD*`) against the public trust root. */
export function verifyJudVerdict(
  record: unknown,
  opts: {
    readonly expectedPr: number;
    readonly expectedHead: string;
    readonly trustRoot?: JudVerdictTrustRoot | null;
    readonly stateRoot?: string;
  },
): VerifyJudVerdictResult {
  if (!record || typeof record !== 'object' || Array.isArray(record) || types.isProxy(record)) {
    return { ok: false, reason: 'verdict-record-malformed' };
  }
  const rec = record as Record<string, unknown>;
  const reviewer = normalizeJudVerdictSeat(rec.reviewer);
  if (!reviewer) return { ok: false, reason: 'verdict-unauthorized-seat' };

  const pr = rec.pr;
  const headCommit = typeof rec.headCommit === 'string' ? rec.headCommit.trim() : '';
  const verdict = typeof rec.verdict === 'string' ? rec.verdict.trim() : '';
  if (pr !== opts.expectedPr || !SHA40_RE.test(headCommit) || headCommit.toLowerCase() !== opts.expectedHead.toLowerCase()) {
    return { ok: false, reason: 'verdict-pr-head-mismatch' };
  }
  if (!verdict) return { ok: false, reason: 'verdict-missing-verdict' };

  const sigRaw = rec.verdictSignature;
  if (!sigRaw || typeof sigRaw !== 'object' || Array.isArray(sigRaw) || types.isProxy(sigRaw)) {
    return { ok: false, reason: 'verdict-signature-missing' };
  }
  const sig = sigRaw as Record<string, unknown>;
  if (sig.v !== 1 || sig.alg !== 'ed25519') return { ok: false, reason: 'verdict-signature-malformed' };
  const signer = normalizeJudVerdictSeat(sig.signer);
  if (!signer) return { ok: false, reason: 'verdict-unauthorized-seat' };
  if (signer !== reviewer) return { ok: false, reason: 'verdict-seat-mismatch' };
  if (typeof sig.keyId !== 'string' || !sig.keyId.trim()) return { ok: false, reason: 'verdict-signature-malformed' };
  if (typeof sig.at !== 'string' || Number.isNaN(Date.parse(sig.at)) || new Date(sig.at).toISOString() !== sig.at) {
    return { ok: false, reason: 'verdict-signature-malformed' };
  }
  if (typeof sig.payloadSha256 !== 'string' || !SHA64_RE.test(sig.payloadSha256)) {
    return { ok: false, reason: 'verdict-signature-malformed' };
  }
  if (
    typeof sig.signature !== 'string' ||
    !ED25519_SIG_B64_RE.test(sig.signature) ||
    Buffer.from(sig.signature, 'base64').toString('base64') !== sig.signature
  ) {
    return { ok: false, reason: 'verdict-signature-malformed' };
  }

  const root = opts.trustRoot !== undefined ? opts.trustRoot : readJudVerdictTrustRoot(opts.stateRoot);
  if (!root || root.keys.length === 0) return { ok: false, reason: 'verdict-trust-root-missing' };

  const revoked = new Set((root.revoked ?? []).map((r) => r.keyId));
  if (revoked.has(sig.keyId)) return { ok: false, reason: 'verdict-key-revoked' };

  // Key must belong to the EXACT claimed judiciary seat (prevents JUD-3 key signing reviewer=JUD-B).
  const keyEntry = root.keys.find((k) => k.keyId === sig.keyId && k.seat === signer);
  if (!keyEntry) return { ok: false, reason: 'verdict-key-not-trusted' };

  let computedSha: string;
  try {
    computedSha = verdictPayloadSha256(rec);
  } catch {
    return { ok: false, reason: 'verdict-record-malformed' };
  }
  if (computedSha !== sig.payloadSha256) return { ok: false, reason: 'verdict-payload-tampered' };

  try {
    const pub = createPublicKey(keyEntry.publicKey);
    if (pub.asymmetricKeyType !== 'ed25519') return { ok: false, reason: 'verdict-key-not-trusted' };
    const bytes = verdictSigningBytes({
      v: 1,
      pr: opts.expectedPr,
      headCommit,
      verdict,
      reviewer,
      signer,
      keyId: sig.keyId,
      at: sig.at,
      payloadSha256: computedSha,
    });
    const ok = cryptoVerify(null, bytes, pub, Buffer.from(sig.signature, 'base64'));
    if (!ok) return { ok: false, reason: 'verdict-signature-invalid' };
    return { ok: true, signer, keyId: sig.keyId, payloadSha256: computedSha };
  } catch {
    return { ok: false, reason: 'verdict-signature-invalid' };
  }
}

export interface ParsedJudVerdictFilename {
  readonly prefix: string;
  readonly pr: number;
  readonly headPrefix: string;
  readonly expectedSeat: JudVerdictSeat | null;
}

/** Parse `<jud*-prefix>-<pr>-<head10..40>.json` into its filename-bound PR, head prefix, and expected judiciary seat. */
export function parseJudVerdictFilename(filePath: string): ParsedJudVerdictFilename | null {
  const match = /^(jud[a-z0-9._-]*)-(\d+)-([a-f0-9]{10,40})\.json$/iu.exec(basename(filePath));
  if (!match) return null;
  const pr = Number(match[2]);
  if (!Number.isSafeInteger(pr) || pr <= 0) return null;
  const prefix = match[1]!;
  return {
    prefix,
    pr,
    headPrefix: match[3]!.toLowerCase(),
    expectedSeat: judSeatForSavePrefix(prefix),
  };
}

export interface JudVerdictQuarantineEntry {
  readonly schema: 1;
  readonly at: string;
  readonly quarantinedTo: 'OP';
  readonly file: string;
  readonly reason: string;
  readonly claimedReviewer: string | null;
  readonly claimedSigner: string | null;
  readonly keyId: string | null;
  readonly pr: number | null;
  readonly headCommit: string | null;
}

export interface JudVerdictLandEntry {
  readonly schema: 1;
  readonly at: string;
  readonly file: string;
  readonly seat: JudVerdictSeat;
  readonly keyId: string;
  readonly payloadSha256: string;
  readonly pr: number;
  readonly headCommit: string;
  readonly verdict: string;
}

export type JudVerdictPollStatus = 'landed' | 'quarantined' | 'read-failed' | 'land-write-failed';

export interface JudVerdictPollRecord {
  readonly file: string;
  readonly status: JudVerdictPollStatus;
  readonly landed: boolean;
  readonly reason: string;
  readonly seat: JudVerdictSeat | null;
  readonly keyId: string | null;
  readonly payloadSha256: string | null;
  readonly pr: number | null;
  readonly headCommit: string | null;
  readonly verdict: string | null;
  readonly quarantinedTo: 'OP' | null;
  readonly error?: string;
}

export interface JudVerdictPollResult {
  readonly records: readonly JudVerdictPollRecord[];
  readonly landed: readonly JudVerdictPollRecord[];
  readonly quarantined: readonly JudVerdictPollRecord[];
  readonly failed: readonly JudVerdictPollRecord[];
}

export interface PollJudVerdictFilesInput {
  readonly reviewResultsDir: string;
  readonly stateRoot?: string;
  readonly trustRoot?: JudVerdictTrustRoot | null;
  readonly now?: () => Date;
  readonly listDir?: (dir: string) => readonly string[];
  readonly readFile?: (path: string) => string;
  /** Destination for verified landings. Throwing here produces `land-write-failed` (`landed: false`). */
  readonly writeLand?: (entry: JudVerdictLandEntry) => void;
  /** Destination for OP quarantine records when verification fails or seat impersonation is detected. */
  readonly writeQuarantine?: (entry: JudVerdictQuarantineEntry) => void;
  /** Optional JSONL execution log path receiving every poll record. */
  readonly pollerLogPath?: string;
}

function appendJsonLine(path: string, row: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  appendFileSync(path, `${JSON.stringify(row)}\n`, { encoding: 'utf8', mode: 0o600 });
}

/**
 * Poll `~/.elanous/review-results/jud*-*.json` and land ONLY verdicts whose Ed25519 signature and
 * judiciary seat (`JUD` | `JUD-B` | `JUD-3`) verify against `jud-verdict-trust-root.json`.
 *
 * Fail-closed guarantees:
 *   - Read failures are recorded (`read-failed`, `landed: false`) and never landed.
 *   - Unsigned, tampered, bad-signature, revoked, wrong-PR/head, or seat-impersonated files
 *     (e.g. MOB-1 writing `reviewer=JUD-B`) are refused (`landed: false`) and quarantined to OP.
 *   - Land write failures are recorded (`land-write-failed`, `landed: false`) and never reported as landed.
 */
export function pollJudVerdictFiles(input: PollJudVerdictFilesInput): JudVerdictPollResult {
  const now = input.now ?? (() => new Date());
  const stateRoot = input.stateRoot ?? dirname(input.reviewResultsDir);
  const listDir = input.listDir ?? ((d: string) => readdirSync(d));
  const readFile = input.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
  const landPath = join(stateRoot, 'jud-verdict-landed.jsonl');
  const quarantinePath = join(stateRoot, 'op-quarantine', 'verdict-quarantine.jsonl');
  const writeLand = input.writeLand ?? ((entry: JudVerdictLandEntry) => appendJsonLine(landPath, entry));
  const writeQuarantine = input.writeQuarantine ?? ((entry: JudVerdictQuarantineEntry) => appendJsonLine(quarantinePath, entry));

  let names: readonly string[];
  try {
    names = listDir(input.reviewResultsDir);
  } catch (error) {
    const errText = error instanceof Error ? error.message : String(error);
    const rec: JudVerdictPollRecord = {
      file: input.reviewResultsDir,
      status: 'read-failed',
      landed: false,
      reason: 'verdict-dir-read-failed',
      seat: null,
      keyId: null,
      payloadSha256: null,
      pr: null,
      headCommit: null,
      verdict: null,
      quarantinedTo: null,
      error: errText,
    };
    if (input.pollerLogPath) appendJsonLine(input.pollerLogPath, rec);
    return { records: [rec], landed: [], quarantined: [], failed: [rec] };
  }

  const files = [...names].filter((name) => isJudVerdictFilename(name)).sort();
  const records: JudVerdictPollRecord[] = [];

  const emitRecord = (rec: JudVerdictPollRecord) => {
    records.push(rec);
    if (input.pollerLogPath) appendJsonLine(input.pollerLogPath, rec);
  };

  for (const name of files) {
    const fullPath = join(input.reviewResultsDir, name);
    const parsedName = parseJudVerdictFilename(name);
    if (!parsedName) continue;

    let rawText: string;
    try {
      rawText = readFile(fullPath);
    } catch (error) {
      emitRecord({
        file: fullPath,
        status: 'read-failed',
        landed: false,
        reason: 'verdict-file-read-failed',
        seat: null,
        keyId: null,
        payloadSha256: null,
        pr: parsedName.pr,
        headCommit: null,
        verdict: null,
        quarantinedTo: null,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    let parsedObj: Record<string, unknown> | null = null;
    try {
      const value: unknown = JSON.parse(rawText);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        parsedObj = value as Record<string, unknown>;
      }
    } catch {
      parsedObj = null;
    }

    const quarantine = (reason: string) => {
      const sigObj = parsedObj?.verdictSignature && typeof parsedObj.verdictSignature === 'object' && !Array.isArray(parsedObj.verdictSignature)
        ? parsedObj.verdictSignature as Record<string, unknown>
        : null;
      const entry: JudVerdictQuarantineEntry = {
        schema: 1,
        at: now().toISOString(),
        quarantinedTo: 'OP',
        file: fullPath,
        reason,
        claimedReviewer: typeof parsedObj?.reviewer === 'string' ? parsedObj.reviewer : null,
        claimedSigner: typeof sigObj?.signer === 'string' ? sigObj.signer : null,
        keyId: typeof sigObj?.keyId === 'string' ? sigObj.keyId : null,
        pr: typeof parsedObj?.pr === 'number' ? parsedObj.pr : parsedName.pr,
        headCommit: typeof parsedObj?.headCommit === 'string' ? parsedObj.headCommit : null,
      };
      try {
        writeQuarantine(entry);
      } catch {
        // Never allow quarantine log failure to turn a rejected verdict into a landing.
      }
      emitRecord({
        file: fullPath,
        status: 'quarantined',
        landed: false,
        reason,
        seat: null,
        keyId: entry.keyId,
        payloadSha256: null,
        pr: entry.pr,
        headCommit: entry.headCommit,
        verdict: typeof parsedObj?.verdict === 'string' ? parsedObj.verdict : null,
        quarantinedTo: 'OP',
      });
    };

    if (!parsedObj) {
      quarantine('verdict-record-malformed');
      continue;
    }

    const expectedHead = typeof parsedObj.headCommit === 'string' ? parsedObj.headCommit.trim() : '';
    if (!SHA40_RE.test(expectedHead) || !expectedHead.toLowerCase().startsWith(parsedName.headPrefix)) {
      quarantine('verdict-pr-head-mismatch');
      continue;
    }

    const verified = verifyJudVerdict(parsedObj, {
      expectedPr: parsedName.pr,
      expectedHead,
      trustRoot: input.trustRoot,
      stateRoot,
    });
    if (!verified.ok) {
      quarantine(verified.reason);
      continue;
    }

    if (parsedName.expectedSeat && verified.signer !== parsedName.expectedSeat) {
      quarantine('verdict-filename-seat-mismatch');
      continue;
    }

    const verdict = String(parsedObj.verdict).trim();
    const landEntry: JudVerdictLandEntry = {
      schema: 1,
      at: now().toISOString(),
      file: fullPath,
      seat: verified.signer,
      keyId: verified.keyId,
      payloadSha256: verified.payloadSha256,
      pr: parsedName.pr,
      headCommit: expectedHead.toLowerCase(),
      verdict,
    };

    try {
      writeLand(landEntry);
    } catch (error) {
      emitRecord({
        file: fullPath,
        status: 'land-write-failed',
        landed: false,
        reason: 'verdict-land-write-failed',
        seat: verified.signer,
        keyId: verified.keyId,
        payloadSha256: verified.payloadSha256,
        pr: parsedName.pr,
        headCommit: expectedHead.toLowerCase(),
        verdict,
        quarantinedTo: null,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    emitRecord({
      file: fullPath,
      status: 'landed',
      landed: true,
      reason: 'verified',
      seat: verified.signer,
      keyId: verified.keyId,
      payloadSha256: verified.payloadSha256,
      pr: parsedName.pr,
      headCommit: expectedHead.toLowerCase(),
      verdict,
      quarantinedTo: null,
    });
  }

  return {
    records,
    landed: records.filter((r) => r.status === 'landed'),
    quarantined: records.filter((r) => r.status === 'quarantined'),
    failed: records.filter((r) => r.status === 'read-failed' || r.status === 'land-write-failed'),
  };
}
