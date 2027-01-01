import { spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import { isNextPrerenderFallback } from '../../apps/pwa/scripts/publish-static-generation.js';

/** Bun omits symlinks. Materialize the active generation only in a private archive. */
export function packPwaOutput(root: string, archive: string): void {
  const pwa = realpathSync(join(root, 'apps/pwa'));
  if (!existsSync(join(pwa, 'out'))) throw new Error('PWA build missing: apps/pwa/out/index.html');
  const source = realpathSync(join(pwa, 'out'));
  const inside = relative(pwa, source);
  if (inside === '..' || inside.startsWith('..' + sep) || inside.startsWith(sep)) throw new Error('PWA output escapes package');
  if (!existsSync(join(source, 'index.html')) || !lstatSync(join(source, 'index.html')).isFile()) throw new Error('PWA build missing: apps/pwa/out/index.html');
  assertRegularTree(source, 'PWA output');
  if (isNextPrerenderFallback(readFileSync(join(source, 'index.html'), 'utf8'))) {
    throw new Error('PWA build invalid: apps/pwa/out/index.html contains the Next.js prerender fallback shell (__next_error__)');
  }
  runPackWorker('streamPwaArchive', archive, source, 'PWA archive operation failed');
}

/** Include src/ux-sim/worlds in internal server archives even though package.json excludes it from customer packages. */
export function packWorldsOutput(root: string, archive: string): void {
  const worlds = join(root, 'src/ux-sim/worlds');
  if (!existsSync(worlds)) throw new Error('Sim worlds missing: src/ux-sim/worlds');
  const source = realpathSync(worlds);
  const inside = relative(realpathSync(root), source);
  if (inside === '..' || inside.startsWith('..' + sep) || inside.startsWith(sep)) throw new Error('Sim worlds escape package');
  assertRegularTree(source, 'Sim worlds');
  runPackWorker('streamWorldsArchive', archive, source, 'Sim worlds archive operation failed');
}

function assertRegularTree(path: string, label: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error(`${label} contains a non-regular entry`);
  if (stat.isDirectory()) for (const entry of readdirSync(path)) assertRegularTree(join(path, entry), label);
}

function runPackWorker(fnName: 'streamPwaArchive' | 'streamWorldsArchive', archive: string, source: string, failLabel: string): void {
  const staging = mkdtempSync(join(dirname(archive), '.pwa-pack-'));
  try {
    const packed = join(staging, 'packed.tgz');
    // The public API is synchronous; the child runs the streaming pipeline with backpressure.
    const result = spawnSync(process.execPath, ['-e', `import { ${fnName} } from ${JSON.stringify(import.meta.url)}; await ${fnName}(...process.argv.slice(1));`, archive, source, packed], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`${failLabel}: ` + (result.stderr || result.error?.message || 'worker failed'));
    renameSync(packed, archive);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

// Minimal ustar headers; PAX path records carry arbitrary UTF-8 and long paths.
function header(name: string, size: number, type = '0'): Buffer {
  const b = Buffer.alloc(512);
  const str = (s: string, offset: number, length: number) => b.write(s, offset, length, 'utf8');
  const oct = (n: number, offset: number, length: number) => str(n.toString(8).padStart(length - 1, '0') + '\0', offset, length);
  str(name, 0, 100); oct(type === '5' ? 0o755 : 0o644, 100, 8); oct(0, 108, 8); oct(0, 116, 8);
  oct(size, 124, 12); oct(0, 136, 12); b.fill(32, 148, 156); str(type, 156, 1);
  str('ustar\0', 257, 6); str('00', 263, 2);
  oct(b.reduce((sum, byte) => sum + byte, 0), 148, 8);
  return b;
}

function paxPath(path: string): Buffer {
  const value = ` path=${path}\n`;
  let length = Buffer.byteLength(value) + 1;
  while (length !== Buffer.byteLength(value) + String(length).length) length = Buffer.byteLength(value) + String(length).length;
  return Buffer.from(`${length}${value}`);
}

export async function streamPwaArchive(archive: string, source: string, packed: string): Promise<void> {
  return streamTreeArchive(archive, source, packed, 'package/apps/pwa/out', ['package/apps/pwa/out', 'package/apps/pwa/.pwa-generations'], 'PWA output');
}

export async function streamWorldsArchive(archive: string, source: string, packed: string): Promise<void> {
  return streamTreeArchive(archive, source, packed, 'package/src/ux-sim/worlds', ['package/src/ux-sim/worlds'], 'Sim worlds');
}

async function streamTreeArchive(
  archive: string,
  source: string,
  packed: string,
  archivePrefix: string,
  skipPrefixes: readonly string[],
  label: string,
): Promise<void> {
  async function* transform(): AsyncGenerator<Buffer> {
    const input = createReadStream(archive).pipe(createGunzip());
    const iterator = input[Symbol.asyncIterator]();
    let pending = Buffer.alloc(0);
    const take = async (count: number): Promise<Buffer> => {
      while (pending.length < count) {
        const next = await iterator.next();
        if (next.done) throw new Error('truncated tar archive');
        pending = Buffer.concat([pending, next.value as Buffer]);
      }
      const result = pending.subarray(0, count);
      pending = pending.subarray(count);
      return result;
    };
    const field = (b: Buffer, start: number, length: number) => b.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
    let extended: Buffer[] = [];
    let longPath = '';
    let ended = false;
    let hasPackage = false;
    while (true) {
      const block = await take(512);
      if (block.every((byte) => byte === 0)) {
        if (!(await take(512)).every((byte) => byte === 0)) throw new Error('invalid tar terminator');
        ended = true;
        break;
      }
      const expected = parseInt(field(block, 148, 8).trim(), 8);
      const checksum = block.reduce((sum, byte, i) => sum + (i >= 148 && i < 156 ? 32 : byte), 0);
      if (expected !== checksum) throw new Error('invalid tar header checksum');
      const sizeField = field(block, 124, 12).trim();
      if (!/^[0-7]*$/.test(sizeField)) throw new Error('unsupported tar size');
      const size = parseInt(sizeField || '0', 8);
      if (!Number.isSafeInteger(size)) throw new Error('invalid tar size');
      const type = field(block, 156, 1);
      const prefix = field(block, 345, 155);
      const name = longPath || (prefix ? prefix + '/' : '') + field(block, 0, 100);
      const padded = Math.ceil(size / 512) * 512;
      if (type === 'x' || type === 'L') {
        if (padded > 1024 * 1024) throw new Error('tar extended header too large');
        const data = await take(padded);
        extended.push(block, data);
        if (type === 'L') longPath = field(data, 0, size);
        else {
          const text = data.subarray(0, size).toString('utf8');
          const match = text.match(/(?:^|\n)\d+ path=([^\n]*)\n/);
          if (match) longPath = match[1]!;
        }
        continue;
      }
      const normalized = name.replace(/^\.\//, '').replace(/\/$/, '');
      if (normalized === 'package' || normalized.startsWith('package/')) hasPackage = true;
      const skip = skipPrefixes.some((p) => normalized === p || normalized.startsWith(p + '/'));
      if (!skip) { yield* extended; yield block; }
      extended = []; longPath = '';
      for (let left = padded; left > 0;) {
        const chunk = await take(Math.min(left, 65536));
        if (!skip) yield chunk;
        left -= chunk.length;
      }
    }
    if (!ended || extended.length || !hasPackage) throw new Error('invalid tar archive');
    // Drain gzip to verify its trailer and detect corruption after the tar terminator.
    while (!(await iterator.next()).done) { /* drain */ }
    async function* add(path: string, name: string): AsyncGenerator<Buffer> {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) throw new Error(`${label} contains a non-regular entry`);
      const fullName = archivePrefix + (name ? '/' + name : '') + (stat.isDirectory() ? '/' : '');
      const long = Buffer.byteLength(fullName) > 100;
      if (long) {
        const pax = paxPath(fullName);
        yield header('PaxHeader', pax.length, 'x'); yield pax; yield Buffer.alloc((512 - pax.length % 512) % 512);
      }
      yield header(long ? 'PwaEntry' : fullName, stat.isDirectory() ? 0 : stat.size, stat.isDirectory() ? '5' : '0');
      if (stat.isDirectory()) {
        for (const entry of readdirSync(path).sort()) yield* add(join(path, entry), name ? name + '/' + entry : entry);
      } else {
        let read = 0;
        for await (const chunk of createReadStream(path)) { read += chunk.length; yield chunk as Buffer; }
        if (read !== stat.size) throw new Error(`${label} changed while packing`);
        yield Buffer.alloc((512 - stat.size % 512) % 512);
      }
    }
    yield* add(source, '');
    yield Buffer.alloc(1024);
  }
  await pipeline(Readable.from(transform()), createGzip({ level: 1 }), createWriteStream(packed, { flags: 'wx' }));
}
