// DESIGN-PICTURES-MANY — the photos an iPhone takes (HEIC). No browser but Safari and no model reads them; macOS brings its own converter,
// so nothing is packed along. A computer without it answers null and the caller says in words what the person can do.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { debug } from '../debug/log.js';

const BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);
/** By what is in the file, not by its name: a phone names some of them .jpg. */
export const isHeic = (bytes: Uint8Array): boolean => {
  const word = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));
  return bytes.length > 12 && word(4) === 'ftyp' && BRANDS.has(word(8));
};

/** The photo as JPEG with its turning mark kept (whoever draws it turns it), or null where this computer cannot read it. */
export async function jpegOfHeic(bytes: Uint8Array, converter = '/usr/bin/sips'): Promise<Buffer | null> {
  const folder = mkdtempSync(join(tmpdir(), 'elanous-heic-'));
  try {
    writeFileSync(join(folder, 'in.heic'), bytes, { mode: 0o600 });
    await new Promise<void>((done, failed) => execFile(converter, ['-s', 'format', 'jpeg', join(folder, 'in.heic'), '--out', join(folder, 'out.jpg')],
      { timeout: 30_000 }, (error) => (error ? failed(error) : done()))); // wait-reason: one local picture conversion that never answers must not hold the request
    return readFileSync(join(folder, 'out.jpg'));
  } catch (error) {
    debug.log('image.heic', 'unread', { error: String(error) });
    return null;
  } finally { rmSync(folder, { recursive: true, force: true }); }
}
