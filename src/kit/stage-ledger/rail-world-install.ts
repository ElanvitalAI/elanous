// RAIL-HOSTS-FROM-WORLD-FACTS-1: snapshot the install targets before pinning.
// The rail ledger records the selected hosts and their observed SHAs. A failed
// device leaves the run failed, so the rail door restores the previous pin.
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { ResourceFacts } from '../resource-facts/types.js';
import type { HostInstallCall, HostInstallOutcome } from './rail-desired.js';

export type RailInstallOutcome = HostInstallOutcome & { readonly patchPath?: string };

const HOSTNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u;
const validHost = (host: string) => HOSTNAME.test(host) && !/[\/\\\r\n]|\.\./u.test(host);

export function worldRailTargets(facts: ResourceFacts, localHost: string, selection?: string): string[] {
  const candidates = facts.hosts.filter(host => host.source !== 'default'
    && (host.health === 'healthy' || (host.host === localHost && host.health === 'unknown'))
    && (!host.paid || host.paidApproved));
  const registered = new Set(candidates.map(host => host.host));
  const requested = selection?.trim();
  const targets = requested && requested !== 'all'
    ? requested.split(/\s+/u).map(host => host === 'local' ? localHost : host)
    : [...registered];
  for (const host of targets) {
    if (!validHost(host)) throw new Error(`invalid host ${JSON.stringify(host)}`);
    if (!registered.has(host)) throw new Error(`host ${host} is not an eligible world-facts rail target`);
  }
  if (!targets.length) throw new Error('world facts have no eligible rail targets');
  return [...new Set(targets)];
}

const exec = promisify(execFile);
const shellArg = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

type RailCommand = (argv: readonly [string, ...string[]], timeout?: number) => Promise<string>;

/** Save tracked modifications before resetting the dedicated checkout. Untracked files are never removed. */
export async function preserveDirtyRailCheckout(run: RailCommand, checkout: string): Promise<string | undefined> {
  const status = await run(['git', '-C', checkout, 'status', '--porcelain', '--untracked-files=no']);
  if (!status.trim()) return undefined;
  if (status.split('\n').some(line => line.length >= 2 && line[0] !== ' ' && line[1] !== ' ')) {
    throw new Error('cannot preserve overlapping staged and unstaged changes as one patch; save them before retrying');
  }
  const script = `set -eu
umask 077
if ! git -C "$1" diff --no-renames --name-only --diff-filter=D -z HEAD | xargs -0 sh -c '
  checkout=$1; shift
  for path do
    if [ -e "$checkout/$path" ] || [ -L "$checkout/$path" ]; then exit 1; fi
  done
' rail-check "$1"; then
  echo 'untracked files may obstruct restoration; move them before retrying' >&2
  exit 1
fi
patch_dir=$(mktemp -d "$HOME/source/rail-edge-dirty-XXXXXX")
patch="$patch_dir/changes.patch"
if ! git -C "$1" diff --binary HEAD > "$patch" || [ ! -s "$patch" ]; then
  echo 'could not preserve tracked changes' >&2
  exit 1
fi
git -C "$1" reset --hard HEAD >/dev/null
printf '%s\\n' "$patch"`;
  return (await run(['sh', '-c', script, 'rail-preserve', checkout])).trim();
}

// A dedicated checkout survives installs because self-update records its source.
export const RAIL_EDGE_CHECKOUT = 'source/elanous-rail-edge';

/** Device transport for the pinned install binding. SSH carries one argv at a time. */
export function createRailInstallDevice(localHost: string, pinRepo: string | undefined, boundary?: {
  origin: () => Promise<string>;
  run: (host: string, argv: readonly [string, ...string[]], timeout?: number) => Promise<string>;
}) {
  const checkout = RAIL_EDGE_CHECKOUT;
  let origin: Promise<string> | undefined;
  const readOrigin = async () => {
    if (!pinRepo) throw new Error('world-host install requires --pin-repo');
    const result = await exec('git', ['-C', pinRepo, 'remote', 'get-url', 'origin'], { timeout: 15_000 })
      .catch(() => { throw new Error('could not read the pin repo origin URL'); });
    const url = result.stdout.trim();
    if (!url) throw new Error('pin repo has no origin URL');
    return url;
  };

  return async ({ host, sha, env }: HostInstallCall): Promise<RailInstallOutcome> => {
    const run = async (argv: readonly [string, ...string[]], timeout = 30_000) => {
      const [bin, ...args] = argv;
      if (boundary) return boundary.run(host, argv, timeout);
      try {
        if (host === localHost) return (await exec(bin, args, { cwd: homedir(), timeout })).stdout;
        return (await exec('ssh', ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '--', host,
          argv.map(shellArg).join(' ')], { timeout })).stdout;
      } catch (error) {
        // execFile includes argv in errors. Keep origin and environment values out of receipts.
        const code = (error as { code?: string | number; signal?: string }).code
          ?? (error as { signal?: string }).signal ?? 'unknown error';
        throw new Error(`${bin === 'env' ? 'self-update' : bin} failed (${code})`);
      }
    };
    let patchPath: string | undefined;
    try {
      if (!validHost(host)) throw new Error(`invalid host ${JSON.stringify(host)}`);
      const url = await (origin ??= boundary ? boundary.origin() : readOrigin());
      const existing = await run(['git', '-C', checkout, 'rev-parse', '--git-dir']).catch(() => null);
      if (existing === null) {
        await run(['git', 'clone', '--no-checkout', '--filter=blob:none', '--', url, checkout], 180_000);
      } else {
        try { patchPath = await preserveDirtyRailCheckout(run, checkout); }
        catch { throw new Error('rail dirty checkout preservation failed; save its changes and retry'); }
      }
      await run(['git', '-C', checkout, 'fetch', '--', url, 'main'], 180_000);
      await run(['git', '-C', checkout, 'checkout', '--detach', sha], 120_000);
      const head = (await run(['git', '-C', checkout, 'rev-parse', 'HEAD'])).trim();
      if (head !== sha) throw new Error(`checkout SHA mismatch: ${head}`);
      await run(['bun', 'install', '--cwd', checkout, '--frozen-lockfile'], 180_000);
      await run(['bun', 'install', '--cwd', `${checkout}/apps/pwa`, '--frozen-lockfile'], 180_000);
      await run(['env', `ELANOUS_ACTOR=${env.ELANOUS_ACTOR ?? ''}`, `ELANOUS_WHY=${env.ELANOUS_WHY ?? ''}`,
        'ELANOUS_INSTALL_INTERACTIVE=1', 'ELANOUS_INSTALL_ANSWER=y', 'ELANOUS_INSTALL_SETUP_EXEC=/usr/bin/true',
        // Run the pinned updater outside current. It survives a broken package and
        // enforces the health check even when the prior CLI predates this gate.
        'bun', `${checkout}/bin/elanous.mjs`, 'self-update', '--from', checkout, '--dev', '--restart'], 800_000);
      const installedSha = (await run(['eln', '--version'])).trim().split(/\s+/u).at(-1) || null;
      return { ok: installedSha === sha, installedSha, ...(patchPath ? { patchPath } : {}), ...(installedSha === sha ? {} : { detail: 'installed SHA mismatch' }) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, installedSha: null, detail: message, ...(patchPath ? { patchPath } : {}) };
    }
  };
}
