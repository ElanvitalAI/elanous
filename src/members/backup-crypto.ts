/** Client half of the member secret backup: the envelope, the keys, encryption and decryption. Only this half ever sees plaintext. */
import { createHash, randomUUID } from 'node:crypto';
import sodium from 'libsodium-wrappers';

export interface EncryptedMemberBackup {
  readonly version: 1;
  readonly id: string;
  readonly generation: number;
  /** Entitlement kind of the encrypted payload; legacy rows predate it and read without one. */
  readonly dataKind: string;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly sealedKey: string;
  readonly recoveryPublicKey: string;
  readonly recipients?: readonly { readonly publicKey: string; readonly sealedKey: string }[];
  readonly sha256: string;
  readonly senderPublicKey: string;
  readonly senderSignature: string;
}

export interface BackupSenderKeyPair {
  readonly publicKey: Uint8Array;
  readonly privateKey: Uint8Array;
}

export const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const COOKIE = '__Host-elanous_member_session';
// Transport safety bound, not the proposed free-tier quota or an entitlement.
export const MAX_BACKUP_WIRE_BYTES = 8 * 1024 * 1024;
export const MAX_REQUEST_BYTES = MAX_BACKUP_WIRE_BYTES;
const AEAD_TAG_BYTES = 16;
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
export const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const aad = (id: string, generation: number) => Buffer.from(`elanous-member-backup-v1:${id}:${generation}`, 'utf8');

function signatureMessage(item: Omit<EncryptedMemberBackup, 'senderSignature'>): Uint8Array {
  const fields: unknown[] = ['elanous-member-backup-v1-signature', item.version, item.id, item.generation,
    item.nonce, item.ciphertext, item.sealedKey, item.recoveryPublicKey, item.sha256, item.senderPublicKey];
  if (item.recipients !== undefined) fields.push(item.recipients);

  return Buffer.from(JSON.stringify(fields), 'utf8');
}

/** Exact JSON/base64 transport ceiling; this is not the proposed free-tier quota. */
export function maxBackupPlaintextBytes(id: string, generation: number): number {
  if (!ID.test(id) || !Number.isSafeInteger(generation) || generation < 1) throw new Error('BACKUP_INVALID');
  const fixed = JSON.stringify({ version: 1, id, generation, dataKind: 'A'.repeat(64), nonce: 'A'.repeat(32),
    ciphertext: '', sealedKey: 'A'.repeat(108), recoveryPublicKey: 'A'.repeat(44), sha256: '0'.repeat(64),
    senderPublicKey: 'A'.repeat(44), senderSignature: 'A'.repeat(88) });
  const availableBase64Bytes = MAX_BACKUP_WIRE_BYTES - Buffer.byteLength(fixed, 'utf8');
  return Math.max(0, 3 * Math.floor(availableBase64Bytes / 4) - AEAD_TAG_BYTES);
}

export function decode(value: unknown, min: number, max: number): Uint8Array {
  if (typeof value !== 'string' || value.length > Math.ceil(max / 3) * 4 + 4
    || value.length % 4 !== 0) throw new Error('BACKUP_INVALID');
  const bytes = new Uint8Array(Buffer.from(value, 'base64'));
  if (bytes.length < min || bytes.length > max || encode(bytes) !== value) throw new Error('BACKUP_INVALID');
  return bytes;
}

