import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { resolve, sep } from 'node:path';
import { getDefaultLogStore, logsDbPath, _resetDefaultLogStoreForTest } from '../../../mss/logging/log-store.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { startNexusHttpServer } from '../../../nexus/api/http-server.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { fetchActivitySnapshot } from '../../../../apps/pwa/src/components/shell/fetch-activity-snapshot';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TERMINAL-LOG-SCAN-BOUNDED',
  title: 'Progress polling reads only the last 30 minutes with over a million log rows',
  async run(ctx) {
    const previousState = process.env.ELANOUS_STATE_DIR;
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    Reflect.set(process.env, 'NODE_ENV', 'development');
    const originalQuery = Database.prototype.query;
    let server: ReturnType<typeof startNexusHttpServer> | undefined;
    try {
      assert.ok(resolve(logsDbPath()).startsWith(resolve(ctx.universeRoot) + sep), 'refuse to open a store outside the simulated universe');
      const store = getDefaultLogStore();
      assert.ok(store, 'simulated log store unavailable');
      const db = (store as unknown as { db: Database }).db;
      const now = Date.now();
      db.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1000001)
        INSERT INTO logs(ts, ts_ms, level, surface, category, event)
        SELECT ?, ?, 'info', 'nexus', 'self-implement', 'other' FROM n`, [new Date(now - 3_600_000).toISOString(), now - 3_600_000]);
      store.insertBatch([31, 29, 1].map(age => ({ rec: { ts: new Date(now - age * 60_000).toISOString(), category: 'self-implement', event: 'headless.progress-frame' }, surface: 'nexus' })));
      assert.equal(store.count(), 1_000_004);
      let sql = '';
      Database.prototype.query = function (this: Database, text: string) {
        if (this === db && text.startsWith('SELECT * FROM logs ')) sql = text;
        return originalQuery.call(this, text) as never;
      };
      const state = createNexusState({ nexusVersion: 'sim', phase: 'sim' });
      const eventBus = new NexusEventBus();
      state.bus = eventBus;
      const port = simkitPorts()[0];
      assert.ok(port, 'no isolated port was reserved');
      server = startNexusHttpServer({ state, eventBus, registry: new TabRegistry(state), startPort: port, portRange: 1, metaApi: { noAuth: true } });
      let seenPath = '';
      let rows: Array<{ ts: string }> = [];
      const client = { fetchResponse: async (path: string) => {
        if (path !== '/v1/terminals') seenPath = path;
        const response = await fetch(server!.url + path);
        if (path !== '/v1/terminals') {
          assert.equal(response.status, 200);
          rows = (await response.clone().json() as { logs: Array<{ ts: string }> }).logs;
        }
        return response;
      } };
      const start = performance.now();
      for (let i = 0; i < 2; i++) {
        const result = await fetchActivitySnapshot({ client });
        assert.notEqual(result.kind, 'error');
        assert.equal(seenPath, '/v1/logs?event=headless.progress-frame&since=30m&limit=200');
        assert.deepEqual(rows.map(row => row.ts), [new Date(now - 60_000).toISOString(), new Date(now - 29 * 60_000).toISOString()]);
      }
      const elapsedMs = performance.now() - start;
      assert.ok(elapsedMs < 2_000, `two Nexus HTTP polls took ${elapsedMs}ms`);
      assert.match(sql, /ts_ms >= \?/);
      const plan = originalQuery.call(db, `EXPLAIN QUERY PLAN ${sql}`).all('headless.progress-frame', now - 1_800_000, 200) as Array<{ detail: string }>;
      assert.ok(plan.some(row => /SEARCH logs USING INDEX idx_logs_ts \(ts_ms>\?\)/.test(row.detail)), JSON.stringify(plan));
      ctx.recorder.event('terminal-log-poll', { rows: 1_000_004, returned: rows.length, elapsedMs, path: seenPath, plan: plan.map(row => row.detail) });
      return { ok: true };
    } finally {
      server?.stop();
      Database.prototype.query = originalQuery;
      _resetDefaultLogStoreForTest();
      if (previousState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previousState;
      if (previousNodeEnv === undefined) Reflect.deleteProperty(process.env, 'NODE_ENV'); else Reflect.set(process.env, 'NODE_ENV', previousNodeEnv);
    }
  },
}];