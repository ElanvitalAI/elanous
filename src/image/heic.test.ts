import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { isHeic, jpegOfHeic } from './heic.js';

test('an iPhone photo is known by what is in it, and a computer without a converter says so', async () => {
  const head = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}`), Buffer.alloc(16)]);
  expect(['heic', 'mif1', 'avif', 'isom'].map((b) => isHeic(head(b)))).toEqual([true, true, false, false]);
  expect(isHeic(Buffer.from('short'))).toBe(false);
  expect(await jpegOfHeic(head('heic'), '/nowhere/sips')).toBeNull();
});

// macOS only: the converter belongs to the system.
test.skipIf(process.platform !== 'darwin')('macOS reads a real HEIC, and the turning mark survives', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'heic-'));
  try {
    writeFileSync(join(folder, 'a.jpg'), await sharp({ create: { width: 80, height: 40, channels: 3, background: '#c03020' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer());
    execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', join(folder, 'a.jpg'), '--out', join(folder, 'a.heic')], { stdio: 'ignore' });
    const bytes = readFileSync(join(folder, 'a.heic'));
    expect(isHeic(bytes)).toBe(true);
    const upright = await sharp((await jpegOfHeic(bytes))!).rotate().toBuffer({ resolveWithObject: true });
    expect([upright.info.width, upright.info.height]).toEqual([40, 80]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