export function validate(value: unknown): EncryptedMemberBackup {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('BACKUP_INVALID');
  const item = value as Record<string, unknown>;
  const keys = ['version', 'id', 'generation', 'dataKind', 'nonce', 'ciphertext', 'sealedKey', 'recoveryPublicKey',
    'sha256', 'senderPublicKey', 'senderSignature', 'recipients'];
  // dataKind is required on writes; legacy stored rows predate it, so reads tolerate its absence.
  const itemKeys = Object.keys(item);
  if (keys.filter(key => key !== 'dataKind' && key !== 'recipients').some(key => !(key in item))
    || itemKeys.some(key => !keys.includes(key))
    || item.version !== 1 || typeof item.id !== 'string' || !ID.test(item.id)
    || !Number.isSafeInteger(item.generation) || (item.generation as number) < 1
    || typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error('BACKUP_INVALID');
  if ('dataKind' in item && (typeof item.dataKind !== 'string' || item.dataKind.length === 0
    || item.dataKind.length > 64 || item.dataKind.trim() !== item.dataKind)) throw new Error('BACKUP_INVALID');
  if (item.recipients !== undefined) {
    if (!Array.isArray(item.recipients) || item.recipients.length === 0) throw new Error('BACKUP_INVALID');
    const seen = new Set<string>();
    for (const recipient of item.recipients) {
      if (!recipient || typeof recipient !== 'object' || Object.keys(recipient).length !== 2
        || !('publicKey' in recipient) || !('sealedKey' in recipient)) throw new Error('BACKUP_INVALID');
      decode(recipient.publicKey, 32, 32); decode(recipient.sealedKey, 80, 80);
      if (seen.has(recipient.publicKey) || recipient.publicKey === item.recoveryPublicKey) throw new Error('BACKUP_INVALID');
      seen.add(recipient.publicKey);
    }
  }
  decode(item.nonce, 24, 24);
  const ciphertext = decode(item.ciphertext, 17, MAX_REQUEST_BYTES);
  decode(item.sealedKey, 80, 80); // sealed 32-byte key plus crypto_box_SEALBYTES
  decode(item.recoveryPublicKey, 32, 32);
  decode(item.senderPublicKey, 32, 32);
  decode(item.senderSignature, 64, 64);
  if (digest(ciphertext) !== item.sha256) throw new Error('BACKUP_INVALID');
  return item as unknown as EncryptedMemberBackup;
}

/** Generate the recovery pair on the client; the secret key must be stored out of band. */
export async function createBackupRecoveryKeyPair(): Promise<{ publicKey: Uint8Array; secretKey: Uint8Array }> {
  await sodium.ready;
  const pair = sodium.crypto_box_keypair();
  return { publicKey: pair.publicKey, secretKey: pair.privateKey };
}

/** Distinct sender signing key; caller pins its public half at client registration. */
export async function createBackupSenderKeyPair(): Promise<BackupSenderKeyPair> {
  await sodium.ready;
  const pair = sodium.crypto_sign_keypair();
  return { publicKey: pair.publicKey, privateKey: pair.privateKey };
}

/** Client only: encrypt before any network request. No plaintext or secret key enters the API body. */
export async function encryptMemberBackup(
  plaintext: Uint8Array, recoveryPublicKey: Uint8Array, sender: BackupSenderKeyPair,
  input: { id?: string; generation?: number; dataKind?: string; recipients?: readonly Uint8Array[] } = {},
): Promise<EncryptedMemberBackup> {
  await sodium.ready;
  if (!(plaintext instanceof Uint8Array) || plaintext.length === 0
    || !(recoveryPublicKey instanceof Uint8Array) || recoveryPublicKey.length !== sodium.crypto_box_PUBLICKEYBYTES
    || !(sender?.publicKey instanceof Uint8Array) || sender.publicKey.length !== sodium.crypto_sign_PUBLICKEYBYTES
    || !(sender.privateKey instanceof Uint8Array) || sender.privateKey.length !== sodium.crypto_sign_SECRETKEYBYTES) {
    throw new Error('BACKUP_INVALID');
  }
  const id = input.id ?? randomUUID();
  const generation = input.generation ?? 1;
  // The shipped secret-backup client syncs the 'secrets' kind; other kinds are declared per call.
  const dataKind = input.dataKind ?? 'secrets';
  if (dataKind.length === 0 || dataKind.length > 64 || dataKind.trim() !== dataKind) throw new Error('BACKUP_INVALID');
  if (plaintext.length > maxBackupPlaintextBytes(id, generation)) throw new Error('BACKUP_INVALID');
  const key = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES);
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  try {
    const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext, aad(id, generation), null, nonce, key);
    const sealedKey = sodium.crypto_box_seal(key, recoveryPublicKey);
    const recipients = input.recipients?.map(publicKey => {
      if (!(publicKey instanceof Uint8Array) || publicKey.length !== sodium.crypto_box_PUBLICKEYBYTES) throw new Error('BACKUP_INVALID');
      return { publicKey: encode(publicKey), sealedKey: encode(sodium.crypto_box_seal(key, publicKey)) };
    });
    const unsigned = { ...(recipients?.length ? { recipients } : {}), version: 1 as const, id, generation, dataKind, nonce: encode(nonce), ciphertext: encode(ciphertext),
      sealedKey: encode(sealedKey), recoveryPublicKey: encode(recoveryPublicKey), sha256: digest(ciphertext),
      senderPublicKey: encode(sender.publicKey) };
    validate({ ...unsigned, senderSignature: encode(new Uint8Array(64)) });
    const message = signatureMessage(unsigned);
    const senderSignature = sodium.crypto_sign_detached(message, sender.privateKey);
    if (!sodium.crypto_sign_verify_detached(senderSignature, message, sender.publicKey)) throw new Error('BACKUP_INVALID');
    const envelope = { ...unsigned, senderSignature: encode(senderSignature) };
    if (Buffer.byteLength(JSON.stringify(envelope), 'utf8') > MAX_BACKUP_WIRE_BYTES) throw new Error('BACKUP_INVALID');
    return envelope;
  } finally { sodium.memzero(key); }
}

