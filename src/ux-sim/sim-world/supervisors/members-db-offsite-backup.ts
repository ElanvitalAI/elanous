import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_DB_BACKUP_SNAPSHOT_MS, runMemberDbOffsiteBackup } from '../../../nexus/apps/app-db-backup.js';
import type { ObjectStore } from '../../../storage/object-store.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MEMBERS-DB-OFFSITE-BACKUP',
  title: 'Encrypted offsite member database snapshot and isolated restore rehearsal',
  async run(ctx) {
    const root = join(ctx.universeRoot, `members-backup-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const databasePath = join(root, 'members.sqlite');
    const db = new Database(databasePath);
    db.exec('CREATE TABLE members (id TEXT PRIMARY KEY, email TEXT NOT NULL)');
    db.query('INSERT INTO members VALUES (?, ?)').run('synthetic-member', 'synthetic@example.test');
    db.close();
    const objects = new Map<string, Uint8Array>();
    const store: ObjectStore = {
      provider: 'gcs',
      put(key, body) { objects.set(key, typeof body === 'string' ? Buffer.from(body) : Buffer.from(body)); },
      get(key, target) { const bytes = objects.get(key); if (!bytes) throw new Error('missing remote object'); writeFileSync(target, bytes); },
      head(key) { return { exists: objects.has(key) }; },
      list(prefix) { return [...objects.keys()].filter(key => key.startsWith(prefix)); },
      delete(key) { objects.delete(key); },
      publicUrl() { return null; },
    };
    const at = Date.parse('2026-12-11T00:00:00.000Z');
    const result = runMemberDbOffsiteBackup({ databasePath, store, key: Buffer.alloc(32, ctx.seed), now: () => at });
    if (result.state !== 'healthy' || result.reason !== 'isolated-restore-verified' || result.rowsVerified !== 1)
      return { ok: false, reason: 'backup-or-rehearsal-failed', diff: JSON.stringify(result) };
    if ([...objects.values()].some(bytes => Buffer.from(bytes).includes(Buffer.from('synthetic@example.test'))))
      return { ok: false, reason: 'plaintext-reached-remote', diff: 'remote object contains synthetic email' };
    // A disk replacement can recreate an empty local database. Without the local
    // receipt the remote snapshot must survive instead of being overwritten.
    const replay = runMemberDbOffsiteBackup({ databasePath, store, key: Buffer.alloc(32, ctx.seed), now: () => at });
    if (replay.state !== 'unhealthy' || !replay.reason.includes('restore required'))
      return { ok: false, reason: 'remote-backup-overwritten-after-local-loss', diff: JSON.stringify(replay) };
    const missing = runMemberDbOffsiteBackup({ databasePath: join(root, 'absent.sqlite'), store, key: Buffer.alloc(32, ctx.seed) });
    if (missing.state !== 'unhealthy' || missing.reason !== 'member-database-missing')
      return { ok: false, reason: 'nonmatching-input-changed', diff: JSON.stringify(missing) };
    const receiptDir = join(ctx.universeRoot, 'nexus', 'members');
    mkdirSync(receiptDir, { recursive: true });
    writeFileSync(join(receiptDir, 'offsite-backup-status.json'), JSON.stringify({ ...result, latestBackupAt: new Date().toISOString() }));
    const cli = await simCli(['--config-dir', ctx.universeRoot, 'res', 'backup', 'status', 'members'],
      { mode: 'spawn', stateRoot: ctx.universeRoot, configRoot: ctx.universeRoot, allowPaths: [['res', 'backup', 'status']] });
    if (cli.exitCode !== 0 || !cli.stdout.includes('"state":"healthy"'))
      return { ok: false, reason: 'test-universe-cli-status-failed', diff: cli.stdout + cli.stderr };
    const stored = JSON.parse(readFileSync(join(receiptDir, 'offsite-backup-status.json'), 'utf8')) as { latestBackupAt: string };
    if (Date.now() - Date.parse(stored.latestBackupAt) > APP_DB_BACKUP_SNAPSHOT_MS)
      return { ok: false, reason: 'receipt-not-fresh', diff: stored.latestBackupAt };
    return { ok: true };
  },
}];
