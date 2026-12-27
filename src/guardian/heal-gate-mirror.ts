import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { clampOpsNumber, withOpsValuesText } from '../kit/ops-values/reader.js';
import { resolveGateRemoteSettings } from '../self-implement/gate-remote.js';

const exec = promisify(execFile);
const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;

export type MirrorRun = (cmd: string, args: string[], timeout: number) => Promise<string>;
export type MirrorSeedOptions = { run?: MirrorRun; repo?: string; mirror?: string; timeoutMs?: number; chunkBytes?: number };

const liveRun: MirrorRun = async (cmd, args, timeout) => {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];
  return (await exec(cmd, args, { env, timeout, encoding: 'utf8' })).stdout;
};
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
const padChunk = (i: number) => String(i).padStart(6, '0');
const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');
const isTimeoutError = (e: unknown) =>
  Boolean((e as { killed?: boolean; code?: string } | null)?.killed) ||
  (e as { code?: string } | null)?.code === 'ETIMEDOUT' ||
  /deadline exceeded|over budget|timed out/i.test(String(e));

const SHA256_FN = `sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}`;

function prepareChunks(bundlePath: string, chunkBytes: number) {
  const size = statSync(bundlePath).size;
  const count = Math.max(1, Math.ceil(size / chunkBytes));
  const bundleHasher = createHash('sha256');
  const chunkHashes: string[] = [];
  const fd = openSync(bundlePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(Math.min(chunkBytes, Math.max(1, size)));
    for (let i = 0; i < count; i++) {
      const offset = i * chunkBytes;
      const toRead = Math.min(chunkBytes, Math.max(0, size - offset));
      let readTotal = 0;
      while (readTotal < toRead) {
        const n = readSync(fd, buf, readTotal, toRead - readTotal, offset + readTotal);
        if (n <= 0) break;
        readTotal += n;
      }
      const slice = buf.subarray(0, readTotal);
      bundleHasher.update(slice);
      chunkHashes.push(sha256(slice));
    }
  } finally {
    closeSync(fd);
  }
  return { size, count, bundleHash: bundleHasher.digest('hex'), chunkHashes };
}

function writeChunkFile(bundlePath: string, index: number, chunkBytes: number, totalSize: number, destPath: string) {
  const offset = index * chunkBytes;
  const toRead = Math.min(chunkBytes, Math.max(0, totalSize - offset));
  const buf = Buffer.allocUnsafe(toRead);
  const fd = openSync(bundlePath, 'r');
  try {
    let readTotal = 0;
    while (readTotal < toRead) {
      const n = readSync(fd, buf, readTotal, toRead - readTotal, offset + readTotal);
      if (n <= 0) break;
      readTotal += n;
    }
    writeFileSync(destPath, buf.subarray(0, readTotal));
  } finally {
    closeSync(fd);
  }
}

