import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { acquireLockSync, withFileLockSync } from '../../../storage/file-lock.js';
import { elanousConfigDir, userConfigPath } from '../paths.js';
import { parseCredentialSlotId } from './cred-slot-schema.js';

export const CODEX_CREDENTIAL_SLOT = 'cred:codex-login';
/** RELEASE-HUMAN-PROOF-TRUST-ROOT (대표 11-28) — the release approval signing key: one owner host, never mirrored. */
export const RELEASE_APPROVAL_SIGNER_SLOT = 'release-approval-signer';
const NO_MIRROR_SLOTS: ReadonlySet<string> = new Set([RELEASE_APPROVAL_SIGNER_SLOT]);
/** @deprecated Legacy compatibility label only. Ownership is resolved from the setting or lease. */
export const CODEX_CREDENTIAL_OWNER_HOST = 'mbp';

export interface CredentialOwnerMirror {
  readonly host: string;
  readonly mode: 'access-only';
  readonly recordedAt: string;
}
export interface CredentialOwnerRecord {
  readonly slot: string;
  readonly ownerHost: string;
  readonly mirrors: readonly CredentialOwnerMirror[];
  /** GUARDIAN-DELEGATED-SIGNER (0.4.4 대표 12-02): absent/'host' = the 대표 TTY-gated host owns it (unchanged default).
   * 'guardian' = a person delegated trust to GUARDIAN once; ownership (ownerHost) may then move non-interactively
   * (`registerGuardianCredentialOwner`) so hq-move can re-key the signer on the new host with no human in the loop. */
  readonly ownerKind?: 'host' | 'guardian';
}
interface OwnerLedger { readonly version: 1; readonly slots: CredentialOwnerRecord[] }

export function normalizeCredentialHost(value: string): string {
  const host = value.trim().replace(/\.local$/i, '').toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/.test(host)) throw new Error('CREDENTIAL_OWNER_HOST_INVALID');
  return host;
}

function assertSlot(slot: string): void {
  if (slot !== CODEX_CREDENTIAL_SLOT && !NO_MIRROR_SLOTS.has(slot) && !parseCredentialSlotId(slot)) throw new Error('CREDENTIAL_OWNER_SLOT_INVALID');
}

export function credentialOwnerLedgerPath(root = elanousConfigDir()): string {
  return join(root, 'credential-owner-ledger.json');
}

function readLedger(path: string): OwnerLedger {
  let rawText: string;
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('CREDENTIAL_OWNER_LEDGER_UNREADABLE');
    rawText = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { version: 1, slots: [] };
    if (error instanceof Error && error.message === 'CREDENTIAL_OWNER_LEDGER_UNREADABLE') throw error;
    throw new Error('CREDENTIAL_OWNER_LEDGER_UNREADABLE');
  }
  let parsed: unknown;
  try { parsed = JSON.parse(rawText); }
  catch { throw new Error('CREDENTIAL_OWNER_LEDGER_CORRUPT'); }
  const ledger = parsed as Partial<OwnerLedger>;
  if (ledger?.version !== 1 || !Array.isArray(ledger.slots)) throw new Error('CREDENTIAL_OWNER_LEDGER_CORRUPT');
  const slots = ledger.slots.map((row) => {
    if (!row || typeof row.slot !== 'string' || typeof row.ownerHost !== 'string' || !Array.isArray(row.mirrors))
      throw new Error('CREDENTIAL_OWNER_LEDGER_CORRUPT');
    assertSlot(row.slot);
    const ownerHost = normalizeCredentialHost(row.ownerHost);
    const mirrors = row.mirrors.map((mirror) => {
      if (!mirror || typeof mirror.host !== 'string' || mirror.mode !== 'access-only'
        || typeof mirror.recordedAt !== 'string' || !Number.isFinite(Date.parse(mirror.recordedAt)))
        throw new Error('CREDENTIAL_OWNER_LEDGER_CORRUPT');
      return { host: normalizeCredentialHost(mirror.host), mode: 'access-only' as const, recordedAt: mirror.recordedAt };
    });
    if (new Set(mirrors.map((mirror) => mirror.host)).size !== mirrors.length || mirrors.some((mirror) => mirror.host === ownerHost)
      || (NO_MIRROR_SLOTS.has(row.slot) && mirrors.length))
      throw new Error('CREDENTIAL_OWNER_LEDGER_CORRUPT');
    if (row.ownerKind !== undefined && row.ownerKind !== 'host' && row.ownerKind !== 'guardian')
      throw new Error('CREDENTIAL_OWNER_LEDGER_CORRUPT');
    return { slot: row.slot, ownerHost, mirrors, ...(row.ownerKind === 'guardian' ? { ownerKind: 'guardian' as const } : {}) };
  });
  if (new Set(slots.map((row) => row.slot)).size !== slots.length) throw new Error('CREDENTIAL_OWNER_LEDGER_CORRUPT');
  return { version: 1, slots };
}

