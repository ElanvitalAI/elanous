import { detectLocale } from '../../../expression/locale.js';
import type { Dpapi } from '../../../platform/dpapi.js';
import type { AsyncDpapi } from '../../../platform/dpapi-node.js';
import { SECRETS_VERSION, type SecretsFile } from '../types.js';

export const DPAPI_FORMAT = 'dpapi:v1';
const DPAPI_PREFIX = `${DPAPI_FORMAT}:`;
export const dpapiMessages = {
  en: {
    fallback: 'Windows DPAPI is unavailable. The file vault will store values in plaintext under the Windows profile ACL.',
    unavailable: 'Cannot decrypt the file vault because Windows DPAPI is unavailable.',
    decrypt: 'Cannot decrypt the file vault with Windows DPAPI. Use the original Windows user and profile, and check that the vault is intact.',
    encrypt: 'Cannot encrypt the file vault with Windows DPAPI.',
  },
  ko: {
    fallback: 'Windows DPAPI를 사용할 수 없습니다. 파일 금고는 Windows 프로필 ACL 아래 평문으로 저장됩니다.',
    unavailable: 'Windows DPAPI를 사용할 수 없어 파일 금고를 열 수 없습니다.',
    decrypt: 'Windows DPAPI로 파일 금고를 열 수 없습니다. 원래 Windows 사용자와 프로필을 사용하고 금고 파일이 손상되지 않았는지 확인하세요.',
    encrypt: 'Windows DPAPI로 파일 금고를 암호화할 수 없습니다.',
  },
};
type DpapiMessage = keyof typeof dpapiMessages.en;
export class SecretFileProtectionError extends Error {
  constructor(key: DpapiMessage, cause: unknown) {
    super(dpapiMessages[detectLocale() === 'ko' ? 'ko' : 'en'][key], { cause });
    this.name = 'SecretFileProtectionError';
  }
}

export function protectBytes(bytes: Uint8Array, adapter: Dpapi): string {
  try {
    return DPAPI_PREFIX + Buffer.from(adapter.protect(bytes)).toString('base64');
  } catch (error) {
    throw new SecretFileProtectionError('encrypt', error);
  }
}

export function serializeSecrets(file: SecretsFile, adapter: Dpapi | undefined): string {
  if (!adapter) return JSON.stringify(file, null, 2);
  const secrets = Object.fromEntries(Object.entries(file.secrets).map(([id, value]) => [
    id, protectBytes(Buffer.from(JSON.stringify(value)), adapter),
  ]));
  return JSON.stringify({ ...file, secrets, protection: DPAPI_FORMAT }, null, 2);
}

export function openSecretEnvelope(value: string, protection: unknown): Uint8Array {
  if (protection !== DPAPI_FORMAT) throw new Error('Unsupported file vault protection format');
  const encoded = value.slice(DPAPI_PREFIX.length);
  const bytes = Buffer.from(encoded, 'base64');
  if (!value.startsWith(DPAPI_PREFIX) || !bytes.length || bytes.toString('base64') !== encoded) {
    throw new Error('Invalid file vault envelope');
  }
  return bytes;
}

export function decodeSecretBytes(bytes: Uint8Array): string {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    throw new Error('Invalid decrypted file vault value');
  }
  if (typeof decoded !== 'string') throw new Error('Invalid decrypted file vault value');
  return decoded;
}

type SecretUnprotector = Pick<Dpapi, 'unprotect'>;
type AsyncSecretUnprotector = Pick<AsyncDpapi, 'unprotect'>;
type Unprotector = SecretUnprotector | AsyncSecretUnprotector;

