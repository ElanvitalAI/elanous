import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { createAppDatabase } from '../../../nexus/apps/app-db.js';
import { APP_DB_BACKUP_SNAPSHOT_MS } from '../../../nexus/apps/app-db-backup.js';
import { parseAppManifest } from '../../../nexus/apps/app-contract.js';
import type { ObjectStore } from '../../../storage/object-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-DATA-VERIFIED-COPIES',
  title: 'Verified daily and on-demand copies survive disk-full failures',
  async run(ctx) {
    const parsed = parseAppManifest(`apiVersion: elanous.app/v0
slug: bookings
title: Bookings
frontend: { kind: static-export }
roles:
  owner: { via: nexus-session }
tables:
  bookings:
    columns:
      id: { type: text, primary: true }
rpc:
  add:
    sql: INSERT INTO bookings (id) VALUES (:id)
    params: { id: { type: text } }
    allow: [owner]
`);
    if (!parsed.ok) return simWorldFailure('valid app manifest', JSON.stringify(parsed.errors));
    const objects = new Map<string, string>();
    let full = false;
    let fullOnRead = false;
    let broken = false;
    let headAtFailedVerification: string | undefined;
    let listedDuringFailedVerification: string[] = [];
    let clock = 1_700_000_000_000;
    const store: ObjectStore = {
      provider: 's3',
      put(key, body) {
        if (full) {
          objects.set(key, 'partial');
          throw new Error('ENOSPC: no space left on device');
        }
        objects.set(key, String(body));
      },
      get(key, destination) {
        if (fullOnRead) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
        const body = objects.get(key);
        if (body === undefined) throw new Error('missing object');
        if (broken && key.includes('/snapshot/')) {
          headAtFailedVerification = objects.get('apps/bookings/db-backups/current.json');
          listedDuringFailedVerification = [...objects.keys()].filter(name => name.startsWith('apps/bookings/db-backups/snapshot/')).sort();
        }
        writeFileSync(destination, broken && key.includes('/snapshot/') ? 'invalid' : body);
      },
      head(key) { return { exists: objects.has(key) }; },
      list(prefix) { return [...objects.keys()].filter(key => key.startsWith(prefix)); },
      delete(key) { objects.delete(key); },
      publicUrl() { return null; },
    };
    const database = createAppDatabase([parsed.manifest], { directory: ctx.universeRoot,
      backup: { store, key: new Uint8Array(32).fill(7), now: () => clock, snapshotEveryMs: 10, schedule: true } });
    const check = (name: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
    };
    try {
      check('daily default interval in milliseconds', APP_DB_BACKUP_SNAPSHOT_MS, 86_400_000);
      check('initial state', database.backupStatus?.('bookings')?.state, 'healthy');
      check('initial snapshot count', [...objects.keys()].filter(key => key.includes('/snapshot/')).length, 1);
      check('first booking', database.rpc('bookings', 'add', { id: '1' }, 'owner'), []);
      check('second booking', database.rpc('bookings', 'add', { id: '2' }, 'owner'), []);
      check('on-demand copy', database.createBackupSnapshot?.('bookings'), true);
      check('on-demand snapshot count', [...objects.keys()].filter(key => key.includes('/snapshot/')).length, 2);
      clock += 10;
      await new Promise(resolve => setTimeout(resolve, 80));
      check('scheduled snapshot count', [...objects.keys()].filter(key => key.includes('/snapshot/')).length, 3);
      const before = [...objects.entries()].sort(([a], [b]) => a.localeCompare(b));
      full = true;
      check('disk-full result', database.createBackupSnapshot?.('bookings'), false);
      check('disk-full error', database.backupStatus?.('bookings')?.lastError, 'ENOSPC: no space left on device');
      check('disk-full existing copies', [...objects.entries()].sort(([a], [b]) => a.localeCompare(b)), before);
      full = false;
      fullOnRead = true;
      check('disk-full verification read result', database.createBackupSnapshot?.('bookings'), false);
      check('disk-full verification read error', database.backupStatus?.('bookings')?.lastError, 'ENOSPC: no space left on device');
      check('disk-full verification read preserves copies', [...objects.entries()].sort(([a], [b]) => a.localeCompare(b)), before);
      fullOnRead = false;
      const previousHead = objects.get('apps/bookings/db-backups/current.json');
      broken = true;
      check('unreadable result', database.createBackupSnapshot?.('bookings'), false);
      check('head before verification finishes', headAtFailedVerification, previousHead);
      check('listed copies before verification finishes', listedDuringFailedVerification, before.map(([key]) => key).filter(key => key.startsWith('apps/bookings/db-backups/snapshot/')).sort());
      check('unreadable existing copies', [...objects.entries()].sort(([a], [b]) => a.localeCompare(b)), before);
      broken = false;
      check('restored row count', database.restoreBackup?.('bookings', join(ctx.universeRoot, 'restored.sqlite')).rowsVerified, 2);
      ctx.recorder.event('verified-copies', { scheduled: 1, onDemand: 1, diskFullPreserved: true });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return simWorldFailure(message, message);
    } finally {
      database.close();
    }
  },
}];
