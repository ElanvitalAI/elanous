// A local gate mirror and the check's commits file are not durable copies.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { withoutGitRepositoryOverrides } from '../../self-implement/gate-remote.js';
import { declaredHqHost } from '../../hq/declaration.js';
import { hqLocalHostName } from '../../hq/hq.js';
import { DEFAULT_HQ_REPO_SEGMENTS } from '../resource-facts/defaults.js';
import { loadRemoteUniversePolicy } from '../../worker/remote-universe.js';

/** True only on a positive answer from the configured forge or a reachable ref at HQ. */
export function checkCommitDurable(sha: string, at: {
  tree?: string;
  run?: typeof spawnSync;
  repoUrl?: () => string;
  hq?: () => string | null;
  localHost?: () => string;
  home?: () => string;
} = {}): boolean {
  const run = at.run ?? spawnSync;
  if (!/^[0-9a-f]{40}$/u.test(sha)) return false;
  try {
    const url = new URL(at.repoUrl ? at.repoUrl() : loadRemoteUniversePolicy().repoUrl);
    const path = /^\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/u.exec(url.pathname);
    if (url.protocol === 'https:' && url.hostname === 'github.com' && path) {
      // A commit at an advertised branch or lightweight tag is retained on GitHub.
      const r = run('git', ['ls-remote', '--refs', '--heads', '--tags', url.href], { encoding: 'utf8', timeout: 12_000, maxBuffer: 16 * 2 ** 20, env: withoutGitRepositoryOverrides({ ...process.env, GIT_TERMINAL_PROMPT: '0' }) });
      if (r.status === 0 && r.stdout) {
        for (const line of r.stdout.split('\n')) {
          const [tip, ref, extra] = line.split('\t');
          if (extra !== undefined || !tip || !/^[0-9a-f]{40}$/u.test(tip) || !/^refs\/(heads|tags)\/[^\s]+$/u.test(ref ?? '')) continue;
          if (tip === sha) return true;
          if (at.tree && run('git', ['-C', at.tree, 'merge-base', '--is-ancestor', sha, tip], { encoding: 'utf8', timeout: 12_000, env: withoutGitRepositoryOverrides(process.env) }).status === 0) return true;
        }
      }
    }
  } catch { /* unknown forge */ }
  try {
    const host = at.hq ? at.hq() : declaredHqHost();
    if (!host || !/^[a-z0-9][a-z0-9.-]*$/iu.test(host)) return false;
    const local = host.toLowerCase() === (at.localHost ? at.localHost() : hqLocalHostName()).toLowerCase();
    // A referenced commit is retained; a dangling object can disappear during HQ GC.
    const args = ['for-each-ref', '--count=1', '--format=%(refname)', `--contains=${sha}`];
    const r = local
      ? run('git', ['--git-dir', join(at.home ? at.home() : homedir(), ...DEFAULT_HQ_REPO_SEGMENTS), ...args], { encoding: 'utf8', timeout: 12_000, env: withoutGitRepositoryOverrides(process.env) })
      : run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', host, `env -u GIT_OBJECT_DIRECTORY -u GIT_ALTERNATE_OBJECT_DIRECTORIES -u GIT_NAMESPACE -u GIT_COMMON_DIR -u GIT_WORK_TREE git --git-dir="$HOME/${DEFAULT_HQ_REPO_SEGMENTS.join('/')}" for-each-ref --count=1 --format='%(refname)' --contains=${sha}`], { encoding: 'utf8', timeout: 12_000 });
    return r.status === 0 && /^refs\/[^\s]+\s*$/u.test(r.stdout);
  } catch { return false; }
}
