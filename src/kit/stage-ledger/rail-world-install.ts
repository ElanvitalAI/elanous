// RAIL-HOSTS-FROM-WORLD-FACTS-1: snapshot the install targets before pinning.
// The rail ledger records the selected hosts and their observed SHAs. A failed
// local host or a failing majority of remotes leaves the run failed, so the rail door
// restores the previous pin; a failing remote minority is isolated (rail-ledger-cli
// worldInstallVerdict · RAIL-INSTALL-FAIL-NO-REASON).
import { PWA_BUILD_MARKER } from '../../cli/pwa-build.js';
import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { opsNumber, policiesDir, withOpsValues } from '../ops-values/reader.js';
import type { HostFact, ResourceFacts } from '../resource-facts/types.js';
import type { HostInstallCall, HostInstallOutcome } from './rail-desired.js';

/** `transportRc` = ssh's own exit code (255 · the host did not answer) — set only by the ssh transport, never parsed from text. */
export type RailInstallOutcome = HostInstallOutcome & { readonly patchPath?: string; readonly transportRc?: number;
  /** The commit the host's web screen was built from · null = no readable marker. */
  readonly screenSha?: string | null };

/** One device step that failed: the step's exit code and whether ssh carried it (rc 255 over ssh = transport, not the step). */
class RailStepError extends Error {
  constructor(message: string, readonly code: string | number, readonly viaSsh: boolean, readonly over?: string) { super(message); }
}

const HOSTNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u;
const validHost = (host: string) => HOSTNAME.test(host) && !/[\/\\\r\n]|\.\./u.test(host);

/** INSTALL-REACHES-SHORT-DISK: its last check failed, and only on the disk (12-24: a spot stayed on an old build for hours). It has no hold in its row. */
const failedOnlyOnDisk = (host: HostFact): boolean => {
  const failed = host.readiness?.failed ?? [];
  return /^(?:registry health degraded|not ready: )/u.test(host.note ?? '') && failed.length > 0 && failed.every(check => check === 'disk');
};

/** A world-facts host the rail may touch: registered (not a default) · healthy (the local host may be unknown) · paid only if approved.
 *  DISK-HOLD-STILL-INSTALLS: a host reserved only for its disk still takes the install while the install fits (12-24 minih stayed two builds behind).
 *  RAIL-UPDATE-ALL-PARTIAL-HOSTS: els update-all reads the same rule — a host outside it holds «ghost tabs», not update targets. */
export function worldRailEligible(host: HostFact, localHost: string): boolean {
  return host.source !== 'default'
    && (host.health === 'healthy' || (host.health === 'reserved' && (host.heldForDisk === true || failedOnlyOnDisk(host)) && typeof host.diskFreeMb === 'number' && host.diskFreeMb >= opsNumber('rail-install.yaml#held_disk_free_gb') * 1024)
      || (host.host === localHost && host.health === 'unknown'))
    && (!host.paid || host.paidApproved === true);
}

/** A named host that cannot take an install now is left out and told to `skipped`: one sick server must not stop the others. HQ is never left out. */
export function worldRailTargets(facts: ResourceFacts, localHost: string, selection?: string, skipped?: (host: string) => void, leaveOut: readonly string[] = []): string[] {
  const out = (host: HostFact) => leaveOut.includes(host.host) && host.host !== localHost && !host.hq;
  if (!selection?.trim() || selection.trim() === 'all') for (const host of facts.hosts) if (out(host) && worldRailEligible(host, localHost)) skipped?.(host.host);
  const candidates = facts.hosts.filter(host => worldRailEligible(host, localHost) && !out(host));
  const registered = new Set(candidates.map(host => host.host));
  const requested = selection?.trim();
  const targets = requested && requested !== 'all'
    ? requested.split(/\s+/u).map(host => host === 'local' ? localHost : host)
    : [...registered];
  const known = new Map(facts.hosts.map(host => [host.host, host]));
  for (const host of [...targets]) {
    if (!validHost(host)) throw new Error(`invalid host ${JSON.stringify(host)}`);
    if (registered.has(host)) continue;
    if (skipped && known.has(host) && host !== localHost && !known.get(host)!.hq) { skipped(host); targets.splice(targets.indexOf(host), 1); }
    else throw new Error(`host ${host} is not an eligible world-facts rail target`);
  }
  if (!targets.length) throw new Error('world facts have no eligible rail targets');
  return [...new Set(targets)];
}

