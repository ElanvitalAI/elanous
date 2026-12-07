import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runConnectorScene } from './mcp-connector-outward.js';

test('ELN-MCP-CONNECTOR-OUTWARD verifies scoped MCP access and the browser overflow boundary', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'mcp-connector-'));
  try {
    const events: unknown[] = [];
    const result = await runConnectorScene({
      universeRoot,
      recorder: { event: (_kind, payload) => { events.push(payload); } },
    });
    expect(result).toEqual({ ok: true });
    expect(events).toContainEqual({ name: 'revocation closes the connector', pass: true });
    expect(events).toContainEqual({ name: 'explicit overflow still observes the daily cap', pass: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
