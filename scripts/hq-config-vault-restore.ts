import { spawnSync } from 'node:child_process';
import { setElanousConfigDir } from '../src/elanous-config-dir.js';
import { restoreHqConfigSlots } from '../src/nexus/config/secrets/file-backend.js';
import { SECRETS_VERSION } from '../src/nexus/config/types.js';

if (import.meta.main) {
  const [archive, identityFile, target] = process.argv.slice(2);
  if (!archive || !identityFile || !target) {
    console.error('usage: bun scripts/hq-config-vault-restore.ts <config-secrets.json.age> <identity-file> <target-config-dir>');
    process.exit(2);
  }

  try {
    const restored = spawnSync('age', ['-d', '-i', identityFile, '--', archive], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (restored.status !== 0) throw new Error('decryption failed');
    try {
      const file = JSON.parse(restored.stdout.toString('utf8'));
      if (file?.version !== SECRETS_VERSION || !file.secrets || typeof file.secrets !== 'object'
        || Array.isArray(file.secrets) || !Object.keys(file.secrets).length) throw new Error('invalid restore set');
      setElanousConfigDir(target);
      restoreHqConfigSlots(file.secrets);
    } finally {
      restored.stdout.fill(0);
    }
  } catch {
    console.error('hq config vault restore failed');
    process.exitCode = 1;
  }
}
