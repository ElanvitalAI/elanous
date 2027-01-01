import sodium from 'libsodium-wrappers';
import { createHmac, createPublicKey, verify as verifySignature } from 'node:crypto';
import vaultSyncPolicy from '../../graphs/policies/vault-sync.yaml';

export type VaultItemKind = 'write' | 'other' | 'carry';
export type VaultItemPlace = 'present' | 'other' | 'earlier';

export interface VaultItem {
  readonly v: 1;
  readonly vault: string;
  readonly mark: string;
  readonly kind: VaultItemKind;
  readonly epoch: string;
  readonly seen: number;
  readonly prior: number | null;
  readonly deleted: boolean;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly sealedKey: string;
  readonly sender: string;
  readonly signature: string;
}

export interface VaultCard {
  readonly vault: string;
  readonly recoverySecret: Uint8Array;
  readonly recoveryPublic: Uint8Array;
  readonly senderPrivate: Uint8Array;
  readonly senderPublic: Uint8Array;
}

export interface VaultEpoch { readonly id: string; readonly at: string; }
export interface VaultComputer { readonly id: string; readonly name: string; }
export interface VaultItemRow { readonly item: VaultItem; readonly number: number; readonly at: string; readonly computer: VaultComputer; }
export interface VaultOtherRow extends VaultItemRow { readonly id: string; }
export interface VaultPullRequest { readonly epoch: string | null; readonly after: number; readonly limit: number; }
export interface VaultPullAnswer {
  readonly epoch: VaultEpoch;
  readonly number: number;
  readonly forgotBefore: number;
  readonly moved: { readonly envelope: number; readonly at: string } | null;
  readonly items: readonly VaultItemRow[];
  readonly others: readonly VaultOtherRow[];
  readonly more: boolean;
}
export interface VaultWriteRequest { readonly item: VaultItem; }
export interface VaultWriteAnswer { readonly epoch: VaultEpoch; readonly number: number; }
/** The parts of one website sign-in: all are saved, or none is. `close`: the waiting values a person decided about. */
export interface VaultSetRequest { readonly entries: readonly { readonly item: VaultItem; readonly close: readonly string[] }[]; }
export interface VaultSetAnswer { readonly epoch: VaultEpoch; readonly saved: readonly { readonly number?: number; readonly id?: string }[]; }
export interface VaultOtherRequest { readonly item: VaultItem; }
export interface VaultOtherAnswer { readonly epoch: VaultEpoch; readonly id: string; }
export interface VaultChooseRequest { readonly item: VaultItem; readonly close: readonly string[]; }
export type VaultChooseAnswer = VaultWriteAnswer;
export interface VaultHistoryRequest { readonly mark?: string; }
export interface VaultHistoryItem {
  readonly id: string;
  readonly mark: string;
  readonly item: VaultItem;
  readonly number: number;
  readonly at: string;
  readonly computer: VaultComputer;
  readonly until: string;
}
export interface VaultHistoryAnswer { readonly epoch: VaultEpoch; readonly earlier: readonly VaultHistoryItem[]; }
export interface VaultWaitRequest { readonly epoch: string; readonly after: number; }
export interface VaultWaitAnswer { readonly number: number; }
export interface VaultMovedRequest { readonly envelope: number; readonly count: number; }
export interface VaultMovedAnswer { readonly ok: true; }

export type VaultDoorErrorCode = 'vault-behind' | 'vault-changed' | 'vault-choose-first' | 'vault-full' | 'vault-too-large'
  | 'vault-envelope-changed' | 'vault-sync-closed' | 'vault-sync-paused' | 'backup-app-update-required';
export interface VaultDoorError {
  readonly error: VaultDoorErrorCode;
  readonly current?: VaultItemRow;
  readonly epoch?: VaultEpoch;
  readonly number?: number;
  readonly limit?: number;
  readonly live?: number;
}

export type SecretSyncState = 'synced' | 'closed' | 'off' | 'signed-out' | 'offline' | 'server-behind' | 'paused' | 'blocked' | 'update';
export interface SecretSyncChoice { readonly id: string; readonly here: boolean; readonly deleted: boolean; readonly computer: VaultComputer; readonly at: string; readonly last4: string;
  /** A website sign-in: the account name on that side. For the screen of the person only; never for a log. */ readonly account?: string; }
