import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { createWebhookSource } from '../workflow-runtime/triggers/webhook-source.js';
import { listGraphRuns } from './runner.js';
import { handlePluginGraphWebhook } from './plugin-graph-entry.js';

test('webhook registry SELECT failure fails closed and logs without exception text', async () => {
  const root = mkdtempSync(join(tmpdir(), 'webhook-registry-failure-'));
  const file = join(root, 'graph.yaml');
  writeFileSync(file, 'graph_id: fixture\ntriggers:\n  webhook:\n    method: POST\n    path: /hooks/fixture\n    auth: { type: bearer, token: test-secret }\n');
  const query = Database.prototype.query;
  const log = debug.log;
  const logs: unknown[][] = [];
  let reads = 0, dispatches = 0;
  const source = createWebhookSource();
  try {
    (debug as any).log = (...args: unknown[]) => { logs.push(args); };
    (Database.prototype as any).query = function(sql: string, ...args: unknown[]) {
      if (/SELECT graph_id AS graphId/.test(sql) && /FROM graph_trigger_dispatch_leases/.test(sql)) {
        reads++;
        throw new Error('private-injected-error');
      }
      return (query as any).call(this, sql, ...args);
    };
    source.subscribeGraph(file, request => handlePluginGraphWebhook(file, request, undefined, {
      stateRoot: root, dispatch: (async () => { dispatches++; return {} as never; }) as any,
    }));
    await source.start();
    const response = await source.dispatch({ method: 'POST', path: '/hooks/fixture', body: '{}',
      headers: { authorization: 'Bearer test-secret', 'idempotency-key': 'delivery-0001' } });
    expect(response?.status).toBe(500);
    expect(reads).toBe(1);
    expect(dispatches).toBe(0);
    expect(listGraphRuns(root).runs).toHaveLength(0);
    expect(logs.some(x => x[0] === 'graph.entry' && x[1] === 'webhook-registry-failed' && (x[3] as any)?.level === 'error')).toBe(true);
    expect(JSON.stringify(logs)).not.toContain('private-injected-error');
  } finally {
    (Database.prototype as any).query = query;
    (debug as any).log = log;
    await source.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