function copyRecord(row: CredentialOwnerRecord): CredentialOwnerRecord {
  return { slot: row.slot, ownerHost: row.ownerHost, mirrors: row.mirrors.map((mirror) => ({ ...mirror })),
    ...(row.ownerKind === 'guardian' ? { ownerKind: 'guardian' as const } : {}) };
}

/** Value-free slot ownership inventory. This never reads a credential backend or serializes a token. */
export function readCredentialOwner(slot: string, path = credentialOwnerLedgerPath()): CredentialOwnerRecord | undefined {
  assertSlot(slot);
  const row = readLedger(path).slots.find((entry) => entry.slot === slot);
  return row ? copyRecord(row) : undefined;
}

/** This release reads the configured fleet owner; the shared resource lease is a follow-up. */
export function resolveCodexCredentialOwnerHost(
  config: { readonly llm?: { readonly codexTokenOwnerHost?: string } },
): string | undefined {
  const configured = config.llm?.codexTokenOwnerHost?.trim();
  return configured ? normalizeCredentialHost(configured) : undefined;
}

/** Move the configured Codex refresh owner under the HQ lease fence and an expected-owner CAS. */
export async function transferCodexCredentialOwner(input: {
  readonly newOwner: string;
  readonly expectedOwner: string;
  readonly configPath?: string;
  readonly hqLeaseHeld?: () => boolean;
}): Promise<{ previousOwner: string; ownerHost: string }> {
  const newOwner = normalizeCredentialHost(input.newOwner);
  const normalizedExpectedOwner = normalizeCredentialHost(input.expectedOwner);
  if (newOwner === normalizedExpectedOwner) throw new Error('CREDENTIAL_OWNER_TRANSFER_NOOP');
  const hq = input.hqLeaseHeld ? undefined : await import('../../../hq/hq.js');
  const hqLeaseHeld = input.hqLeaseHeld ?? (() => hq!.hqFenceDecision('ledger-cli').run);

  const path = input.configPath ?? userConfigPath();
  return withFileLockSync(`${path}.lock`, () => {
    if (!hqLeaseHeld()) throw new Error('CREDENTIAL_OWNER_TRANSFER_HQ_LEASE_REQUIRED');
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(path, 'utf8')); }
    catch { throw new Error('CREDENTIAL_OWNER_TRANSFER_CONFIG_UNREADABLE'); }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('CREDENTIAL_OWNER_TRANSFER_CONFIG_INVALID');
    const config = raw as Record<string, unknown>;
    const llm = config.llm;
    if (!llm || typeof llm !== 'object' || Array.isArray(llm)) throw new Error('CREDENTIAL_OWNER_TRANSFER_OWNER_UNSET');
    const llmConfig = llm as Record<string, unknown>;
    const currentOwner = typeof llmConfig.codexTokenOwnerHost === 'string' ? llmConfig.codexTokenOwnerHost : undefined;
    if (!currentOwner) throw new Error('CREDENTIAL_OWNER_TRANSFER_OWNER_UNSET');
    normalizeCredentialHost(currentOwner);
    if (currentOwner !== input.expectedOwner) throw new Error(`CREDENTIAL_OWNER_TRANSFER_EXPECTED_OWNER_MISMATCH: expected=${input.expectedOwner} observed=${currentOwner}`);

    llmConfig.codexTokenOwnerHost = input.newOwner;
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
      chmodSync(temporary, 0o600);
      const fd = openSync(temporary, 'r');
      try { fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, path);
      const dirFd = openSync(dirname(path), 'r');
      try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    return { previousOwner: currentOwner, ownerHost: input.newOwner };
  });
}