export interface SecretSyncAsk { readonly name: string; readonly why: 'both-changed' | 'deleted-there' | 'deleted-here' | 'gone-here' | 'not-on-server'; readonly choices: readonly SecretSyncChoice[]; }
export interface SecretSyncChange { readonly name: string; readonly how: 'sent' | 'received' | 'removed' | 'returned'; }
export interface SecretSyncAnswer {
  readonly state: SecretSyncState;
  readonly reason?: string;
  readonly sent: number;
  readonly received: number;
  readonly removed: number;
  readonly changed: readonly SecretSyncChange[];
  readonly ask: readonly SecretSyncAsk[];
  readonly refused: readonly { readonly name: string; readonly reason: string }[];
  readonly restored: number | null;
}
export interface SecretHistoryEntry { readonly id: string; readonly at: string; readonly computer: VaultComputer; readonly last4: string; readonly until: string; }
export interface SecretHistoryItem { readonly name: string; readonly deleted: boolean; readonly earlier: readonly SecretHistoryEntry[]; }
export interface SecretHistoryAnswer { readonly state: SecretSyncState; readonly items: readonly SecretHistoryItem[]; }
export type SecretChooseAnswer = SecretSyncAnswer;
export type SecretRestoreAnswer = SecretSyncAnswer;

export interface VaultItemPlacement {
  readonly kind: VaultItemPlace;
  readonly number?: number;
  readonly lastKnownNumber?: number;
  readonly round?: string;
  readonly lastRound?: string;
  readonly sameItem?: boolean;
}
export interface VaultItemOrderInput {
  readonly number: number;
  readonly seen: number;
  readonly lastKnownNumber: number;
  readonly round: string;
  readonly lastRound: string;
  readonly sameItem?: boolean;
}
export type VaultItemOrderResult = 'accept' | 'same' | 'refuse';

interface VaultSyncPolicy {
  readonly padding_bytes: number;
  readonly max_ciphertext_bytes: number;
  readonly max_text_bytes: number;
  readonly nonce_bytes: number;
  readonly aead_tag_bytes: number;
  readonly sealed_key_bytes: number;
  readonly sender_bytes: number;
  readonly signature_bytes: number;
  readonly recovery_secret_bytes: number;
  readonly recovery_public_bytes: number;
  readonly sender_secret_bytes: number;
}
const policy = vaultSyncPolicy as VaultSyncPolicy;
const itemKeys = ['v', 'vault', 'mark', 'kind', 'epoch', 'seen', 'prior', 'deleted', 'nonce', 'ciphertext', 'sealedKey', 'sender', 'signature'] as const;
const tag = 'elanous-vault-item@1';
const nameTag = 'elanous-vault-name@1\0';
const text = (value: unknown): value is string => typeof value === 'string';
const safeInteger = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function invalid(): never { throw new Error('VAULT_ITEM_INVALID'); }
function encode(value: Uint8Array): string { return Buffer.from(value).toString('base64'); }
function decode(value: unknown, length: number): Uint8Array {
  if (!text(value) || value.length !== Math.ceil(length / 3) * 4 || value.length % 4 !== 0) invalid();
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length !== length || encode(decoded) !== value) invalid();
  return decoded;
}
function boundedText(value: unknown): value is string {
  return text(value) && value.length > 0 && Buffer.byteLength(value, 'utf8') <= policy.max_text_bytes;
}
function unsignedFields(item: Omit<VaultItem, 'signature'>): unknown[] {
  return [tag, item.v, item.vault, item.mark, item.kind, item.epoch, item.seen, item.prior, item.deleted,
    item.nonce, item.ciphertext, item.sealedKey, item.sender];
}
function associatedData(item: Omit<VaultItem, 'signature'>): Uint8Array {
  const fields = unsignedFields(item);
  fields.splice(10, 1);
  return Buffer.from(JSON.stringify(fields), 'utf8');
}
function signatureMessage(item: Omit<VaultItem, 'signature'>): Uint8Array {
  return Buffer.from(JSON.stringify(unsignedFields(item)), 'utf8');
}
function cardKey(card: VaultCard, name: keyof Omit<VaultCard, 'vault'>): Uint8Array {
  const value = card[name];
  if (!(value instanceof Uint8Array)) throw new Error('VAULT_CARD_INVALID');
  return value;
}

export function vaultNameKey(secret: Uint8Array, vault: string): Buffer {
  return createHmac('sha256', secret).update(`${nameTag}${vault}`, 'utf8').digest();
}
export function vaultNameMark(secret: Uint8Array, vault: string, name: string): string {
  return createHmac('sha256', vaultNameKey(secret, vault)).update(name, 'utf8').digest('hex');
}

