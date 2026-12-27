import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { watchCertificates } from './index.js';

test('unanswered address reports failure and retries instead of marking the read successful', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cert-watch-'));
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('no address');
  const port = address.port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  const messages: string[] = [];
  try {
    const post = (_key: string, _to: string, body: string) => { messages.push(body); return 1; };
    for (let i = 0; i < 2; i++) await watchCertificates(root, [{ host: '127.0.0.1', port, renewal: 'test' }], new Date('2036-01-01T00:00:00Z'), post);
    expect(messages).toHaveLength(2);
    expect(messages.every(m => m.includes('Certificate read failed'))).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
