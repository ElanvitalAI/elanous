import { join } from 'node:path';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import { mergeStrayMemoryDb, resetStrayMergeAttempts } from '../../../domains/memory-db-path.js';
import { openSurfaceEventsDb, pruneStaleEvents, recordEvent, surfaceEventsDbPath } from '../../../domains/surface-events.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIDE-DB-SIGNALS-MERGE',
  title: 'Merge stray signals once per forwarding key',
  async run(ctx) {
    const previous = getElanousConfigDirOverride();
    const source = getElanousConfigDirOverrideSource();
    const side = join(ctx.universeRoot, 'side.db');
    setElanousConfigDir(ctx.universeRoot, 'flag');
    try {
      const main = openSurfaceEventsDb();
      const stray = openSurfaceEventsDb(side);
      const refs = '{"eventId":"deploy","subscriberId":"ops"}';
      const other = '{"eventId":"deploy","subscriberId":"audit"}';
      try {
        const insert = (db: typeof main, id: string, key: string) => db.run(
          `INSERT INTO signals(id,ts,surface,direction,kind,text,refs)
           VALUES (?, '2026-11-01T00:00:00Z','context:external','outbound','exit','done',?)`, [id, key]);
        insert(main, 'original', refs);
        main.run("INSERT INTO external_delivery_receipts VALUES ('deploy','ops','original')");
        insert(stray, 'duplicate', refs);
        insert(stray, 'independent', other);
        insert(stray, 'unkeyed', 'legacy');
        stray.run("INSERT INTO events(id,ts,surface,direction,kind,text) VALUES ('memory','2026-11-01','cli','inbound','utterance','hello')");
      } finally { stray.close(); main.close(); }

      // Reproduce the old opener's events-only marker on the unchanged side file.
      const old = openSurfaceEventsDb();
      try {
        mergeStrayMemoryDb(old, 'surface_events.db', ['events', 'events_fts'], {
          stray: side, canonical: surfaceEventsDbPath(),
        });
      } finally { old.close(); }
      resetStrayMergeAttempts(name => name === 'surface_events.db' ? side : undefined);
      const db = openSurfaceEventsDb();
      try {
        const ids = db.query('SELECT id FROM signals ORDER BY id').values().flat();
        const memory = db.query('SELECT id FROM events').values().flat();
        pruneStaleEvents(db, { nowExpr: '2026-11-15' });
        const replay = recordEvent(db, {
          surface: 'context:external', direction: 'outbound', kind: 'exit', text: 'retry', refs: other,
        });
        const remaining = db.query('SELECT id FROM signals').values().flat();
        ctx.recorder.event('merged', { ids, memory, replay, remaining });
        if (ids.join() !== 'independent,original,unkeyed' || memory.join() !== 'memory'
            || replay !== 'independent' || remaining.length !== 0) {
          return simWorldFailure(JSON.stringify({ ids, memory, replay, remaining }));
        }
        return { ok: true };
      } finally { db.close(); }
    } finally {
      resetStrayMergeAttempts();
      if (previous) setElanousConfigDir(previous, source);
      else resetElanousConfigDir();
    }
  },
}];