/** `rail-install.yaml#leave_out`: servers the rail passes by. An operator sets it with an end time, so one bad server never needs the whole rail off. */
export function railLeaveOut(stateRoot?: string): string[] {
  const doc = withOpsValues('rail-install.yaml', parse(readFileSync(join(policiesDir(), 'rail-install.yaml'), 'utf8')), { stateRoot }) as { leave_out?: unknown };
  return String(doc.leave_out ?? '').split(/[\s,]+/u).filter(host => host && host !== 'none');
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
# A clone that nobody ever filled: no file was written, so there is nothing to save.
if [ "$(ls -A "$1")" = .git ] && [ -z "$(git -C "$1" ls-files | head -1)" ]; then
  git -C "$1" reset --hard HEAD >/dev/null
  exit 0
fi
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
  return (await run(['sh', '-c', script, 'rail-preserve', checkout], 120_000)).trim() || undefined;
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

/**
 * RAIL-INSTALL-BOX: one install step cannot take a server down. 12-23 08:53: a clone on five GCP spots called itself ~480 times and held
 * all 62 GB; HQ had given up after 180 s, but nothing on the server ended it. The step runs in its own process group on the server, and the
 * group ends there when it is over its time, its memory or its number of processes — also after HQ is gone. What a finished step leaves in
 * its group has a few seconds, under the same limits, and is ended (services start through systemd or launchd, in groups of their own). Plain bash and ps: Linux and macOS.
 */
const STEP_BOX = `secs=$1 procs=$2 pct=$3; shift 3
if [ -r /proc/meminfo ]; then total=$(awk '/^MemTotal:/{print int($2/1024)}' /proc/meminfo); else total=$(($(sysctl -n hw.memsize)/1048576)); fi
max=$((total*pct/100)); set -m; "$@" & c=$!; set +m; end=$((SECONDS+secs)); nap=0.1; left=
finish() { for sig in TERM TERM TERM KILL KILL; do kill -$sig -- -$c 2>/dev/null || break; sleep 0.5; done; }
while kill -0 -- -$c 2>/dev/null; do
  sleep $nap; [ $SECONDS -lt 3 ] || nap=1
  read -r n mb <<< "$(ps -axo pgid=,rss= | awk -v g=$c '$1==g{n++;m+=$2}END{print n+0,int(m/1024)}')"
  why=; [ $SECONDS -lt $end ] || why="time $secs s"
  [ "$mb" -le $max ] || why="memory $mb of $max MB"
  [ "$n" -le $procs ] || why="processes $n of $procs"
  if [ -z "$why" ]; then
    kill -0 $c 2>/dev/null || left=$((left+1))
    [ "\${left:-0}" -lt 5 ] || finish
    continue
  fi
  finish; echo "RAIL_BOX over $why" >&2; exit 125
done
wait $c`;

export function boxedStep(argv: readonly [string, ...string[]], timeoutMs: number): readonly [string, ...string[]] {
  const seconds = Math.max(1, Math.floor(timeoutMs / 1000) - 3); // before HQ's own limit, so that the reason still arrives
  return ['bash', '-c', STEP_BOX, 'rail-box', String(seconds), String(opsNumber('rail-install.yaml#box.max_processes')),
    String(opsNumber('rail-install.yaml#box.memory_percent')), ...argv];
}

/** Ensure a server can read the selected commit before any host switches builds. The gate-check door sends only missing objects. */
export async function prepareRailSource(host: string, sha: string, pinRepo: string, boundary?: {
  origin: string; runner: { local: (cmd: string, args: string[], cwd: string, options: { env: NodeJS.ProcessEnv }) => Promise<import('../../self-implement/gate-remote.js').ExecResult>; ssh: (host: string, script: string) => Promise<import('../../self-implement/gate-remote.js').SshResult> };
  timeoutMs?: number;
}): Promise<RailInstallOutcome> {
  if (!validHost(host) || !/^[a-f0-9]{40}$/u.test(sha)) return { ok: false, installedSha: null, detail: 'invalid source target' };
  try {
    const deadline = Date.now() + (boundary?.timeoutMs ?? opsNumber('rail-install.yaml#send_source_seconds') * 1000);
    const remaining = () => { const ms = deadline - Date.now(); if (ms <= 0) throw new Error('source preparation timed out'); return ms; };
    const { pushGateRefsAsync, withoutGitRepositoryOverrides } = await import('../../self-implement/gate-remote.js');
    const command = (cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) => new Promise<{ rc: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      // Kill the whole transport group, including git's ssh child, when this host's deadline expires.
      const timer = setTimeout(() => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch {} } }, remaining());
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', rc => { clearTimeout(timer); resolve({ rc, stdout, stderr }); });
    });
    const transport = boundary?.runner ?? {
      local: (cmd: string, args: string[], cwd: string, options: { env: NodeJS.ProcessEnv }) => command(cmd, args, cwd, withoutGitRepositoryOverrides(options.env)),
      ssh: (target: string, script: string) => command('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', target, 'sh', '-c', shellArg(script)], '/tmp'),
    };
    const bounded = async <T>(promise: Promise<T>): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // A silent host cannot hold the entire install past its source preparation deadline.
      try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('source preparation timed out')), remaining()); })]); }
      finally { if (timer) clearTimeout(timer); }
    };
    const runner = {
      local: (cmd: string, args: string[], cwd: string, options: { env: NodeJS.ProcessEnv }) => bounded(transport.local(cmd, args, cwd, options)),
      ssh: (target: string, script: string) => bounded(transport.ssh(target, script)),
    };
    const url = boundary?.origin ?? (await exec('git', ['-C', pinRepo, 'remote', 'get-url', 'origin'], { timeout: Math.min(15_000, remaining()), killSignal: 'SIGKILL' })).stdout.trim();
    const source = await runner.ssh(host, `git ls-remote --get-url ${shellArg(url)}\n`);
    if (source.rc !== 0) throw new Error('source copy unavailable');
    const mirror = String(source.stdout).trim().replace(/^file:\/\//u, '');
    if (!/^(?:\/|~\/|\.?\/?)[A-Za-z0-9._\/-]+$/u.test(mirror) || mirror.split('/').includes('..')) {
      // A forge-backed host has no local mirror. Fill its dedicated checkout, without switching it.
      const checkout = shellArg(RAIL_EDGE_CHECKOUT);
      // Asked for a commit it does not have, a partial clone fetches it by itself WITHOUT saying what it has, and gets every commit and tree
      // again: 85 MB and 26 s on a large checkout, over the minute when busy (12-24, two installs). A fetch that says so takes 4 s.
      const has = `GIT_NO_LAZY_FETCH=1 git -C ${checkout} cat-file -e ${sha}^{commit}`;
      // Only a copy that is partial already is asked for fewer files: that option makes a full copy partial. A server where the short way fails gets the old one.
      const short = `{ p=$(git -C ${checkout} config --get-regexp '[.]promisor$'); GIT_NO_LAZY_FETCH=1 git -C ${checkout} fetch --no-tags --no-write-fetch-head \${p:+--filter=blob:none} -- ${shellArg(url)} ${sha}; }`;
      const cmd = `git -C ${checkout} rev-parse --git-dir >/dev/null 2>&1 || git clone --no-checkout --filter=blob:none -- ${shellArg(url)} ${checkout}; ${has} 2>/dev/null || ${short} || git -C ${checkout} fetch -- ${shellArg(url)} ${sha}; ${has}\n`;
      if ((await runner.ssh(host, cmd)).rc !== 0) throw new Error('source copy could not receive the commit');
      return { ok: true, installedSha: sha };
    }
    const path = mirror.startsWith('~/') ? `"$HOME"/${shellArg(mirror.slice(2))}` : shellArg(mirror);
    const has = async () => (await runner.ssh(host, `git -C ${path} cat-file -e ${sha}^{commit}\n`)).rc === 0;
    if (!await has()) {
      const push = await pushGateRefsAsync(runner, { repo: pinRepo, host, mirror, pushTarget: `${host}:${mirror.startsWith('~/') ? mirror.slice(2) : mirror}`, shas: [sha] });
      if (push.rc !== 0 || !await has()) throw new Error('source copy could not receive the commit');
    }
    return { ok: true, installedSha: sha };
  } catch (error) {
    return { ok: false, installedSha: null, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Told to the other servers only: they have no canary ledger. Unread = not told, and then they delete nothing. */
function provenVersions(read?: () => readonly string[]): string[] {
  try { const good = read?.() ?? []; return good.length ? [`ELANOUS_PROVEN_VERSIONS=${good.slice(0, 200).join(',')}`] : []; } catch { return []; }
}

/** Device transport for the pinned install binding. SSH carries one argv at a time. */
export function createRailInstallDevice(localHost: string, pinRepo: string | undefined, boundary?: {
  origin: () => Promise<string>;
  run: (host: string, argv: readonly [string, ...string[]], timeout?: number) => Promise<string>;
}, transport: { readonly sshCommand?: string; readonly restMs?: number; /** versions the fleet finished work on, newest first: a server keeps the newest it has */ readonly proven?: () => readonly string[] } = {}) {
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
          remoteStepScript(boxedStep(argv, timeout))], { timeout })).stdout;
      } catch (error) {
        // execFile includes argv in errors. Keep origin and environment values out of receipts.
        const code = (error as { code?: string | number; signal?: string }).code
          ?? (error as { signal?: string }).signal ?? 'unknown error';
        const over = /^RAIL_BOX over (.{1,60})$/mu.exec(String((error as { stderr?: unknown }).stderr ?? ''))?.[1];
        const printed = bin === 'env' ? String((error as { stdout?: unknown }).stdout ?? '') + String((error as { stderr?: unknown }).stderr ?? '') : '';
        const short = /not enough disk for a build: [^"\n]{1,160}/u.exec(printed)?.[0];
        throw new RailStepError(`${bin === 'env' ? 'self-update' : bin} failed (${code})${printed.includes('PWA 빌드 실패') ? ' · the web screen did not build' : ''}${short ? ` · ${short}` : ''}${over ? ` · over the install limit: ${over}` : ''}`, code, host !== localHost, over);
      }
    };
    let patchPath: string | undefined;
    try {
      if (!validHost(host)) throw new Error(`invalid host ${JSON.stringify(host)}`);
      const url = await (origin ??= boundary ? boundary.origin() : readOrigin());
      const existing = await run(['git', '-C', checkout, 'rev-parse', '--git-dir']).catch(() => null);
      if (existing === null) {
        // A spot reads this URL from a mirror on its own disk (spot-source.sh). That mirror is shallow, and a partial clone of a shallow
        // repository looks for the missing parents by starting `git fetch` inside `git fetch` without end. A local copy needs no filter.
        const source = (await run(['git', 'ls-remote', '--get-url', url])).trim();
        const local = source.startsWith('file:') || !/^(?:[a-z][a-z0-9+.-]*:\/\/|[^/]+:)/iu.test(source);
        await run(['git', 'clone', '--no-checkout', ...(local ? [] : ['--filter=blob:none']), '--', url, checkout], 180_000);
      } else {
        try { patchPath = await preserveDirtyRailCheckout(run, checkout); }
        catch (error) {
          if (error instanceof RailStepError && error.viaSsh && (error.code === 255 || error.over)) throw error; // the host or the limit, not the checkout
          throw new Error('rail dirty checkout preservation failed; save its changes and retry');
        }
      }
      // INSTALL-GETS-THE-COMMIT: a spot reads a copy of the source on its own disk. HQ sends commits there for checks, and that copy's `main` does
      // not move. On 12-23 five of twenty servers missed an install whose commit was in their copy. So the commit is asked for by name, and a
      // server whose copy does not have it yet asks again for a while. The other servers do not wait for it.
      const has = () => run(['git', '-C', checkout, 'cat-file', '-e', `${sha}^{commit}`]).then(() => true, (error: unknown) => {
        if (error instanceof RailStepError && (error.over || error.viaSsh && error.code === 255)) throw error; // the limit or the host
        return false;
      });
      // INSTALL-FETCHES-ONLY-A-MISSING-COMMIT: the preparation has usually brought the commit. A fetch of `main` then brings nothing, but git
      // still walks the whole history to check it: on 12-24 msb1 missed two installs in a row over that walk, with the commit in place.
      if (!await has()) await run(['git', '-C', checkout, 'fetch', '--', url, 'main'], 180_000);
      const rests = Math.ceil(opsNumber('rail-install.yaml#source_wait_seconds') / 15);
      for (let i = 0; !await has(); i++) {
        await run(['git', '-C', checkout, 'fetch', '--', url, sha], 60_000).catch(() => '');
        if (await has()) break;
        if (i >= rests) throw new Error('its copy of the source does not have this commit: replace the server');
        // let the host settle between install transport attempts (policy rest, 15 s by default)
        await new Promise(done => setTimeout(done, transport.restMs ?? 15_000));
      }
      await run(['git', '-C', checkout, 'checkout', '--detach', sha], 120_000);
      const head = (await run(['git', '-C', checkout, 'rev-parse', 'HEAD'])).trim();
      if (head !== sha) throw new Error(`checkout SHA mismatch: ${head}`);
      await run(['bun', 'install', '--cwd', checkout, '--frozen-lockfile'], 180_000);
      await run(['bun', 'install', '--cwd', `${checkout}/apps/pwa`, '--frozen-lockfile'], 180_000);
      await run(['env', `ELANOUS_ACTOR=${env.ELANOUS_ACTOR ?? ''}`, `ELANOUS_WHY=${env.ELANOUS_WHY ?? ''}`, ...(host === localHost ? [] : provenVersions(transport.proven)),
        'ELANOUS_INSTALL_INTERACTIVE=1', 'ELANOUS_INSTALL_ANSWER=y', 'ELANOUS_INSTALL_SETUP_EXEC=/usr/bin/true',
        // Run the pinned updater outside current. It survives a broken package and
        // enforces the health check even when the prior CLI predates this gate.
        'bun', `${checkout}/bin/elanous.mjs`, 'self-update', '--from', checkout, '--dev', '--restart'], 800_000);
      const installedSha = (await run(['eln', '--version'])).trim().split(/\s+/u).at(-1) || null;
      // Verify ancestry in the host's checkout; a concurrent self-update may have advanced it.
      let verified = installedSha === sha;
      if (!verified && installedSha && /^[a-f0-9]{40}$/iu.test(installedSha)) {
        if (!await run(['git', '-C', checkout, 'cat-file', '-e', `${installedSha}^{commit}`]).then(() => true, () => false))
          await run(['git', '-C', checkout, 'fetch', '--', url, installedSha], 60_000).catch(() => '');
        verified = await run(['git', '-C', checkout, 'merge-base', '--is-ancestor', sha, installedSha]).then(() => true, () => false);
      }
      // The updater installs with the web screen it already had when the new one does not build, and still ends rc 0.
      const marker = await run(['cat', `${checkout}/apps/pwa/out/${PWA_BUILD_MARKER}`]).catch(() => '');
      const screenSha = /"commit":\s*"([0-9a-f]{40})"/u.exec(marker)?.[1] ?? null;
      return { ok: verified, installedSha, screenSha, ...(patchPath ? { patchPath } : {}), ...(verified ? {} : { detail: 'installed SHA mismatch' }) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const transport = error instanceof RailStepError && error.viaSsh && error.code === 255;
      // A fetch or a `bun install` on a full disk only says that it failed. The disk is asked, so that the rail's reason names it.
      const need = opsNumber('rail-install.yaml#short_disk_min_free_gb');
      const freeGb = transport || message.includes('not enough disk') ? NaN
        : Number((await run(['df', '-Pk', '.']).catch(() => '')).trim().split('\n').at(-1)?.split(/\s+/u)[3] || NaN) / 1024 ** 2;
      const detail = freeGb < need ? `${message} · not enough disk for a build: ${freeGb.toFixed(1)} GB free, ${need} GB needed. The version it runs is unchanged` : message;
      return { ok: false, installedSha: null, detail, ...(patchPath ? { patchPath } : {}), ...(transport ? { transportRc: 255 } : {}) };
    }
  };
}