/** Called only after a mirror install succeeds; this local file records the latest push receipt, not authority. */
export function recordCredentialMirror(input: {
  readonly slot: string;
  readonly ownerHost: string;
  readonly mirrorHost: string;
  readonly recordedAt?: string;
}, path = credentialOwnerLedgerPath()): CredentialOwnerRecord {
  assertSlot(input.slot);
  if (NO_MIRROR_SLOTS.has(input.slot)) throw new Error('CREDENTIAL_OWNER_SLOT_NO_MIRROR');
  const ownerHost = normalizeCredentialHost(input.ownerHost);
  const mirrorHost = normalizeCredentialHost(input.mirrorHost);
  if (ownerHost === mirrorHost) throw new Error('credential owner cannot be a mirror');
  const recordedAt = input.recordedAt ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(recordedAt))) throw new Error('CREDENTIAL_OWNER_TIME_INVALID');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const release = acquireLockSync(`${path}.lock`);
  try {
    const ledger = readLedger(path);
    const rows = ledger.slots.map(copyRecord);
    const index = rows.findIndex((row) => row.slot === input.slot);
    const previous = rows[index];
    if (previous && previous.ownerHost !== ownerHost && input.slot !== CODEX_CREDENTIAL_SLOT)
      throw new Error('credential slot already has another owner host');
    const mirrors = previous && previous.ownerHost !== ownerHost
      ? [] // The owner-source boundary changed; never attribute old-owner mirror receipts to the new source.
      : previous?.mirrors.filter((mirror) => mirror.host !== ownerHost && mirror.host !== mirrorHost) ?? [];
    const next: CredentialOwnerRecord = { slot: input.slot, ownerHost,
      mirrors: [...mirrors, { host: mirrorHost, mode: 'access-only', recordedAt }] };
    if (index < 0) rows.push(next);
    else rows[index] = next;
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, slots: rows }), { flag: 'wx', mode: 0o600 });
      chmodSync(temporary, 0o600);
      const fd = openSync(temporary, 'r');
      try { fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, path);
      const dirFd = openSync(dirname(path), 'r');
      try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    return copyRecord(next);
  } finally { release(); }
}

/** Register a no-mirror slot's single owner (mirrors stay []). Same owner = no-op · another owner = refused. */
export function registerCredentialOwner(input: { readonly slot: string; readonly ownerHost: string }, path = credentialOwnerLedgerPath()): CredentialOwnerRecord {
  assertSlot(input.slot);
  if (!NO_MIRROR_SLOTS.has(input.slot)) throw new Error('CREDENTIAL_OWNER_SLOT_NOT_REGISTRABLE');
  const ownerHost = normalizeCredentialHost(input.ownerHost);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const release = acquireLockSync(`${path}.lock`);
  try {
    const rows = readLedger(path).slots.map(copyRecord);
    const previous = rows.find((row) => row.slot === input.slot);
    if (previous) {
      if (previous.ownerHost !== ownerHost) throw new Error('credential slot already has another owner host');
      return copyRecord(previous);
    }
    const next: CredentialOwnerRecord = { slot: input.slot, ownerHost, mirrors: [] };
    rows.push(next);
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify({ version: 1, slots: rows }), { flag: 'wx', mode: 0o600 });
      chmodSync(temporary, 0o600);
      const fd = openSync(temporary, 'r');
      try { fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, path);
    } finally { if (existsSync(temporary)) unlinkSync(temporary); }
    return copyRecord(next);
  } finally { release(); }
}

