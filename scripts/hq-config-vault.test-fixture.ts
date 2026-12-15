import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const missingVaultTools = ['age', 'age-keygen'].filter(tool => !Bun.which(tool)).join(', ');
export const vaultTestSkipReason = missingVaultTools ? ` (missing ${missingVaultTools})` : '';

export function createHqConfigVaultFixture(home: string, source: string) {
  const keyDir = join(source, 'backup-key');
  mkdirSync(keyDir);
  const identity = join(home, 'fixture-identity');
  const generated = spawnSync('age-keygen', ['-o', identity]);
  const recipient = spawnSync('age-keygen', ['-y', identity]);
  if (generated.status !== 0 || recipient.status !== 0) throw new Error('fixture vault identity generation failed');
  writeFileSync(join(keyDir, 'hq-backup.age.pub'), recipient.stdout);

  return {
    backup(env: NodeJS.ProcessEnv) {
      return spawnSync('bash', [join(import.meta.dir, 'hq-survival-backup.sh'), 't1'], { encoding: 'utf8', env });
    },
    restore(archive: string, target: string, env: NodeJS.ProcessEnv) {
      return spawnSync(process.execPath, [join(import.meta.dir, 'hq-config-vault-restore.ts'), archive, identity, target], {
        encoding: 'utf8', env,
      });
    },
  };
}
