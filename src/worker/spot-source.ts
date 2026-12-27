import { pipeline } from 'node:stream/promises';
import { randomUUID } from 'node:crypto';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createReadStream, mkdtempSync, rmSync, statSync } from 'node:fs';
import { debug } from '../debug/log.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { githubReadInstallation, type GithubAutomationTokenDeps } from '../auth/github-app-token.js';
import { loadHqGitOffloadPolicy } from '../kit/hq-git-offload/index.js';
import { gitText } from '../kit/compute-grant/spot-hq.js';
import { collectChild } from './subagent-overflow-ssh.js';

export type SpotApp = Omit<GithubAutomationTokenDeps, 'scope'>;
export const SPOT_DAILY_BUNDLE_BYTES = 2_400_000;

export function spotForge(origin: string) {
  const url = loadHqGitOffloadPolicy()?.mirror_seed.forge_url;
  return url && origin.replace(/\.git$/, '') === url.slice(0, -4) ? url : null;
}

/** The commit a goal starts on. A branch name is the branch on GitHub: a server's own `main` moves only when someone
 * moves it (12-24: a goal with base `main` began on a commit of 11-27 and answered that there was nothing to change). */
export function spotBase(repo: string, ref = 'refs/remotes/origin/main'): string {
  if (!/^[a-f0-9]{40}$|^refs\/|^origin\/|^HEAD$/.test(ref)) {
    try { return spotBase(repo, `refs/remotes/origin/${ref}`); } catch { /* a name that only this repository has */ }
  }
  return gitText(repo, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']);
}

// HQ sends only a one-use fetch input through SSH stdin. No credential in argv, checkout,
// lease, capsule environment or result. Ignore worker URL rewrites and credential helpers.
export async function readSpotBase(repo: string, origin: string, head: string, warm: string | undefined,
  open: (script: string) => ChildProcessWithoutNullStreams, timeoutMs: number, app?: SpotApp,
  onBundle?: (bytes: number) => void) {
  if (!/^[a-f0-9]{40}$/.test(head)) throw Error('Invalid spot head');
  const url = spotForge(origin);
  const grant = url && githubReadInstallation(url.split('/').at(-1)!.slice(0, -4), app);
  const opts = { timeoutMs, capBytes: 64 * 1024 };
  const init = `set +x
set -eo pipefail
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_COUNT=0 GIT_TERMINAL_PROMPT=0 GIT_NO_LAZY_FETCH=1
unset GIT_CONFIG_PARAMETERS GIT_ASKPASS SSH_ASKPASS
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT`;
  if (grant) {
    // Use a clean repository with the prewarmed object store as a reference, then import locally.
    const script = `${init}
IFS= read -r auth
git init -q --bare "$dir"
git rev-parse --path-format=absolute --git-path objects > "$dir/objects/info/alternates"
GIT_ALLOW_PROTOCOL=https GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraHeader GIT_CONFIG_VALUE_0="Authorization: Basic $auth" \
git -C "$dir" -c http.followRedirects=false -c credential.helper= fetch -q --no-tags '${url}' ${head}:refs/heads/base
unset auth
GIT_ALLOW_PROTOCOL=file git fetch -q --no-tags --no-write-fetch-head "$dir" refs/heads/base
git cat-file -e ${head}^{commit}`;
    const input = Buffer.from('x-access-token:' + grant.token).toString('base64') + '\n';
    const result = await collectChild(open(script), input, opts);
    if (result.code === 0) return 'installation';
    if (result.code === 43) throw Error('host/workrepo-mismatch');
  }

  // A daily golden is the prerequisite. Exclude its history, never send the full HQ repository.
  if (!warm || !/^[a-f0-9]{40}$/.test(warm)) throw Error('Spot needs a prewarmed checkout');
  const common = gitText(repo, ['merge-base', warm, head]);
  if (common === head) {
    const check = await collectChild(open(`GIT_NO_LAZY_FETCH=1 git cat-file -e ${head}^{commit}`), null, opts);
    if (check.code !== 0) throw Error('Spot golden missing base');
    return 'golden';
  }
  const dir = mkdtempSync(join(tmpdir(), 'spot-source-'));
  const file = join(dir, 'base.bundle'), ref = 'refs/spot/' + randomUUID();
  try {
    gitText(repo, ['update-ref', ref, head]);
    gitText(repo, ['bundle', 'create', file, ref, '^' + common]);
    const bytes = statSync(file).size;
    const advisory = loadHqGitOffloadPolicy()?.spot_source?.bundle_advisory_bytes;
    debug.log('spot-source', 'bundle', { bytes, advisory: advisory ?? null, oversized: advisory == null ? null : bytes > advisory });
    const child = open(`${init}
cat > "$dir/base.bundle"
GIT_ALLOW_PROTOCOL=file git fetch -q --no-tags --no-write-fetch-head "$dir/base.bundle" ${ref}
git cat-file -e ${head}^{commit}`);
    const [result] = await Promise.all([collectChild(child, null, { ...opts, keepStdin: true }),
      pipeline(createReadStream(file), child.stdin)]);
    if (result.code !== 0) throw Error('Spot incremental import failed');
    onBundle?.(statSync(file).size);
    return 'increment';
  } finally {
    rmSync(dir, { recursive: true, force: true });
    gitText(repo, ['update-ref', '-d', ref, head]);
  }
}
