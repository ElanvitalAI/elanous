// RAIL-HOSTS-FROM-WORLD-FACTS-1: snapshot the install targets before pinning.
// The rail ledger records the selected hosts and their observed SHAs. A failed
// local host or a failing majority of remotes leaves the run failed, so the rail door
// restores the previous pin; a failing remote minority is isolated (rail-ledger-cli
// worldInstallVerdict · RAIL-INSTALL-FAIL-NO-REASON).
import { PWA_BUILD_MARKER } from '../../cli/pwa-build.js';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { HostFact, ResourceFacts } from '../resource-facts/types.js';
import type { HostInstallCall, HostInstallOutcome } from './rail-desired.js';

/** `transportRc` = ssh's own exit code (255 · the host did not answer) — set only by the ssh transport, never parsed from text. */
export type RailInstallOutcome = HostInstallOutcome & { readonly patchPath?: string; readonly transportRc?: number;
  /** The commit the host's web screen was built from · null = no readable marker. */
  readonly screenSha?: string | null };

/** One device step that failed: the step's exit code and whether ssh carried it (rc 255 over ssh = transport, not the step). */
class RailStepError extends Error {
  constructor(message: string, readonly code: string | number, readonly viaSsh: boolean) { super(message); }
}

const HOSTNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u;
const validHost = (host: string) => HOSTNAME.test(host) && !/[\/\\\r\n]|\.\./u.test(host);

/** A world-facts host the rail may touch: registered (not a default) · healthy (the local host may be unknown) · paid only if approved.
 *  RAIL-UPDATE-ALL-PARTIAL-HOSTS: els update-all reads the same rule — a host outside it holds «ghost tabs», not update targets. */
export function worldRailEligible(host: HostFact, localHost: string): boolean {
  return host.source !== 'default'
    && (host.health === 'healthy' || (host.host === localHost && host.health === 'unknown'))
    && (!host.paid || host.paidApproved === true);
}

export function worldRailTargets(facts: ResourceFacts, localHost: string, selection?: string): string[] {
  const candidates = facts.hosts.filter(host => worldRailEligible(host, localHost));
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

/**
 * The remote side of one device step. r1b m2: ssh passes the remote command's own exit code through, so a remote 255 would read as
 * «the host did not answer». The remote command's 255 is folded to 254 — a 255 the device sees is then ssh's own (transport).
 */
export function remoteStepScript(argv: readonly [string, ...string[]]): string {
  return `${argv.map(shellArg).join(' ')}; rc=$?; [ "$rc" = 255 ] && rc=254; exit $rc`;
}

/** Device transport for the pinned install binding. SSH carries one argv at a time. */
export function createRailInstallDevice(localHost: string, pinRepo: string | undefined, boundary?: {
  origin: () => Promise<string>;
  run: (host: string, argv: readonly [string, ...string[]], timeout?: number) => Promise<string>;
}, transport: { readonly sshCommand?: string } = {}) {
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
        return (await exec(transport.sshCommand ?? 'ssh', ['-n', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
          // RAIL-LEFT-HOSTS: a host that stops answering in the middle of a step leaves this rail in 30 s, not at the step's 800 s limit.
          '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=3', '--', host,
          remoteStepScript(argv)], { timeout })).stdout;
      } catch (error) {
        // execFile includes argv in errors. Keep origin and environment values out of receipts.
        const code = (error as { code?: string | number; signal?: string }).code
          ?? (error as { signal?: string }).signal ?? 'unknown error';
        const printed = bin === 'env' ? String((error as { stdout?: unknown }).stdout ?? '') + String((error as { stderr?: unknown }).stderr ?? '') : '';
        throw new RailStepError(`${bin === 'env' ? 'self-update' : bin} failed (${code})${printed.includes('PWA 빌드 실패') ? ' · the web screen did not build' : ''}`, code, host !== localHost);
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
        catch (error) {
          if (error instanceof RailStepError && error.viaSsh && error.code === 255) throw error; // the host went away, not the checkout
          throw new Error('rail dirty checkout preservation failed; save its changes and retry');
        }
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
      // Verify ancestry in the host's checkout; a concurrent self-update may have advanced it.
      let verified = installedSha === sha;
      if (!verified && installedSha && /^[a-f0-9]{40}$/iu.test(installedSha)) {
        verified = await run(['git', '-C', checkout, 'merge-base', '--is-ancestor', sha, installedSha]).then(() => true, () => false);
      }
      // The updater installs with the web screen it already had when the new one does not build, and still ends rc 0.
      const marker = verified ? await run(['cat', `${checkout}/apps/pwa/out/${PWA_BUILD_MARKER}`]).catch(() => '') : '';
      const screenSha = /"commit":\s*"([0-9a-f]{40})"/u.exec(marker)?.[1] ?? null;
      return { ok: verified, installedSha, ...(verified ? { screenSha } : {}), ...(patchPath ? { patchPath } : {}), ...(verified ? {} : { detail: 'installed SHA mismatch' }) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const transport = error instanceof RailStepError && error.viaSsh && error.code === 255;
      return { ok: false, installedSha: null, detail: message, ...(patchPath ? { patchPath } : {}), ...(transport ? { transportRc: 255 } : {}) };
    }
  };
}