function writeRows(path: string, rows: readonly CredentialOwnerRecord[]): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ version: 1, slots: rows }), { flag: 'wx', mode: 0o600 });
    chmodSync(temporary, 0o600);
    const fd = openSync(temporary, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, path);
  } finally { if (existsSync(temporary)) unlinkSync(temporary); }
}

/** GUARDIAN-DELEGATED-SIGNER (0.4.4 대표 12-02) one-time 대표 step: the current TTY-gated host owner hands non-interactive
 * rotate rights to GUARDIAN. Refuses unless the caller already holds the slot as that exact ownerHost (same CAS as
 * `registerCredentialOwner`) — a person at that host's terminal is the only one who can start this. Idempotent once done. */
export function delegateCredentialOwnerToGuardian(input: { readonly slot: string; readonly ownerHost: string }, path = credentialOwnerLedgerPath()): CredentialOwnerRecord {
  assertSlot(input.slot);
  if (!NO_MIRROR_SLOTS.has(input.slot)) throw new Error('CREDENTIAL_OWNER_SLOT_NOT_REGISTRABLE');
  const ownerHost = normalizeCredentialHost(input.ownerHost);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const release = acquireLockSync(`${path}.lock`);
  try {
    const rows = readLedger(path).slots.map(copyRecord);
    const index = rows.findIndex((row) => row.slot === input.slot);
    const previous = rows[index];
    if (!previous) throw new Error('CREDENTIAL_OWNER_SLOT_UNREGISTERED');
    if (previous.ownerHost !== ownerHost) throw new Error('credential slot already has another owner host');
    if (previous.ownerKind === 'guardian') return copyRecord(previous);
    const next: CredentialOwnerRecord = { slot: input.slot, ownerHost, mirrors: [], ownerKind: 'guardian' };
    rows[index] = next;
    writeRows(path, rows);
    return copyRecord(next);
  } finally { release(); }
}

/** GUARDIAN-DELEGATED-SIGNER: move a guardian-delegated slot's owner host with no person in the loop — hq-move calls
 * this to re-key the signer on the new HQ host. Refuses unless `delegateCredentialOwnerToGuardian` already ran once
 * (a host-owned slot still needs `registerCredentialOwner`'s same-owner CAS, i.e. a person via `rotateApprovalSigner`). */
export function registerGuardianCredentialOwner(input: { readonly slot: string; readonly ownerHost: string }, path = credentialOwnerLedgerPath()): CredentialOwnerRecord {
  assertSlot(input.slot);
  if (!NO_MIRROR_SLOTS.has(input.slot)) throw new Error('CREDENTIAL_OWNER_SLOT_NOT_REGISTRABLE');
  const ownerHost = normalizeCredentialHost(input.ownerHost);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const release = acquireLockSync(`${path}.lock`);
  try {
    const rows = readLedger(path).slots.map(copyRecord);
    const index = rows.findIndex((row) => row.slot === input.slot);
    const previous = rows[index];
    if (!previous || previous.ownerKind !== 'guardian') throw new Error('CREDENTIAL_OWNER_NOT_GUARDIAN_DELEGATED');
    if (previous.ownerHost === ownerHost) return copyRecord(previous);
    const next: CredentialOwnerRecord = { slot: input.slot, ownerHost, mirrors: [], ownerKind: 'guardian' };
    rows[index] = next;
    writeRows(path, rows);
    return copyRecord(next);
  } finally { release(); }
}
