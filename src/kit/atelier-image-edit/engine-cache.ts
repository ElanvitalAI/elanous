import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { tarPlace } from '../../platform/tar-place.js';
import { photoCraftPolicy as policy, PsdFailure, type PhotoCraftAsset } from './contract.js';

const exec = promisify(execFile);
const sha = /^[a-f0-9]{64}$/u;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

async function digest(file: string, signal: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
  return hash.digest('hex');
}

async function find(root: string, name: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const paths: string[] = [];
  for (const entry of entries) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) paths.push(...await find(path, name));
    else if (entry.isFile() && entry.name === name) paths.push(path);
  }
  return paths;
}

export function createEngineCache(
  userData: string,
  asset: PhotoCraftAsset | undefined = policy.assets[`${process.platform}-${process.arch}`],
  download: typeof fetch = fetch,
) {
  const versionDir = resolve(userData, 'engines', 'photocraft', policy.version);
  const pointer = join(versionDir, 'current');
  function pin() {
    if (!asset?.executable_sha256 || !sha.test(asset.executable_sha256) || !sha.test(asset.zip_sha256)) {
      throw new PsdFailure('engine-unavailable', 'No verified engine for this platform');
    }
    return { ...asset, executable_sha256: asset.executable_sha256 };
  }

  async function verify(root: string, selected: ReturnType<typeof pin>, signal: AbortSignal) {
    const executables = await find(root, selected.executable);
    if (!executables.length) return undefined;
    if (executables.length !== 1 || await digest(executables[0]!, signal) !== selected.executable_sha256) {
      throw new PsdFailure('engine-integrity', 'Executable hash mismatch');
    }
    return executables[0]!;
  }

  async function executable(signal: AbortSignal) {
    const selected = pin();
    try {
      const current = await readFile(pointer, 'utf8').catch(error => {
        if (!missing(error)) throw error;
        return undefined;
      });
      if (current !== undefined) {
        if (!/^bundle-[a-zA-Z0-9]+$/u.test(current)) throw new PsdFailure('engine-integrity', 'Invalid cache pointer');
        const root = join(versionDir, current, 'payload');
        if (!(await lstat(root)).isDirectory()) throw new PsdFailure('engine-integrity', 'Invalid cached bundle');
        return await verify(root, selected, signal);
      }
      // An administrator can stage the official bundle under this directory without network access.
      const offline = join(versionDir, 'offline');
      if ((await lstat(offline)).isDirectory()) return await verify(offline, selected, signal);
      throw new PsdFailure('engine-integrity', 'Invalid offline bundle');
    } catch (error) {
      if (missing(error)) return undefined;
      throw error;
    }
  }

  async function install(signal: AbortSignal) {
    const selected = pin();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(policy.download_timeout_ms)]);
    await mkdir(versionDir, { recursive: true });
    const stage = await mkdtemp(join(versionDir, 'bundle-'));
    let committed = false;
    try {
      const zip = join(stage, selected.zip);
      const payload = join(stage, 'payload');
      const url = `${policy.release_base}/v${policy.version}/${selected.zip}`;
      const response = await download(url, { signal: deadline });
      if (!response.ok || !response.body) throw new PsdFailure('engine-missing', 'Engine download failed');
      let received = 0;
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          received += chunk.length;
          if (received > policy.max_archive_bytes) done(new PsdFailure('engine-integrity', 'Engine archive exceeds policy'));
          else done(null, chunk);
        },
      });
      // Bun and Node declare different web-stream types. The response body is a WHATWG byte stream.
      const body = response.body as unknown as Parameters<typeof Readable.fromWeb>[0];
      await pipeline(Readable.fromWeb(body), limit,
        createWriteStream(zip, { flags: 'wx' }), { signal: deadline });
      if (await digest(zip, deadline) !== selected.zip_sha256) throw new PsdFailure('engine-integrity', 'Archive hash mismatch');
      await mkdir(payload);
      const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? '', 'System32', 'tar.exe') : '/usr/bin/tar';
      if (!isAbsolute(tar)) throw new PsdFailure('engine-missing', 'System archive tool unavailable');
      const place = tarPlace(zip, payload);
      try { await exec(tar, ['-xf', place.archive], { cwd: place.cwd, signal: deadline, windowsHide: true }); }
      finally { place.done(); }
      const binary = await verify(payload, selected, deadline);
      if (!binary) throw new PsdFailure('engine-integrity', 'Engine missing from verified archive');
      if (process.platform !== 'win32') await chmod(binary, 0o755);
      // Keep the original notices available beside the payload, even if nested in the release ZIP.
      for (const notice of policy.notices) {
        const [file] = await find(payload, notice);
        if (file) await copyFile(file, join(stage, notice));
      }
      await rm(zip);
      const candidate = join(stage, 'pointer');
      await writeFile(candidate, stage.slice(versionDir.length + 1), { flag: 'wx' });
      deadline.throwIfAborted();
      await rename(candidate, pointer);
      committed = true;
    } finally {
      if (!committed) await rm(stage, { recursive: true, force: true });
    }
  }

  return { executable, install };
}
