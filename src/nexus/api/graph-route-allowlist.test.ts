import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWebhookSource } from '../../workflow-runtime/triggers/webhook-source.js';
import { isSelfVerifiedGraphWebhookRequest } from './graph-route-allowlist.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function graphFile(id: string, path: string, auth?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'graph-route-'));
  dirs.push(dir);
  const file = join(dir, 'graph.yaml');
  writeFileSync(file, `graph_id: ${id}\ntriggers:\n  webhook:\n    method: POST\n    path: ${path}\n${auth !== undefined ? `    auth: { type: bearer, token: '${auth}' }\n` : ''}`);
  return file;
}

test('TRIGGER-WEBHOOK-ONE-DOOR: a graph webhook mounts on the router and never bypasses the bearer gate', async () => {
  const source = createWebhookSource();
  source.subscribeGraph(graphFile('secured', '/hooks/secured', 'graph-token'), async () => ({ ok: true, runId: 'graph-run' }));
  await source.start();
  expect(source.isSelfVerifiedGraphRoute('POST', '/hooks/secured')).toBe(false);
  expect(isSelfVerifiedGraphWebhookRequest('POST', '/v1/workflows/webhooks/hooks/secured', {
    isSelfVerifiedGraphWebhookRoute: () => true,
  })).toBe(false);
  expect(isSelfVerifiedGraphWebhookRequest('POST', '/v1/workflows/webhooks/hooks/secured', {
    isSelfVerifiedGraphWebhookRoute: source.isSelfVerifiedGraphRoute,
  })).toBe(false);
  expect((await source.dispatch({ method: 'POST', path: '/hooks/secured', body: '{}', headers: {} }))?.status).toBe(401);
  expect((await source.dispatch({ method: 'POST', path: '/hooks/secured', body: '{}', headers: { authorization: 'Bearer graph-token' } }))?.status).toBe(202);
  await source.stop();
});
