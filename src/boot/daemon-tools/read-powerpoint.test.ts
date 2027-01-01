import { test, expect } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as XLSX from 'xlsx';
import { dispatchRead } from './read.js';

test('protected PowerPoint gets actionable guidance without misclassifying other files', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ppt-read-'));
  const signal = new AbortController().signal;
  try {
    const cfb = XLSX.CFB.utils.cfb_new();
    XLSX.CFB.utils.cfb_add(cfb, 'EncryptionInfo', Buffer.from('info'));
    XLSX.CFB.utils.cfb_add(cfb, 'EncryptedPackage', Buffer.from('contents'));
    writeFileSync(join(cwd, 'locked.pptx'), XLSX.CFB.write(cfb, { type: 'buffer', fileType: 'cfb' }) as Buffer);
    for (let i = 0; i < 2; i++) await expect(dispatchRead({ file_path: 'locked.pptx' }, { cwd, signal })).rejects.toThrow('This PowerPoint deck is password-protected, so its contents cannot be read. Please provide a valid password to the owner or attach an unlocked copy.');
    writeFileSync(join(cwd, 'broken.pptx'), Buffer.from('d0cf11e0a1b11ae10000', 'hex'));
    await expect(dispatchRead({ file_path: 'broken.pptx' }, { cwd, signal })).rejects.toThrow('binary');
    writeFileSync(join(cwd, 'plain.txt'), 'ordinary text');
    expect((await dispatchRead({ file_path: 'plain.txt' }, { cwd, signal })).content).toBe('ordinary text');
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
