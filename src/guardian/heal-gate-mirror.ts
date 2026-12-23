import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { clampOpsNumber, withOpsValuesText } from '../kit/ops-values/reader.js';
import { resolveGateRemoteSettings } from '../self-implement/gate-remote.js';

const exec = promisify(execFile);
export type MirrorRun = (cmd: string, args: string[], timeout: number) => Promise<string>;
const liveRun: MirrorRun = async (cmd, args, timeout) => {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];
  return (await exec(cmd, args, { env, timeout, encoding: 'utf8' })).stdout;
};
const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";

/** HEAL restores capability only. Admission remains owned by the next measured readiness sweep. */
export async function seedGateMirror(host: string, options: { run?: MirrorRun; repo?: string; mirror?: string; timeoutMs?: number } = {}) {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(host)) throw Error('Invalid mirror host');
  const policy = parse(withOpsValuesText('guardian-host-sanity.yaml', readFileSync(
    resolve(import.meta.dir, '../../graphs/policies/guardian-host-sanity.yaml'), 'utf8')));
  const timeout = Math.min(clampOpsNumber('guardian-host-sanity.yaml#mirror_seed_timeout_ms', policy.mirror_seed_timeout_ms), options.timeoutMs ?? Infinity);
  const deadline = Date.now() + timeout;
  const run: MirrorRun = (cmd, args, limit) => {
    const remaining = Math.min(limit, deadline - Date.now());
    if (remaining <= 0) throw Error('Mirror seed deadline exceeded');
    return (options.run ?? liveRun)(cmd, args, remaining);
  };
  const mirror = options.mirror ?? resolveGateRemoteSettings(undefined).mirror;
  if (!/^(~\/|\/)[A-Za-z0-9._/-]+$/.test(mirror) || mirror.includes('..')) throw Error('Invalid mirror path');
  const remotePath = mirror.startsWith('~/') ? '"$HOME"/' + quote(mirror.slice(2)) : quote(mirror);
  const ssh = (script: string) => run('ssh', ['-o', 'BatchMode=yes', '--', host, script], timeout);
  const scratch = mkdtempSync(join(tmpdir(), 'gate-mirror-seed-'));
  let remote = '';
  try {
    const repo = options.repo ?? resolve(import.meta.dir, '../..');
    const bundle = join(scratch, 'seed.bundle');
    // A bundle contains git objects and one public branch, never config, hooks or credentials.
    await run('git', ['-C', repo, 'bundle', 'create', bundle, 'refs/remotes/origin/main'], timeout);
    remote = (await ssh('mktemp -d "${TMPDIR:-/tmp}/gate-mirror-seed.XXXXXXXX"')).trim();
    if (!/^\/[A-Za-z0-9._/-]+\/gate-mirror-seed\.[A-Za-z0-9]+$/.test(remote) || remote.includes('..')) throw Error('Invalid remote scratch path');
    await run('scp', ['-q', '-o', 'BatchMode=yes', '--', bundle, host + ':' + remote + '/seed.bundle'], timeout);
    await ssh(`set -eu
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
if ! git --git-dir="$m" rev-parse --verify -q 'refs/heads/main^{commit}' >/dev/null; then
  git --git-dir="$m" fetch -q ${quote(remote + '/seed.bundle')} refs/remotes/origin/main:refs/heads/main
fi
`);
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
  } finally {
    // Cleanup gets its own bounded attempt even when the repair deadline expired.
    try {
      if (/^\/[A-Za-z0-9._/-]+\/gate-mirror-seed\.[A-Za-z0-9]+$/.test(remote) && !remote.includes('..'))
        await (options.run ?? liveRun)('ssh', ['-o', 'BatchMode=yes', '--', host, 'rm -rf -- ' + quote(remote)], timeout);
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  }
}
