// The real backup/restore path is exercised in isolation; no production credentials are read.
import { join } from 'node:path';
import { parseAppManifest } from '../../../nexus/apps/app-contract.js';
import { readVaultMeta } from '../../../nexus/config/secrets/vault/meta.js';
import { createFakeAppDbBackupWorld } from '../../fake-app-db-backup-world.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-DB-BACKUP-KEY',
  title: 'Approval, secret custody and encrypted app database backup restore receipts',
  async run(ctx) {
    // A fresh universe has no approved provisioning operation or custody receipts. The
    // metadata index is real; allowedHosts alone would not prove copies exist.
    const vault = readVaultMeta(join(ctx.universeRoot, 'vault'));
    const registered = vault.items.some(item => item.id === 'NEXUS_BACKUP_KEY' && item.generation > 0);
    ctx.recorder.event('custody', { registered, approvalReceipt: false, hqReceipt: false, msb1Receipt: false, mshqReceipt: false });

    const parsed = parseAppManifest('apiVersion: elanous.app/v0\nslug: backup-notes\ntitle: Backup Notes\nfrontend: { kind: static-export }\ntables:\n  notes:\n    columns:\n      id: { type: text, primary: true }\n      title: { type: text }\nroles:\n  owner: { via: nexus-session }\nrpc:\n  add:\n    sql: INSERT INTO notes (id, title) VALUES (:id, :title)\n    params: { id: { type: text }, title: { type: text } }\n    allow: [owner]\n');
    if (!parsed.ok) throw new Error('invalid test manifest');
    const key = new Uint8Array(32).fill  (37);
    const world = createFakeAppDbBackupWorld(parsed.manifest, { root: join(ctx.universeRoot, 'backup'), key });
    let backupOk = false;
    let restoreOk = false;
    try {
      world.database.rpc('backup-notes', 'add', { id: '1', title: 'simulated row' }, 'owner');
      backupOk = world.database.createBackupSnapshot?.('backup-notes') === true
        && world.database.backupStatus?.('backup-notes')?.state === 'healthy'
        && !world.rawArtifacts().join('\n').includes('simulated row');
      world.database.restoreBackup?.('backup-notes', world.targetPath);
      restoreOk = JSON.stringify(world.restoreRows('notes')) === '[{"id":"1","title":"simulated row"}]';
      ctx.recorder.event('backup-restore', { backupOk, restoreOk });
    } finally { world.close(); }

    // No real approved provisioning/custody receipt workflow is invoked on main yet.
    if (!registered) return { ok: false, diff: 'approved key provisioning and three-location custody ledger receipts are missing', reason: 'approved key provisioning and three-location custody ledger receipts are missing' };
    if (!backupOk || !restoreOk) return { ok: false, diff: 'encrypted backup and isolated restore must succeed', reason: 'encrypted backup and isolated restore must succeed' };
    return { ok: true };
  },
}];
