import { describe, expect, test } from 'bun:test';
import { parseMcpConfig } from './mcp.js';

describe('MCP OS restrictions', () => {
  test('preserves restrictions for stdio and HTTP and rejects malformed restrictions', () => {
    const result = parseMcpConfig({ servers: [
      { id: 'stdio', command: ['node'], os: ['darwin'] },
      { id: 'http', transport: 'http', url: 'https://example.com/mcp', os: ['linux'] },
      { id: 'bad', command: ['node'], os: 'darwin' },
    ] });
    expect(result?.servers.map(server => [server.id, server.os])).toEqual([
      ['stdio', ['darwin']], ['http', ['linux']],
    ]);
  });
});
