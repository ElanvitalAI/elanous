import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { registerGraphTriggerDispatchBinding } from '../loops/graph-trigger-dispatch-lease.js';
import { createGraphTriggerHookDevice } from './graph-trigger-hook-device.js';

const graph = [
  'graph_id: trigger-registry-world', 'version: 1', 'entry_node: work', 'terminal_nodes: [done]', 'nodes:',
  "  - { node_id: work, kind: agent, recipe: 'cmd:work', max_visits: 1 }",
  '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
  'edges:', '  - { from: work, to: done }', '',
].join('\n');
const identity = { triggerId: 'e4-webhook', dedupeKey: 'delivery-1', graphId: 'trigger-registry-world' };

test('five simultaneous same-delivery webhooks persist one run and four duplicate bindings', async () => {
  const device = createGraphTriggerHookDevice(graph);
  try {
    const results = await Promise.all(Array.from({ length: 5 }, () => device.deliver('webhook', identity, { deliveryId: 'delivery-1' })));
    expect(results.filter(r => r.registration.created)).toHaveLength(1);
    expect(results.filter(r => !r.registration.created)).toHaveLength(4);
    expect(new Set(results.map(r => r.registration.runId)).size).toBe(1);
    const db = new Database(join(device.stateRoot, 'graph-trigger-registry.db'), { readonly: true });
    try {
      const rows = db.query('SELECT run_id FROM graph_trigger_dispatch_leases WHERE trigger_id = ? AND dedupe_key = ?').all(identity.triggerId, identity.dedupeKey);
      expect(rows).toHaveLength(1);
      console.info(`E4 ledger bindings=${rows.length} created=1 duplicate=4`);
    } finally { db.close(); }
    const files = readdirSync(join(device.stateRoot, 'graph-runs', identity.graphId)).filter(name => name.endsWith('.json'));
    expect(files).toHaveLength(1);
  } finally { device.close(); }
});

test('dedupe ledger write lock failure starts no graph run', async () => {
  const device = createGraphTriggerHookDevice(graph);
  try {
    registerGraphTriggerDispatchBinding({ ...identity, dedupeKey: 'seed' }, { registryRoot: device.stateRoot, stateRoot: device.stateRoot });
    const db = new Database(join(device.stateRoot, 'graph-trigger-registry.db'));
    try {
      db.exec('BEGIN IMMEDIATE');
      await expect(device.deliver('webhook', identity, { deliveryId: 'delivery-1' })).rejects.toThrow();
      expect(existsSync(join(device.stateRoot, 'graph-runs', identity.graphId))).toBe(false);
      db.exec('ROLLBACK');
      const rows = db.query('SELECT run_id FROM graph_trigger_dispatch_leases WHERE trigger_id = ? AND dedupe_key = ?').all(identity.triggerId, identity.dedupeKey);
      expect(rows).toHaveLength(0);
      console.info('E4 lock failure: delivery bindings=0 graph runs=0');
    } finally { if (db.inTransaction) db.exec('ROLLBACK'); db.close(); }
  } finally { device.close(); }
}, 15000);
