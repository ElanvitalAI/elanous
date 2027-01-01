import { expect, test } from 'bun:test';
import * as XLSX from 'xlsx';
import { extractPptxBytes } from './extractors-pptx';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPowerPoint } from './extractors-pptx.js';
import { dispatchRead as daemonRead } from './boot/daemon-tools/read.js';
import { dispatchRead as skillRead } from './skills/tools/read.js';
test('rejects corrupt archive checksums and expanded bombs', () => {
  const archive = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(archive, 'huge', Buffer.alloc(21 * 1024 * 1024));
  const bomb = XLSX.CFB.write(archive, { type: 'buffer', fileType: 'zip', compression: true }) as Buffer;
  expect(() => extractPptxBytes(bomb)).toThrow('expanded size limit');
  const small = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(small, 'x', Buffer.from('hello'));
  const corrupt = XLSX.CFB.write(small, { type: 'buffer', fileType: 'zip' }) as Buffer;
  const at = corrupt.indexOf(Buffer.from('hello'));
  // source: #63616 — the archive payload must occur after the ZIP header.
  expect(at).toBeGreaterThan(0);
  corrupt[at] ^= 1;
  expect(() => extractPptxBytes(corrupt)).toThrow('damaged');
});
test('protected PowerPoint guidance uses both Read doors without misclassifying other files', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'pptx-protected-'));
  const path = join(cwd, 'locked.pptx');
  const compound = (names: string[]) => {
    const cfb = XLSX.CFB.utils.cfb_new();
    for (const name of names) XLSX.CFB.utils.cfb_add(cfb, name, Buffer.from('contents'));
    return XLSX.CFB.write(cfb, { type: 'buffer', fileType: 'cfb' }) as Buffer;
  };
  const reads = [() => daemonRead({ file_path: path }, { cwd, signal: new AbortController().signal }), () => skillRead({ file_path: path })];
  try {
    writeFileSync(path, compound(['EncryptionInfo', 'EncryptedPackage']));
    for (const read of reads) for (let i = 0; i < 2; i++) await expect(read()).rejects.toThrow('This PowerPoint deck is password-protected, so its contents cannot be read. Please provide a valid password to the owner or attach an unlocked copy.');
    writeFileSync(path, Buffer.from('d0cf11e0a1b11ae10000', 'hex'));
    for (const read of reads) await expect(read()).rejects.toThrow('Invalid or damaged PowerPoint document: incomplete binary compound file');
    for (const bytes of [compound(['EncryptionInfo']), compound(['EncryptedPackage']), Buffer.from('broken'), deck(0)]) {
      writeFileSync(path, bytes);
      if (bytes.subarray(0, 2).toString() === 'PK') {
        expect((await daemonRead({ file_path: path }, { cwd, signal: new AbortController().signal })).content).toContain('Hello & welcome');
      } else {
        for (const read of reads) await expect(read()).rejects.toThrow('Invalid or damaged PowerPoint document');
      }
    }
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

function deck(padding: number): Buffer {
  const zip = XLSX.CFB.utils.cfb_new();
  XLSX.CFB.utils.cfb_add(zip, '[Content_Types].xml', Buffer.from('<Types/>'));
  XLSX.CFB.utils.cfb_add(zip, 'ppt/presentation.xml', Buffer.from('<p:presentation xmlns:p="p"/>'));
  XLSX.CFB.utils.cfb_add(zip, 'ppt/slides/slide1.xml', Buffer.from('<p:sld xmlns:p="p" xmlns:a="a"><a:t>Hello &amp; welcome</a:t></p:sld>'));
  if (padding) XLSX.CFB.utils.cfb_add(zip, 'ppt/media/data.bin', Buffer.alloc(padding, 65));
  return XLSX.CFB.write(zip, { type: 'buffer', fileType: 'zip', compression: true }) as Buffer;
}

test('PowerPoint bounded ZIP: readable, oversized and forged metadata', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pptx-read-'));
  const path = join(dir, 'file.pptx');
  try {
    writeFileSync(path, deck(1));
    expect(readPowerPoint(path)).toBe('Slide text in file-number order (which may differ from presentation order):\nHello & welcome');
    expect(readPowerPoint(path)).toContain('Hello & welcome');
    const bomb = deck(32 * 1024 * 1024);
    writeFileSync(path, bomb);
    expect(() => readPowerPoint(path)).toThrow('PowerPoint file exceeds the 20 MB expanded size limit');
    let p = 0, found = false;
    while ((p = bomb.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), p)) >= 0) {
      const length = bomb.readUInt16LE(p + 28);
      if (bomb.subarray(p + 46, p + 46 + length).toString() === 'ppt/media/data.bin') {
        bomb.writeUInt32LE(1, p + 24); found = true; break;
      }
      p += 4;
    }
    expect(found).toBe(true);
    writeFileSync(path, bomb);
    expect(() => readPowerPoint(path)).toThrow('Invalid or damaged PowerPoint document');
    writeFileSync(path, Buffer.alloc(0));
    expect(() => readPowerPoint(path)).toThrow('Invalid or damaged PowerPoint document');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