export function decodeSecrets(secrets: Record<string, string>, protection: unknown, adapter?: SecretUnprotector): Record<string, string>;
export function decodeSecrets(secrets: Record<string, string>, protection: unknown, adapter?: Unprotector): Record<string, string> | Promise<Record<string, string>>;
export function decodeSecrets(secrets: Record<string, string>, protection: unknown, adapter?: Unprotector) {
  if (protection === undefined) return secrets;
  if (!adapter) throw new SecretFileProtectionError('unavailable', new Error('Windows DPAPI is unavailable'));
  if (protection !== DPAPI_FORMAT) throw new SecretFileProtectionError('decrypt', new Error('Unsupported file vault protection format'));

  const entries = Object.entries(secrets);
  const decrypt = (value: string) => {
    const clear = adapter.unprotect(openSecretEnvelope(value, protection));
    return clear instanceof Promise ? clear.then(decodeSecretBytes) : decodeSecretBytes(clear);
  };
  const failed = (error: unknown) => {
    if (error instanceof SecretFileProtectionError) throw error;
    throw new SecretFileProtectionError('decrypt', error);
  };
  const decoded: Array<[string, string]> = [];
  const remaining = entries[Symbol.iterator]();
  try {
    for (const [id, value] of remaining) {
      const clear = decrypt(value);
      if (clear instanceof Promise) {
        return (async () => {
          decoded.push([id, await clear]);
          for (const [nextId, nextValue] of remaining) decoded.push([nextId, await decrypt(nextValue)]);
          return Object.fromEntries(decoded);
        })().catch(failed);
      }
      decoded.push([id, clear]);
    }
    return Object.fromEntries(decoded);
  } catch (error) {
    return failed(error);
  }
}

export function parseSecretsFile(raw: string, path: string, adapter: () => SecretUnprotector | undefined): SecretsFile;
export function parseSecretsFile(raw: string, path: string, adapter: () => AsyncSecretUnprotector | undefined): SecretsFile | Promise<SecretsFile>;
export function parseSecretsFile(raw: string, path: string, adapter: () => Unprotector | undefined) {
  return parseVault(raw, path, adapter);
}

export async function parseSecretRef(raw: string, path: string, ref: string, adapter: () => AsyncSecretUnprotector | undefined) {
  const { secrets } = await parseVault(raw, path, adapter, ref);
  return Object.hasOwn(secrets, ref) ? secrets[ref] : undefined;
}

function parseVault(raw: string, path: string, adapter: () => Unprotector | undefined, ref?: string) {
  let protection: unknown;
  try {
    const parsed = JSON.parse(raw) as Partial<SecretsFile> & { protection?: unknown };
    protection = parsed?.protection;
    if (parsed?.version !== SECRETS_VERSION || !parsed.secrets || typeof parsed.secrets !== 'object'
      || Array.isArray(parsed.secrets) || Object.values(parsed.secrets).some(value => typeof value !== 'string')) {
      throw new Error('invalid secrets file version or contents');
    }
    const receipts = (parsed as Partial<SecretsFile>).credentialRegistrationReceipts;
    if (receipts !== undefined && (!receipts || typeof receipts !== 'object' || Array.isArray(receipts)
      || Object.entries(receipts).some(([id, valueHash]) => !/^[a-f0-9]{64}$/.test(id) || typeof valueHash !== 'string' || !/^[a-f0-9]{64}$/.test(valueHash)))) {
      throw new Error('invalid credential registration receipts');
    }
    const { syncGeneration, secretGenerations } = parsed;
    const validGeneration = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
    if ((syncGeneration !== undefined && !validGeneration(syncGeneration))
      || (secretGenerations !== undefined && (!secretGenerations || typeof secretGenerations !== 'object'
        || Array.isArray(secretGenerations) || !Object.values(secretGenerations).every(validGeneration)))) {
      throw new Error('invalid secret generation metadata');
    }
    const selected = ref === undefined ? parsed.secrets
      : Object.hasOwn(parsed.secrets, ref) ? { [ref]: parsed.secrets[ref] } : undefined;
    const secrets = selected === undefined ? {}
      : decodeSecrets(selected, protection, protection === undefined ? undefined : adapter());
    const withSecrets = (values: SecretsFile['secrets']): SecretsFile => ({
      version: SECRETS_VERSION,
      secrets: values,
      ...(receipts ? { credentialRegistrationReceipts: receipts } : {}),
      ...(syncGeneration !== undefined ? { syncGeneration } : {}),
      ...(secretGenerations ? { secretGenerations } : {}),
    });
    return secrets instanceof Promise ? secrets.then(withSecrets) : withSecrets(secrets);
  } catch (error) {
    if (error instanceof SecretFileProtectionError) throw error;
    if (protection !== undefined) throw new SecretFileProtectionError('decrypt', error);
    throw new Error(`cannot read secrets file at ${path}`, { cause: error });
  }
}
