import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { SECRET_REF_PREFIX, SECRETS_VERSION, type SecretsFile } from '../src/nexus/config/types.js';

// This policy is shared with the pre-swap validator. Match whole field names
// after normalizing separators, so routing identifiers such as workspaceKey survive.
export const HQ_CONFIG_SECRET_FIELDS = [
  'bottoken', 'token', 'apikey', 'password', 'passwd', 'pwd', 'secret', 'clientsecret',
  'accesstoken', 'refreshtoken', 'bearertoken', 'privatekey', 'signingkey', 'credential',
  'credentials', 'authorization', 'proxyauthorization', 'cookie', 'setcookie',
] as const;
export const HQ_CONFIG_REDACTION = '<redacted>';
export const HQ_CONFIG_REF_ID_PATTERN = '[a-zA-Z0-9_:.-]+';

function redactConfig(value: unknown, secrets?: Record<string, string>, path = ''): unknown {
  if (Array.isArray(value)) return value.map((entry, i) => redactConfig(entry, secrets, path + '/' + i));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    const normalized = key.toLowerCase().replace(/[_-]/g, '');
    const reference = typeof entry === 'string' && entry.startsWith(SECRET_REF_PREFIX)
      && new RegExp(`^${HQ_CONFIG_REF_ID_PATTERN}$(?![\\s\\S])`).test(entry.slice(SECRET_REF_PREFIX.length));
    const secret = HQ_CONFIG_SECRET_FIELDS.some(field => field === normalized) || normalized === 'tokenref';
    const fieldPath = path + '/' + key.replace(/~/g, '~0').replace(/\//g, '~1');
    if (!secret || reference) return [key, redactConfig(entry, secrets, fieldPath)];
    if (entry === null || entry === '') return [key, entry];
    if (secrets && entry !== HQ_CONFIG_REDACTION) {
      if (typeof entry !== 'string' || !entry.trim() || entry.includes('\0')) {
        throw new Error('hq config secret must be a nonempty string');
      }
      const digest = createHash('sha256').update(fieldPath, 'utf8').digest('hex');
      secrets['cred:hq-config.p_' + digest] = entry;
    }
    return [key, HQ_CONFIG_REDACTION];
  }));
}


export function stageHqRedactedConfig(
  source: string,
  out: string,
  sourceHome = homedir(),
  backup?: { out: string; recipientFile: string },
): void {
  const config: unknown = JSON.parse(readFileSync(source, 'utf8'));
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('expected a config object');
  }
  const secrets: Record<string, string> = {};
  const redacted = redactConfig(config, backup ? secrets : undefined);
  if (backup && Object.keys(secrets).length) {
    const contents: SecretsFile = { version: SECRETS_VERSION, secrets };
    const encrypted = spawnSync('age', ['-R', backup.recipientFile], {
      input: JSON.stringify(contents),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    if (encrypted.status !== 0) throw new Error('hq config vault encryption failed');
    writeFileSync(backup.out, encrypted.stdout, { flag: 'wx', mode: 0o600 });
  }
  writeFileSync(out, JSON.stringify(redacted, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  writeFileSync(out + '.home', JSON.stringify(sourceHome) + '\n', { flag: 'wx', mode: 0o600 });
}

if (import.meta.main) {
  const [source, flag, out, backupFlag, backupOut, recipientFile] = process.argv.slice(2);
  if (!source || flag !== '--out' || !out || (backupFlag && (backupFlag !== '--vault-out' || !backupOut || !recipientFile))) {
    console.error('usage: bun scripts/hq-config-redacted.ts <config.json> --out <file> [--vault-out <encrypted-file> <recipient-file>]');
    process.exit(2);
  }

  try {
    stageHqRedactedConfig(source, out, homedir(),
      backupOut && recipientFile ? { out: backupOut, recipientFile } : undefined);
  } catch {
    // JSON parser errors can contain plaintext from the source.
    console.error('hq config redaction failed');
    process.exitCode = 1;
  }
}
