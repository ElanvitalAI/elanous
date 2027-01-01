/** What this computer last agreed about with the server, key by key. Neither a name nor a value stands in the file in the clear. */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { privateText, writeBackupPrivate } from './private-file.js';

/** `value` is a mark of the value both sides had, or of «deleted»; `round` is the round its number belongs to. */
export interface SyncEntry {
  readonly number: number; readonly round: string; readonly value: string; readonly name: string;
  /** It went away here together with others and nobody said that it should: a person is asked before it goes away elsewhere. */
  readonly gone?: true;
  /** A value of this computer that waits for a choice, and the number the server had then. Gone from there under a later number: a person chose. */
  readonly offered?: { readonly value: string; readonly number: number; readonly round: string };
}
export interface SyncState {
  readonly version: 1; readonly round: string | null; readonly cursor: number;
  /** Something is not settled, so the next run asks for everything again. */
  readonly pending: boolean; readonly fullAt: string | null; readonly items: Readonly<Record<string, SyncEntry>>;
  /** A sign-in the server already has as a whole, while its parts are still being written here: the next run finishes it. `was` is the mark of the value that stood here before. */
  readonly bringing?: readonly { readonly name: string; readonly number: number; readonly round: string; readonly was: string }[];
}
const MARK = /^[0-9a-f]{64}$/u, whole = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

export const valueMark = (secret: Uint8Array, value: string | undefined): string =>
  createHmac('sha256', secret).update(value === undefined ? 'elanous-vault-deleted@1' : `elanous-vault-value@1\0${value}`, 'utf8').digest('hex');

const nameKey = (secret: Uint8Array) => createHmac('sha256', secret).update('elanous-vault-state-name@1').digest();
export function sealName(secret: Uint8Array, name: string): string {
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', nameKey(secret), nonce);
  return Buffer.concat([nonce, cipher.update(name, 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64');
}
export function openName(secret: Uint8Array, sealed: string): string {
  const bytes = Buffer.from(sealed, 'base64'), decipher = createDecipheriv('aes-256-gcm', nameKey(secret), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8');
}

export const EMPTY: SyncState = { version: 1, round: null, cursor: 0, pending: true, fullAt: null, items: {} };
export function readState(path: string): SyncState {
  if (!existsSync(path)) return EMPTY;
  const raw = JSON.parse(privateText(path)) as SyncState;
  if (raw.version !== 1 || raw.round !== null && typeof raw.round !== 'string' || !whole(raw.cursor) || typeof raw.pending !== 'boolean' || raw.fullAt !== null && typeof raw.fullAt !== 'string'
    || !raw.items || typeof raw.items !== 'object' || !Object.entries(raw.items).every(([mark, row]) => MARK.test(mark) && row && whole(row.number) && typeof row.round === 'string' && MARK.test(row.value) && typeof row.name === 'string' && (row.gone === undefined || row.gone === true)
    && (row.offered === undefined || MARK.test(row.offered.value) && whole(row.offered.number) && typeof row.offered.round === 'string')))
    throw new Error('VAULT_SYNC_STATE_INVALID');
  if (raw.bringing !== undefined && !(Array.isArray(raw.bringing) && raw.bringing.every(row => row && typeof row.name === 'string' && whole(row.number) && typeof row.round === 'string' && MARK.test(row.was)))) throw new Error('VAULT_SYNC_STATE_INVALID');
  return raw;
}
export const writeState = (path: string, state: SyncState, fsync?: (fd: number) => void): void => writeBackupPrivate(path, JSON.stringify(state), fsync);
