import { expect, test } from 'bun:test';
import { McpClient } from './client.js';
import { parseMcpConfig } from '../user-config/mcp.js';

test('secret callback supplies HTTP bearer and echoed credential is masked', async () => {
  const secret = 'example-secret-never-log';
  let calls = 0;
  const observed: { authorization: string | null } = { authorization: null };
  const client = new McpClient({ id: 'test', url: 'https://example.test/mcp',
    resolveBearerToken: async () => { calls++; return secret; },
    fetch: async (_url, init) => {
      observed.authorization = new Headers(init?.headers).get('authorization');
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { echo: secret } }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  try {
    const response = await (client as any).httpPost(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), { expectResult: true, expectedId: 1 });
    expect(calls).toBe(1);
    expect(observed.authorization).toBe(`Bearer ${secret}`);
    expect(JSON.stringify(response)).not.toContain(secret);
    expect(JSON.stringify(response)).toContain('[REDACTED]');
  } finally { await client.dispose(); }
});

test('HTTP config preserves a single secret reference and rejects malformed references', () => {
  const parse = (bearerToken: string) => parseMcpConfig({ servers: [{ id: 'remote', transport: 'http', url: 'https://example.test/mcp', bearerToken }] });
  expect((parse('ref:secret:RUNPOD_API_KEY')?.servers[0] as any)?.bearerToken).toBe('ref:secret:RUNPOD_API_KEY');
  expect((parse('plain-token')?.servers[0] as any)?.bearerToken).toBeUndefined();
});