export function checkVaultItem(value: unknown): VaultItem {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
    const item = value as Record<string, unknown>;
    if (Object.keys(item).length !== itemKeys.length || itemKeys.some(key => !Object.hasOwn(item, key))) invalid();
    if (item.v !== 1 || !boundedText(item.vault) || !boundedText(item.epoch) || !text(item.mark)
      || !/^[0-9a-f]{64}$/u.test(item.mark) || !['write', 'other', 'carry'].includes(item.kind as string)
      || !safeInteger(item.seen) || (item.prior !== null && !safeInteger(item.prior)) || typeof item.deleted !== 'boolean') invalid();
    if (item.kind === 'carry' ? item.prior === null : item.prior !== null) invalid();
    decode(item.nonce, policy.nonce_bytes);
    if (!text(item.ciphertext) || item.ciphertext.length > Math.ceil(policy.max_ciphertext_bytes / 3) * 4) invalid();
    const ciphertext = Buffer.from(item.ciphertext, 'base64');
    decode(item.ciphertext, ciphertext.length);
    if (ciphertext.length < policy.aead_tag_bytes || ciphertext.length > policy.max_ciphertext_bytes
      || (ciphertext.length - policy.aead_tag_bytes) % policy.padding_bytes !== 0) invalid();
    decode(item.sealedKey, policy.sealed_key_bytes);
    const sender = decode(item.sender, policy.sender_bytes);
    const signature = decode(item.signature, policy.signature_bytes);
    const typed = item as unknown as VaultItem;
    const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(sender)]), format: 'der', type: 'spki' });
    if (!verifySignature(null, signatureMessage(typed), key, signature)) invalid();
    return typed;
  } catch (error) {
    if (error instanceof Error && error.message === 'VAULT_ITEM_INVALID') throw error;
    throw new Error('VAULT_ITEM_INVALID');
  }
}

export async function makeVaultItem(card: VaultCard, input: {
  readonly name: string;
  readonly value?: string;
  readonly kind?: VaultItemKind;
  readonly epoch: string;
  readonly seen: number;
  readonly prior?: number | null;
  readonly deleted?: boolean;
}): Promise<VaultItem> {
  await sodium.ready;
  if (!boundedText(card.vault) || !boundedText(input.name) || !boundedText(input.epoch) || !safeInteger(input.seen)
    || (input.prior !== null && input.prior !== undefined && !safeInteger(input.prior))) throw new Error('VAULT_ITEM_INPUT_INVALID');
  const deleted = input.deleted === true;
  if (deleted ? input.value !== undefined : !text(input.value)) throw new Error('VAULT_ITEM_INPUT_INVALID');
  const kind = input.kind ?? 'write';
  if (kind !== 'write' && kind !== 'other' && kind !== 'carry') throw new Error('VAULT_ITEM_INPUT_INVALID');
  if (kind === 'carry' ? input.prior === undefined || input.prior === null : input.prior !== undefined && input.prior !== null) {
    throw new Error('VAULT_ITEM_INPUT_INVALID');
  }
  const recoverySecret = cardKey(card, 'recoverySecret');
  const recoveryPublic = cardKey(card, 'recoveryPublic');
  const senderPrivate = cardKey(card, 'senderPrivate');
  const senderPublic = cardKey(card, 'senderPublic');
  if (recoverySecret.length !== policy.recovery_secret_bytes || recoveryPublic.length !== policy.recovery_public_bytes
    || senderPrivate.length !== policy.sender_secret_bytes || senderPublic.length !== policy.sender_bytes) {
    throw new Error('VAULT_CARD_INVALID');
  }
  const body = deleted ? { name: input.name } : { name: input.name, value: input.value };
  const json = Buffer.from(JSON.stringify(body), 'utf8');
  const padding = (policy.padding_bytes - (json.length % policy.padding_bytes)) % policy.padding_bytes;
  const plaintext = Buffer.concat([json, Buffer.alloc(padding, 0x20)]);
  const key = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_KEYBYTES);
  const nonce = sodium.randombytes_buf(sodium.crypto_aead_xchacha20poly1305_ietf_NPUBBYTES);
  const sealedKey = sodium.crypto_box_seal(key, recoveryPublic);
  const unsigned = { v: 1 as const, vault: card.vault, mark: vaultNameMark(recoverySecret, card.vault, input.name), kind,
    epoch: input.epoch, seen: input.seen, prior: input.prior ?? null, deleted, nonce: encode(nonce), ciphertext: '',
    sealedKey: encode(sealedKey), sender: encode(senderPublic) };
  try {
    const ciphertext = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(plaintext, associatedData(unsigned), null, nonce, key);
    const complete = { ...unsigned, ciphertext: encode(ciphertext) };
    if (ciphertext.length > policy.max_ciphertext_bytes) throw new Error('VAULT_ITEM_TOO_LARGE');
    const signature = sodium.crypto_sign_detached(signatureMessage(complete), senderPrivate);
    return { ...complete, signature: encode(signature) };
  } finally {
    sodium.memzero(key);
  }
}

