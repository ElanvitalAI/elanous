import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bodyAdapterDispatch } from './body-adapter-dispatch.js';

test('HETERO-M2-BODY-ADAPTER-2 dispatches every supported body from a graph node', async () => {
  const root = mkdtempSync(join(tmpdir(), 'body-adapter-dispatch-'));
  try {
    expect(await bodyAdapterDispatch(root)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
