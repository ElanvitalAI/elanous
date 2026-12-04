// Done when: Both concurrent batch registry initializations survive a transient SQLite writer lock.
// Done when: Both batch workers are registered exactly once in the shared registry after the lock is released.
// Done when: Reopening the migrated registry retains both worker rows.
// The held writer models a migration by another process; batch processes use the real registry store.
import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FLEET-BATCH-REGISTRY-SQLITE-BUSY',
  title: 'Concurrent fleet batches safely initialize the shared worker registry',
  async run(ctx) {
    const dbPath = join(ctx.universeRoot, 'worker-registry.sqlite');
    // WAL plus an uncommitted write gives both processes a deterministic migration lock.
    const lock = new Database(dbPath);
    lock.exec('PRAGMA journal_mode=WAL; CREATE TABLE lock_fixture (id INTEGER); BEGIN IMMEDIATE; INSERT INTO lock_fixture VALUES (1);');
    const modulePath = new URL('../../../nexus/worker-registry/store.ts', import.meta.url).pathname;
    const script = `import { writeFileSync } from 'node:fs';
import { WorkerRegistryStore } from ${JSON.stringify(modulePath)};
const [db, ready, id] = process.argv.slice(1);
writeFileSync(ready, 'ready');
let store;
try { store = new WorkerRegistryStore(db); }
catch (error) { console.error('initialization: ' + String(error)); process.exit(1); }
try { store.registerWorker({ id, kind: 'cli' }); store.close(); }
catch (error) { console.error('registration: ' + String(error)); process.exitCode = 1; }`;
    const children = ['batch-a', 'batch-b'].map((id) => {
      const ready = join(ctx.universeRoot, `${id}.ready`);
      return { id, ready, proc: Bun.spawn([process.execPath, '-e', script, dbPath, ready, id], { stdout: 'pipe', stderr: 'pipe' }) };
    });
    try {
      const deadline = Date.now() + 10000;
      while (!children.every((c) => existsSync(c.ready))) {
        if (Date.now() > deadline) throw new Error('batch processes did not reach registry initialization');
        await Bun.sleep(10);
      }
      await Bun.sleep(300);
      lock.exec('COMMIT');
      const results = await Promise.all(children.map(async ({ id, proc }) => ({ id, code: await proc.exited, error: await new Response(proc.stderr).text() })));
      ctx.recorder.event('batch-registry-initialization', { results });
      const failures = results.filter((r) => r.code !== 0);
      if (failures.some((r) => !r.error.includes('initialization: SQLiteError: database is locked'))) {
        return { ok: false, diff: `unexpected batch failure: ${JSON.stringify(failures)}` };
      }
      if (failures.length > 0) {
        const reason = 'concurrent registry initialization exits on transient SQLite writer lock';
        return { ok: false, reason, diff: `${reason}: ${JSON.stringify(results)}` };
      }
      const store = new WorkerRegistryStore(dbPath);
      const ids = store.listWorkers().map((row) => row.id).sort();
      store.close();
      ctx.recorder.event('shared-registry-workers', { ids });
      if (JSON.stringify(ids) !== JSON.stringify(['batch-a', 'batch-b'])) {
        return { ok: false, diff: `expected exactly batch-a and batch-b, got ${JSON.stringify(ids)}` };
      }
      const reopened = new WorkerRegistryStore(dbPath);
      const persisted = reopened.listWorkers().map((row) => row.id).sort();
      reopened.close();
      ctx.recorder.event('reopened-registry-workers', { ids: persisted });
      if (JSON.stringify(persisted) !== JSON.stringify(['batch-a', 'batch-b'])) {
        return { ok: false, diff: `expected persisted batch-a and batch-b, got ${JSON.stringify(persisted)}` };
      }
      return { ok: true };
    } finally {
      if (lock.inTransaction) lock.exec('ROLLBACK');
      lock.close();
      for (const { proc } of children) { if (proc.exitCode === null) proc.kill(); await proc.exited; }
    }
  },
}];
