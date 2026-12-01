import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { routeElsHook, signHook } from '../els/webhook-in.js';
import { dispatchHookInGraphTrigger } from './graph-events.js';
import { listGraphRuns } from './runner.js';
import { createPluginGraphHookResolver } from './plugin-graph-entry.js';

test('HOOK-IN plugin graph registry SELECT failure fails closed with 503 and starts zero runs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'webhook-registry-failure-'));
  const stateDir = join(root, 'els');
  const file = join(root, 'graph.yaml');
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(
    file,
    [
      'graph_id: fixture',
      'version: 1',
      'entry_node: done',
      'terminal_nodes: [done]',
      'loop:',
      '  trigger:',
      '    events: [hook.in]',
      'triggers:',
      '  hook_in:',
      '    hook: fixture-hook',
      '    secret_ref: fixture.secret',
      '    danger: read',
      'nodes:',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      'edges: []',
      '',
    ].join('\n'),
  );
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'fixture.secret'), 'hook-secret-value\n');

  const query = Database.prototype.query;
  let reads = 0;
  try {
    (Database.prototype as any).query = function (sql: string, ...args: unknown[]) {
      if (/SELECT graph_id AS graphId/.test(sql) && /FROM graph_trigger_dispatch_leases/.test(sql)) {
        reads++;
        throw new Error('private-injected-error');
      }
      return (query as any).call(this, sql, ...args);
    };
    const nowMs = 1_760_000_000_000; // 출처: deterministic test epoch for ±5m window check.
    const timestamp = String(Math.floor(nowMs / 1000));
    const nonce = 'nonce-regfail-0001';
    const body = '{"item":"ok"}';
    const response = await routeElsHook(
      {
        stateDir,
        execute: async () => ({ exitCode: 0, message: 'unused' }),
        nonces: new Map(),
        now: () => nowMs,
        resolvePluginHook: createPluginGraphHookResolver([file]),
        dispatchHookInGraphTrigger: (envelope) =>
          dispatchHookInGraphTrigger(envelope, { registryRoot: root, stateRoot: root, runRoot: root }),
      },
      {
        name: 'fixture-hook',
        body,
        timestamp,
        nonce,
        signature: signHook('hook-secret-value', 'fixture-hook', timestamp, nonce, body),
        source: '127.0.0.1',
      },
    );
    expect(response.status).toBe(503);
    expect(response.body).not.toContain('private-injected-error');
    expect(reads).toBe(1);
    expect(listGraphRuns(root).runs).toHaveLength(0);
  } finally {
    (Database.prototype as any).query = query;
    rmSync(root, { recursive: true, force: true });
  }
});