export function vaultItemOrder(input: VaultItemOrderInput): VaultItemOrderResult {
  if (!safeInteger(input.number) || !safeInteger(input.seen) || !safeInteger(input.lastKnownNumber)
    || !text(input.round) || !text(input.lastRound)) return 'refuse';
  if (input.sameItem === true) return 'same';
  if (input.round === input.lastRound && (input.number <= input.seen || input.seen < input.lastKnownNumber)) return 'refuse';
  return 'accept';
}
export const checkVaultItemOrder = vaultItemOrder;
export const isVaultItemInOrder = (input: VaultItemOrderInput): boolean => vaultItemOrder(input) !== 'refuse';

export async function openVaultItem(card: VaultCard, item: VaultItem, place: VaultItemPlace | VaultItemPlacement): Promise<{ name: string; value?: string }> {
  await sodium.ready;
  const checked = checkVaultItem(item);
  const placement: VaultItemPlacement = typeof place === 'string' ? { kind: place } : place;
  if (placement.kind === 'other' && checked.kind !== 'other') throw new Error('VAULT_ITEM_PLACE_INVALID');
  if (placement.kind === 'present' && checked.kind === 'other') throw new Error('VAULT_ITEM_PLACE_INVALID');
  if (placement.kind === 'present' && placement.round !== undefined && checked.epoch !== placement.round) throw new Error('VAULT_ITEM_ROUND_INVALID');
  if (placement.number !== undefined && placement.lastKnownNumber !== undefined && placement.round !== undefined && placement.lastRound !== undefined
    && vaultItemOrder({ number: placement.number, seen: checked.seen, lastKnownNumber: placement.lastKnownNumber,
      round: placement.round, lastRound: placement.lastRound, sameItem: placement.sameItem }) === 'refuse') throw new Error('VAULT_ITEM_ORDER_INVALID');
  const sender = cardKey(card, 'senderPublic');
  if (checked.sender !== encode(sender)) throw new Error('VAULT_ITEM_SENDER_INVALID');
  if (checked.vault !== card.vault) throw new Error('VAULT_ITEM_VAULT_INVALID');
  const sealedKey = decode(checked.sealedKey, policy.sealed_key_bytes);
  const recoveryPublic = cardKey(card, 'recoveryPublic');
  const recoverySecret = cardKey(card, 'recoverySecret');
  let key: Uint8Array | null = null;
  try {
    key = sodium.crypto_box_seal_open(sealedKey, recoveryPublic, recoverySecret);
    if (!key) throw new Error('VAULT_ITEM_OPEN_INVALID');
    const cipher = decode(checked.ciphertext, Buffer.from(checked.ciphertext, 'base64').length);
    const plaintext = sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, cipher, associatedData(checked),
      decode(checked.nonce, policy.nonce_bytes), key);
    const body = JSON.parse(Buffer.from(plaintext).toString('utf8').trimEnd()) as Record<string, unknown>;
    const keys = Object.keys(body);
    if (!((checked.deleted && keys.length === 1 && keys[0] === 'name')
      || (!checked.deleted && keys.length === 2 && keys.includes('name') && keys.includes('value')))
      || !boundedText(body.name) || (!checked.deleted && !text(body.value))) throw new Error('VAULT_ITEM_CONTENT_INVALID');
    if (vaultNameMark(recoverySecret, card.vault, body.name) !== checked.mark) throw new Error('VAULT_ITEM_MARK_INVALID');
    if (checked.deleted !== (body.value === undefined)) throw new Error('VAULT_ITEM_DELETION_INVALID');
    return checked.deleted ? { name: body.name } : { name: body.name, value: body.value as string };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('VAULT_ITEM_')) throw error;
    throw new Error('VAULT_ITEM_OPEN_INVALID');
  } finally {
    if (key) sodium.memzero(key);
  }
}