/** HEAL restores capability only. Admission remains owned by the next measured readiness sweep. */
export async function seedGateMirror(host: string, options: MirrorSeedOptions = {}) {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) throw Error('Invalid mirror host');
  const policy = parse(withOpsValuesText('guardian-host-sanity.yaml', readFileSync(
    resolve(import.meta.dir, '../../graphs/policies/guardian-host-sanity.yaml'), 'utf8')));
  const timeout = Math.min(clampOpsNumber('guardian-host-sanity.yaml#mirror_seed_timeout_ms', policy.mirror_seed_timeout_ms), options.timeoutMs ?? Infinity);
  const chunkBytes = options.chunkBytes ?? DEFAULT_CHUNK_BYTES;
  if (!Number.isInteger(chunkBytes) || chunkBytes <= 0) throw Error('Invalid chunk size');
  const deadline = Date.now() + timeout;
  const run: MirrorRun = (cmd, args, limit) => {
    const remaining = Math.min(limit, deadline - Date.now());
    if (remaining <= 0) throw Error('Mirror seed deadline exceeded');
    return (options.run ?? liveRun)(cmd, args, remaining);
  };
  const mirror = options.mirror ?? resolveGateRemoteSettings(undefined).mirror;
  if (!/^(~\/|\/)[A-Za-z0-9._/-]+$/.test(mirror) || mirror.includes('..')) throw Error('Invalid mirror path');
  const mirrorId = createHash('sha256').update(host + '\0' + mirror).digest('hex').slice(0, 16);
  const remotePath = mirror.startsWith('~/') ? '"$HOME"/' + quote(mirror.slice(2)) : quote(mirror);
  const ssh = (script: string) => run('ssh', ['-o', 'BatchMode=yes', '--', host, script], timeout);
  const scratch = mkdtempSync(join(tmpdir(), 'gate-mirror-seed-'));
  let stagePath = '';
  let lockHeld = false;
  let timedOut = false;
  let seedNeeded = true;
  try {
    const repo = options.repo ?? resolve(import.meta.dir, '../..');
    const bundle = join(scratch, 'seed.bundle');
    // A bundle contains git objects and one public branch, never config, hooks or credentials.
    await run('git', ['-C', repo, 'bundle', 'create', bundle, 'refs/remotes/origin/main'], timeout);
    const { size, count, bundleHash, chunkHashes } = prepareChunks(bundle, chunkBytes);

    const preflight = await ssh(`set -eu
${SHA256_FN}
m=${remotePath}
p="$m"
while [ "$p" != / ] && [ "$p" != . ]; do [ ! -L "$p" ]; p=$(dirname "$p"); done
if [ -e "$m" ]; then
  [ "$(git --git-dir="$m" rev-parse --is-bare-repository)" = true ]
  links=$(find "$m" -type l -print); [ -z "$links" ]
  owners=$(find "$m" ! -user "$(id -un)" -print); [ -z "$owners" ]
  [ ! -e "$m/objects/info/alternates" ]
  chmod -R u+rwX "$m"
else
  mkdir -p "$(dirname "$m")"
  git init --bare -q "$m"
  git --git-dir="$m" symbolic-ref HEAD refs/heads/main
fi
stage="\${TMPDIR:-/tmp}/gate-mirror-seed.${mirrorId}"
lock="\${stage}.lock"
if ! mkdir "$lock" 2>/dev/null; then
  echo "LOCKED"
  exit 0
fi
[ ! -L "$stage" ]
mkdir -p "$stage"
chmod 700 "$stage"
rm -f "$stage"/*.part
echo "STAGE:$stage"
if [ -f "$stage/bundle.sha256" ] && [ -f "$stage/chunk.count" ] && [ -f "$stage/chunk.bytes" ] \
  && [ "$(cat "$stage/bundle.sha256")" = ${quote(bundleHash)} ] \
  && [ "$(cat "$stage/chunk.count")" = ${quote(String(count))} ] \
  && [ "$(cat "$stage/chunk.bytes")" = ${quote(String(chunkBytes))} ]; then
  for f in "$stage"/chunk.[0-9][0-9][0-9][0-9][0-9][0-9]; do
    [ -f "$f" ] || continue
    base=$(basename "$f")
    idx=\${base#chunk.}
    echo "CHUNK:$idx:$(sha256_file "$f")"
  done
else
  rm -f "$stage"/chunk.* "$stage"/seed.bundle* "$stage"/bundle.sha256 "$stage"/chunk.count "$stage"/chunk.bytes
  printf '%s' ${quote(bundleHash)} > "$stage/bundle.sha256"
  printf '%s' ${quote(String(count))} > "$stage/chunk.count"
  printf '%s' ${quote(String(chunkBytes))} > "$stage/chunk.bytes"
fi
`);

    const lines = preflight.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.includes('LOCKED')) throw Error('Mirror seed already in progress');
    if (lines.includes('ALREADY_SEEDED')) {
      seedNeeded = false;
    } else {
      lockHeld = true;
      const stageLine = lines.find(l => l.startsWith('STAGE:'));
      stagePath = stageLine ? stageLine.slice('STAGE:'.length) : '';
      if (!/^\/[A-Za-z0-9._/@:+-]+\/gate-mirror-seed\.[0-9a-f]{16}$/.test(stagePath) || stagePath.includes('..')) {
        throw Error('Invalid remote staging path');
      }

      const verified = new Set<number>();
      let corruptExisting = false;
      for (const line of lines) {
        if (!line.startsWith('CHUNK:')) continue;
        const [, idxStr, remoteHash] = line.split(':');
        const idx = Number(idxStr);
        if (!Number.isInteger(idx) || idx < 0 || idx >= count || remoteHash !== chunkHashes[idx]) {
          corruptExisting = true;
          break;
        }
        verified.add(idx);
      }

      if (corruptExisting) {
        verified.clear();
        await ssh(`rm -f -- ${quote(stagePath)}/chunk.* ${quote(stagePath)}/seed.bundle*`);
      }

      for (let i = 0; i < count; i++) {
        if (verified.has(i)) continue;
        const pad = padChunk(i);
        const localChunk = join(scratch, 'chunk.' + pad);
        writeChunkFile(bundle, i, chunkBytes, size, localChunk);
        const partRemote = `${stagePath}/chunk.${pad}.part`;
        await run('scp', ['-q', '-o', 'BatchMode=yes', '--', localChunk, `${host}:${partRemote}`], timeout);
        const verifyOut = await ssh(`set -eu
${SHA256_FN}
part=${quote(partRemote)}
dest=${quote(`${stagePath}/chunk.${pad}`)}
actual=$(sha256_file "$part")
if [ "$actual" != ${quote(chunkHashes[i]!)} ]; then
  rm -f -- "$part" ${quote(stagePath)}/chunk.* ${quote(stagePath)}/seed.bundle*
  echo "HASH_MISMATCH:$actual"
  exit 0
fi
mv -f -- "$part" "$dest"
`);
        if (verifyOut.includes('HASH_MISMATCH:')) {
          throw Error(`Mirror chunk hash mismatch for chunk ${i}`);
        }
      }

      await ssh(`set -eu
${SHA256_FN}
m=${remotePath}
stage=${quote(stagePath)}
cat "$stage"/chunk.[0-9][0-9][0-9][0-9][0-9][0-9] > "$stage/seed.bundle.part"
actual=$(sha256_file "$stage/seed.bundle.part")
if [ "$actual" != ${quote(bundleHash)} ]; then
  rm -rf -- "$stage"
  echo "BUNDLE_HASH_MISMATCH:$actual" >&2
  exit 1
fi
mv -f -- "$stage/seed.bundle.part" "$stage/seed.bundle"
# Fetch without force: a divergent or newer main is never overwritten.
git --git-dir="$m" fetch -q "$stage/seed.bundle" refs/remotes/origin/main:refs/heads/main
rm -rf -- "$stage"
`);
      stagePath = '';
    }

    // Same real receive-pack contract as SPOT-FIRST onboarding; preserve rejecting hooks.
    await run('git', ['init', '--bare', '-q', join(scratch, 'verify.git')], timeout);
    writeFileSync(join(scratch, 'empty'), '');
    const git = (args: string[]) => run('git', ['-C', join(scratch, 'verify.git'), ...args], timeout);
    const oid = (await git(['hash-object', '-w', join(scratch, 'empty')])).trim();
    const ref = 'refs/elanous/readiness/' + scratch.split('/').at(-1);
    const target = host + ':' + mirror.replace(/^~\//, '');
    try {
      await git(['push', '--no-verify', '-q', target, oid + ':' + ref]);
      if ((await git(['ls-remote', '--exit-code', target, ref])).trim() !== oid + '\t' + ref)
        throw Error('Mirror receive verification mismatch');
    } finally {
      await git(['push', '--no-verify', '-q', target, ':' + ref]);
    }
    return 'mirror-seeded; awaiting readiness sweep';
  } catch (e) {
    timedOut = isTimeoutError(e);
    throw e;
  } finally {
    // Cleanup gets its own bounded attempt even when the repair deadline expired.
    // On timeout, retain the remote staging directory so the next run resumes; only release the lock.
    try {
      if (lockHeld && /^\/[A-Za-z0-9._/@:+-]+\/gate-mirror-seed\.[0-9a-f]{16}$/.test(stagePath) && !stagePath.includes('..')) {
        const cmd = timedOut
          ? 'rm -rf -- ' + quote(stagePath + '.lock')
          : 'rm -rf -- ' + quote(stagePath) + ' ' + quote(stagePath + '.lock');
        await (options.run ?? liveRun)('ssh', ['-o', 'BatchMode=yes', '--', host, cmd], timeout);
      } else if (lockHeld && !stagePath && seedNeeded) {
        // stagePath was cleared after successful fetch+rm, still ensure lock is removed
        const lockCleanup = `rm -rf -- "\${TMPDIR:-/tmp}/gate-mirror-seed.${mirrorId}.lock"`;
        await (options.run ?? liveRun)('ssh', ['-o', 'BatchMode=yes', '--', host, lockCleanup], timeout);
      }
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
}
