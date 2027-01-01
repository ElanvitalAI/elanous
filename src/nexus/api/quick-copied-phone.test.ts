import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CopiedThingsService } from '../../quick/copied.js';
import { handleQuickCopied } from './quick-copied.js';

test('phone POST writes a safe link and refuses a secret before the clipboard or history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'copied-phone-'));
  const writes: string[] = [];
  const service = new CopiedThingsService(root, { writeClipboardText: async text => { writes.push(text); return true; } });
  const post = (fromPhone: string) => handleQuickCopied(new Request('http://localhost/v1/quick/copied', { method: 'POST', body: JSON.stringify({ fromPhone }) }), root, service);
  try {
    expect((await post('https://example.test/')).status).toBe(200);
    expect(writes).toEqual(['https://example.test/']);
    expect(service.snapshot().entries[0]?.text).toBe('https://example.test/');
    expect((await post('password=do-not-store')).status).toBe(400);
    expect(writes).toEqual(['https://example.test/']);
    expect(service.snapshot().entries).toHaveLength(1);
  } finally { service.stop(); rmSync(root, { recursive: true, force: true }); }
});

test('clipboard failure does not claim a history entry', async () => {
  const root = mkdtempSync(join(tmpdir(), 'copied-phone-'));
  const service = new CopiedThingsService(root, { writeClipboardText: async () => false });
  try {
    const response = await handleQuickCopied(new Request('http://localhost/v1/quick/copied', { method: 'POST', body: JSON.stringify({ fromPhone: 'hello' }) }), root, service);
    expect(response.status).toBe(503);
    expect(service.snapshot().entries).toHaveLength(0);
  } finally { service.stop(); rmSync(root, { recursive: true, force: true }); }
});
