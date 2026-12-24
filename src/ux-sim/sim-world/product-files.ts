// Runtime product-file evidence. Paths are checkout-relative, never scene/test sources.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { SimWorldRecorder } from './types.js';

export function productReader(root: string, recorder: SimWorldRecorder, seen: Set<string>): (path: string) => string {
  const checkout = realpathSync(root);
  return (path) => {
    if (!path || isAbsolute(path) || path.includes('\\') || path.split('/').some(x => x === '..' || x === '.' || !x))
      throw new Error(`product file expected a checkout-relative path, observed ${JSON.stringify(path)}`);
    const absolute = resolve(checkout, path);
    let real: string;
    try { real = realpathSync(absolute); }
    catch { throw new Error(`product file expected an existing file, observed ${JSON.stringify(path)}`); }
    const inside = relative(checkout, real);
    if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside) || inside.split(sep).join('/') !== path)
      throw new Error(`product file expected a canonical path inside checkout, observed ${JSON.stringify(path)}`);
    if (path.startsWith('src/ux-sim/') || /(^|\/)(?:test|tests|__tests__)(\/|$)/i.test(path) || /\.(?:test|spec)\.[^/]+$/i.test(path))
      throw new Error(`product file expected non-test product source, observed ${JSON.stringify(path)}`);
    if (!statSync(real).isFile()) throw new Error(`product file expected a file, observed ${JSON.stringify(path)}`);
    const bytes = readFileSync(real);
    seen.add(path);
    recorder.event('product.read', { path, sha256: createHash('sha256').update(bytes).digest('hex') });
    return bytes.toString('utf8');
  };
}

// Find the actual expectation fragment, not a guessed filename.
function expectationFile(legacy: string, world: string, key: string): string | null {
  const dir = join(dirname(legacy), 'expect');
  const files = existsSync(legacy) ? [legacy] : [join(dir, `${world}.json`),
    ...(existsSync(join(dir, world)) ? readdirSync(join(dir, world)).filter(n => n.endsWith('.json')).map(n => join(dir, world, n)) : [])];
  for (const file of files) {
    if (!existsSync(file)) continue;
    const table = JSON.parse(readFileSync(file, 'utf8')) as { entries?: Record<string, unknown> };
    if (table.entries && key in table.entries) return file;
  }
  return null;
}

/** Check the pinned names, or initialize an absent field only after a green run. */
export function pinProductFiles(legacy: string, world: string, scenario: string, engine: string, paths: readonly string[], allowCreate = true): string | null {
  const key = `${world}/${scenario}`;
  const actualKey = expectationFile(legacy, world, `${key}@${engine}`) ? `${key}@${engine}` : key;
  const file = expectationFile(legacy, world, actualKey);
  if (!file) return paths.length ? `product files expected an expectation row, observed none for ${actualKey}` : null;
  const initial = JSON.parse(readFileSync(file, 'utf8')) as { entries: Record<string, { productFiles?: string[] }> };
  if ((!paths.length || !allowCreate) && initial.entries[actualKey]?.productFiles === undefined) return null;
  const lock = `${file}.product-files.lock`;
  let fd: number | undefined;
  const deadline = Date.now() + 5000;
  while (fd === undefined) {
    try { fd = openSync(lock, 'wx'); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    const table = JSON.parse(readFileSync(file, 'utf8')) as { entries: Record<string, { productFiles?: string[] }> };
    const row = table.entries[actualKey]!;
    const expected = row.productFiles;
    if (expected !== undefined) {
      if (JSON.stringify([...expected].sort()) !== JSON.stringify([...paths].sort()))
        return `product files expected ${JSON.stringify(expected)}, observed ${JSON.stringify(paths)}`;
    } else if (paths.length && allowCreate) {
      row.productFiles = [...paths].sort();
      const temporary = `${file}.${process.pid}.product-files.tmp`;
      try { writeFileSync(temporary, `${JSON.stringify(table, null, 2)}\n`); renameSync(temporary, file); }
      finally { if (existsSync(temporary)) unlinkSync(temporary); }
    }
    return null;
  } finally { closeSync(fd); unlinkSync(lock); }
}
