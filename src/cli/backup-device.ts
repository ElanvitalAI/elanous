/** This computer's own key for a company's vault: the server lets only approved computers open or fill one. */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { DEVICE_AT, DEVICE_ID, DEVICE_SIGNATURE, deviceRequestMessage, KNOWS_DEVICES, RECOVERY_SIGNATURE, OWN_BACKUP_SIGNATURE } from '../members/device-request.js';
import { memberDevicePolicy } from '../members/member-device-policy.js';
import { packageVersion } from '../version/code-revision.js';
import { privateText, writeBackupPrivate } from './private-file.js';

export type BackupAnswer = { ok: boolean; status: number; value: unknown };
export type BackupCall = (path: string, init?: RequestInit, id?: string, key?: BackupKey) => Promise<BackupAnswer>;
/** The signing key of a backup: from this computer's own backup, or typed in from a recovery card. */
export interface BackupKey { readonly secret: string; readonly from: 'own-backup' | 'card' }
type Kept = { version: 1; privateKey: string; deviceId?: string };
const DEVICES = '/v1/members/devices';
const SYSTEMS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };
const errorOf = (answer: BackupAnswer) => (answer.value as { error?: unknown; reason?: unknown } | null) ?? {};

export const deviceFile = (stateDir: string) => join(stateDir, 'secret-backup', 'device.json');
/** The six characters the approving computer shows for this one (company-devices.ts `deviceCheck`). */
const checkOf = (key: KeyObject) => createHash('sha256').update(createPublicKey(key).export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 6).toUpperCase();

function read(path: string): Kept | null {
  if (!existsSync(path)) return null;
  const kept = JSON.parse(privateText(path)) as Partial<Kept> | null;
  if (kept?.version !== 1 || typeof kept.privateKey !== 'string' || (kept.deviceId !== undefined && !/^[a-f0-9-]{36}$/.test(kept.deviceId))) throw new Error('BACKUP_DEVICE_FILE_UNREADABLE');
  return kept as Kept;
}

export function createBackupDevice(input: { call: BackupCall; stateDir: string; now?: () => Date }) {
  const path = deviceFile(input.stateDir);
  const signed = (kept: Kept & { deviceId: string }, route: string, init: RequestInit, key?: BackupKey): RequestInit => {
    const at = (input.now?.() ?? new Date()).toISOString();
    const body = typeof init.body === 'string' ? init.body : '';
    const message = deviceRequestMessage({ deviceId: kept.deviceId, at, method: init.method ?? 'GET', path: route, bodySha256: createHash('sha256').update(body).digest('hex') });
    // The recovery card carries an Ed25519 key as seed + public half; Node wants the seed in its own wrapper.
    const card = key && createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(key.secret, 'base64').subarray(0, 32)]), format: 'der', type: 'pkcs8' });
    return { ...init, headers: { ...(init.headers as Record<string, string> | undefined), [KNOWS_DEVICES]: '1', [DEVICE_ID]: kept.deviceId, [DEVICE_AT]: at,
      [DEVICE_SIGNATURE]: sign(null, message, createPrivateKey(kept.privateKey)).toString('base64url'),
      ...(card ? { [key!.from === 'card' ? RECOVERY_SIGNATURE : OWN_BACKUP_SIGNATURE]: sign(null, message, card).toString('base64url') } : {}) } };
  };
  /** Puts this computer on the account (the same key gives the same number) and remembers its number. */
  const register = async (): Promise<Kept & { deviceId: string }> => {
    let kept = read(path);
    if (!kept) {
      kept = { version: 1, privateKey: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeBackupPrivate(path, JSON.stringify(kept)); // kept before the server hears of it, so a lost answer adds no second computer
    }
    const answer = await input.call(DEVICES, { method: 'POST', headers: { 'content-type': 'application/json', [KNOWS_DEVICES]: '1' }, body: JSON.stringify({
      publicKey: createPublicKey(kept.privateKey).export({ type: 'spki', format: 'pem' }), name: hostname().replace(/\.local$/, '').slice(0, memberDevicePolicy.maxLabelLength) || 'computer',
      platform: SYSTEMS[process.platform] ?? process.platform, appVersion: packageVersion() }) });
    if (!answer.ok) {
      const { reason } = errorOf(answer);
      throw new Error(`BACKUP_DEVICE_REFUSED:${answer.status}${typeof reason === 'string' && /^[a-z0-9-]+$/.test(reason) ? `:${reason}` : ''}`);
    }
    const deviceId = (answer.value as { device?: { deviceId?: unknown } }).device?.deviceId;
    if (typeof deviceId !== 'string' || !/^[a-f0-9-]{36}$/.test(deviceId)) throw new Error('BACKUP_RESPONSE_INVALID');
    if (kept.deviceId !== deviceId) writeBackupPrivate(path, JSON.stringify({ ...kept, deviceId }));
    return { ...kept, deviceId };
  };
  return {
    /** The backup door says when a company vault needs a computer it knows; only then is this one registered and the request signed. */
    call: (async (route, init = {}, id, key) => {
      const plain = { ...init, headers: { ...(init.headers as Record<string, string> | undefined), [KNOWS_DEVICES]: '1' } };
      // The key-by-key sync always asks for a known computer, and it asks often: one that has its number signs at once.
      const known = route.startsWith('/v1/members/vault/') ? read(path) : null;
      const answer = await input.call(route, known?.deviceId ? signed({ ...known, deviceId: known.deviceId }, route, init, key) : plain, id);
      if (answer.status !== 403 || errorOf(answer).error !== 'device-required') return answer;
      return input.call(route, signed(await register(), route, init, key), id);
    }) as BackupCall,
    /** Signed when this computer has a number already; a look never registers it. */
    ask: async (route: string, init: RequestInit = {}): Promise<BackupAnswer> => {
      const kept = read(path);
      return input.call(route, kept?.deviceId ? signed({ ...kept, deviceId: kept.deviceId }, route, init) : { ...init, headers: { ...(init.headers as Record<string, string> | undefined), [KNOWS_DEVICES]: '1' } });
    },
    self: (): { check: string } | null => { const kept = read(path); return kept ? { check: checkOf(createPrivateKey(kept.privateKey)) } : null; },
  };
}