/** Client only: caller supplies a locally retained generation floor to reject server rollback. */
export async function decryptMemberBackup(
  value: unknown, recovery: { publicKey: Uint8Array; secretKey: Uint8Array },
  expected: { id: string; minGeneration: number; trustedSenderPublicKey: Uint8Array },
): Promise<Uint8Array> {
  await sodium.ready;
  const item = validate(value);
  if (item.id !== expected.id || !Number.isSafeInteger(expected.minGeneration)
    || expected.minGeneration < 1 || item.generation < expected.minGeneration
    || !(recovery.publicKey instanceof Uint8Array) || recovery.publicKey.length !== 32
    || !(recovery.secretKey instanceof Uint8Array) || recovery.secretKey.length !== 32
    || !(expected.trustedSenderPublicKey instanceof Uint8Array)
    || expected.trustedSenderPublicKey.length !== sodium.crypto_sign_PUBLICKEYBYTES
    || encode(expected.trustedSenderPublicKey) !== item.senderPublicKey) throw new Error('BACKUP_RECOVERY_DENIED');
  let key: Uint8Array | undefined;
  try {
    const { senderSignature, ...unsigned } = item;
    if (!sodium.crypto_sign_verify_detached(decode(senderSignature, 64, 64), signatureMessage(unsigned),
      expected.trustedSenderPublicKey)) throw new Error('BACKUP_RECOVERY_DENIED');
    const publicKey = encode(recovery.publicKey);
    const sealedKey = publicKey === item.recoveryPublicKey ? item.sealedKey
      : item.recipients?.find(recipient => recipient.publicKey === publicKey)?.sealedKey;
    if (!sealedKey) throw new Error('BACKUP_RECOVERY_DENIED');
    const opened = sodium.crypto_box_seal_open(decode(sealedKey, 80, 80), recovery.publicKey, recovery.secretKey);
    if (!opened) throw new Error('BACKUP_RECOVERY_DENIED');
    key = opened;
    return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, decode(item.ciphertext, 17, MAX_REQUEST_BYTES),
      aad(item.id, item.generation), decode(item.nonce, 24, 24), key);
  } catch { throw new Error('BACKUP_RECOVERY_DENIED'); }
  finally { if (key) sodium.memzero(key); }
}
