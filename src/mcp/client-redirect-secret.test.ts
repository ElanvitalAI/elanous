import { expect, test } from 'bun:test';
import { McpClient } from './client.js';

test('a stored key never follows a redirect to another address', async () => {
  const asked: Array<string | null> = [];
  const target = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) { asked.push(req.headers.get('authorization')); return Response.json({}); } });
  const keys: Array<string | null> = [];
  const source = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
    keys.push(req.headers.get('authorization'));
    return new Response(null, { status: 307, headers: { location: `http://127.0.0.1:${target.port}/mcp` } });
  } });
  const client = new McpClient({ id: 'redirect-test', url: `http://127.0.0.1:${source.port}/mcp`, resolveBearerToken: async () => 'stored-key', refuseRedirects: true, reconnectBackoffMs: [] });
  try {
    await expect(client.start()).rejects.toThrow('not followed');
    expect(keys[0]).toBe('Bearer stored-key');
    expect(asked).toEqual([]);
  } finally {
    await client.dispose();
    void source.stop(true);
    void target.stop(true);
  }
});
