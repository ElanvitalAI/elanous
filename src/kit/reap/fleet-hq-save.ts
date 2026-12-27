import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { declaredHqHost } from '../../hq/declaration.js';
import { hqLocalHostName } from '../../hq/hq.js';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../resource-facts/defaults.js';
import { withoutGitRepositoryOverrides } from '../../self-implement/gate-remote.js';

export type HqBundleTransport = (host: string, script: string, bundle: string) => { status: number | null; stdout: string };

/** Network boundary: the receiving host verifies and anchors the commit before answering. */
export const sendHqBundle: HqBundleTransport = (host, script, bundle) => {
  let fd: number | undefined;
  try {
    fd = openSync(bundle, 'r');
    const local = host.toLowerCase() === hqLocalHostName().toLowerCase();
    const result = local
      ? spawnSync('sh', ['-c', script], { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8', timeout: 120_000, env: withoutGitRepositoryOverrides(process.env) })
      : spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', host, script], { stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8', timeout: 120_000 });
    return { status: result.status, stdout: result.stdout ?? '' };
  } catch { return { status: null, stdout: '' }; }
  finally { if (fd !== undefined) closeSync(fd); }
};

/** Retain a specific HEAD at HQ. No positive, exact confirmation means no deletion. */
export function saveFleetHeadAtHq(tree: string, sha: string, at: { host?: string | null; transport?: HqBundleTransport } = {}): { ok: true; where: string } | { ok: false; why: string } {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(sha)) return { ok: false, why: 'hq-head-invalid' };
  const host = at.host === undefined ? declaredHqHost() : at.host;
  if (!host || !/^[a-z0-9][a-z0-9.-]*$/iu.test(host)) return { ok: false, why: 'hq-unavailable' };
  let tmp: string | undefined;
  try {
    tmp = mkdtempSync(join(tmpdir(), 'elanous-fleet-bundle-'));
    const bundle = join(tmp, 'head.bundle');
    const env = withoutGitRepositoryOverrides(process.env);
    const made = spawnSync('git', ['-C', tree, 'bundle', 'create', bundle, 'HEAD'], { encoding: 'utf8', timeout: 120_000, env });
    if (made.status !== 0) return { ok: false, why: 'hq-bundle-failed' };
    const listed = spawnSync('git', ['bundle', 'list-heads', bundle, 'HEAD'], { encoding: 'utf8', timeout: 30_000, env });
    if (listed.status !== 0 || listed.stdout.trim() !== `${sha} HEAD`) return { ok: false, why: 'hq-head-changed' };
    const ref = `refs/elanous/reaped/${sha}`;
    // Only validated hex and repository layout constants enter the command. No folder paths cross a shell boundary.
    const script = `set -eu\nunset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_NAMESPACE\nrepo="$HOME/${DEFAULT_HQ_REPO_SEGMENTS.join('/')}"\nref='${ref}'\nsha='${sha}'\nif [ "$(git --git-dir="$repo" rev-parse --verify "$ref^{commit}" 2>/dev/null || :)" = "$sha" ]; then echo "$sha"; exit 0; fi\numask 077\nt=$(mktemp "\${TMPDIR:-/tmp}/elanous-fleet-XXXXXX")\ntrap 'rm -f "$t"' EXIT HUP INT TERM\ncat > "$t"\ngit --git-dir="$repo" fetch --no-tags --no-write-fetch-head "$t" "HEAD:$ref" >/dev/null 2>&1\nactual=$(git --git-dir="$repo" rev-parse --verify "$ref^{commit}")\n[ "$actual" = "$sha" ]\ngit --git-dir="$repo" cat-file -e "$sha^{commit}"\necho "$actual"`;
    const answer = (at.transport ?? sendHqBundle)(host, script, bundle);
    if (answer.status !== 0 || answer.stdout.trim() !== sha) return { ok: false, why: 'hq-fetch-failed' };
    return { ok: true, where: `hq:${host}:${ref}` };
  } catch { return { ok: false, why: 'hq-save-failed' }; }
  finally { if (tmp) rmSync(tmp, { recursive: true, force: true }); }
}
