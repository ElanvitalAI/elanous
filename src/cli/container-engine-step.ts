import { spawn } from 'node:child_process';
import { buildWslDockerPrerequisiteScript, buildWslDockerRepositoryScript } from './machine-wsl-setup.js';

/**
 * APPS-ENGINE-STEP-ALONE: Docker Engine with compose inside an Ubuntu or Debian system (WSL 2 or Linux), and nothing else.
 *
 * Observe: `probeContainerEngine` reads and changes nothing. Judge: every refusal has a place (`at`) and one plain sentence.
 * Heal: a step that fails takes back what it added; what it could not take back is named in `left`.
 * It installs no WSL and no Linux system, never restarts Windows, never replaces an engine or Docker Desktop, and opens no port.
 */
export type ContainerPlatform = 'wsl' | 'linux';

export type ContainerEngineState = 'ready' | 'absent' | 'present-not-answering' | 'shim-not-answering'
  | 'unsupported-system' | 'no-wsl' | 'no-distribution'
  /** WSL gave no answer in time: what is there is not known, which is not the same as nothing. */
  | 'wsl-silent'
  /** The person's system has a name this step does not pass on to Windows. */
  | 'strange-name';

export interface ContainerEngineProbe {
  readonly state: ContainerEngineState;
  readonly version?: string;
  readonly compose: boolean;
  readonly distribution?: string;
  readonly user?: string;
  /** Where the engine on this system comes from: decides which compose package fits. */
  readonly source?: 'docker' | 'distribution' | 'other';
  readonly systemd?: boolean;
}

export type ContainerEngineStep = 'prerequisites' | 'repository' | 'packages' | 'service-start' | 'verify';

export type ContainerEngineResult =
  | { readonly ok: true; readonly state: 'planned'; readonly packages: readonly string[]; readonly downloadMb: number; readonly diskMb: number; readonly text: string }
  | { readonly ok: true; readonly state: 'ready'; readonly installed: readonly string[]; readonly version: string; readonly compose: true }
  | { readonly ok: true; readonly state: 'removed'; readonly removed: readonly string[]; readonly left: readonly string[] }
  | { readonly ok: false; readonly at: ContainerEngineStep; readonly code: ContainerEngineTrouble; readonly reason: string; readonly retryable: boolean; readonly left: readonly string[] };

/** Why it stopped, for a screen that says it in the person's own language. */
export type ContainerEngineTrouble = 'no-linux' | 'wsl-silent' | 'strange-name' | 'unsupported' | 'other-docker' | 'systemd' | 'slow' | 'password' | 'space' | 'busy' | 'in-use' | 'offline' | 'step';

export interface ContainerCommandResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly errorCode?: string;
}

export interface ContainerCommandOptions {
  readonly input?: string;
  readonly timeoutMs: number;
  readonly onLine?: (line: string) => void;
  readonly env?: NodeJS.ProcessEnv;
}

export type ContainerCommandRunner = (command: string, args: readonly string[], options: ContainerCommandOptions) => Promise<ContainerCommandResult>;

export interface ContainerEngineInput {
  readonly platform: ContainerPlatform;
  readonly distribution?: string;
  readonly onLine?: (line: string) => void;
  readonly run?: ContainerCommandRunner;
  /** Linux only: is this process root already? */
  readonly root?: boolean;
  /** Linux only: a terminal is there, so sudo may ask for the password. */
  readonly interactive?: boolean;
}

export const CONTAINER_ENGINE_PACKAGES = ['docker-ce', 'docker-ce-cli', 'containerd.io', 'docker-buildx-plugin', 'docker-compose-plugin'] as const;
const COMPOSE_PACKAGE = { docker: 'docker-compose-plugin', distribution: 'docker-compose-v2' } as const;
/** Read in Docker's own package list for Ubuntu 24.04 and 22.04 on 2026-12-30: 83 MB to fetch, 336 MB on disk. */
const FULL_SIZE = { downloadMb: 85, diskMb: 340 }; // not-policy: a measured fact that is shown to the person
const COMPOSE_SIZE = { downloadMb: 9, diskMb: 35 }; // not-policy: a measured fact that is shown to the person

const RECORD_FOLDER = '/var/lib/elanous/container-engine';
const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const USER = /^[a-z_][a-z0-9_-]{0,31}$/;

const SECONDS = { probe: 60, prerequisites: 300, repository: 120, packages: 900, service: 90, verify: 90 }; // not-policy: upper bounds; each one is named in the reason when it is reached

export function runContainerCommand(command: string, args: readonly string[], options: ContainerCommandOptions): Promise<ContainerCommandResult> {
  return new Promise(resolve => {
    const child = spawn(command, [...args], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...(options.env ?? process.env), WSL_UTF8: '1' } });
    let stdout = '';
    let stderr = '';
    let rest = '';
    let timedOut = false;
    // wait-reason: the outer bound for a command whose own bound inside Linux did not end it
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, options.timeoutMs);
    const finish = (result: { status: number | null; errorCode?: string }) => {
      clearTimeout(timer);
      if (rest) options.onLine?.(rest);
      rest = '';
      resolve({ ...result, stdout, stderr });
    };
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop() ?? '';
      for (const line of lines) options.onLine?.(line);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', error => finish({ status: null, errorCode: (error as NodeJS.ErrnoException).code ?? 'UNKNOWN' }));
    child.on('close', status => finish(timedOut ? { status: 124 } : { status }));
    // A program that ends before it read everything closes the pipe; its exit code tells the story.
    child.stdin.on('error', () => {});
    child.stdin.end(options.input ?? '');
  });
}

interface Target {
  readonly distribution?: string;
  guest(script: string, seconds: number, as: 'user' | 'root', loud?: boolean): Promise<ContainerCommandResult>;
}

/** The script goes in through stdin, so no quote or dollar sign passes the Windows command line. */
function target(input: ContainerEngineInput, distribution?: string): Target {
  const run = input.run ?? runContainerCommand;
  return {
    ...(distribution ? { distribution } : {}),
    guest: (script, seconds, as, loud = false) => {
      const inner = ['/usr/bin/timeout', '--kill-after=10', String(seconds), '/bin/bash', '-s'];
      const options = { input: `${script}\n`, timeoutMs: (seconds + 30) * 1000, ...(loud && input.onLine ? { onLine: input.onLine } : {}) }; // not-policy: seconds to milliseconds plus slack for the inner bound
      if (input.platform === 'wsl') {
        return run('wsl.exe', ['--distribution', distribution!, ...(as === 'root' ? ['--user', 'root'] : []), '--exec', ...inner], options);
      }
      const root = input.root ?? process.getuid?.() === 0;
      if (as === 'user' || root) return run(inner[0]!, inner.slice(1), options);
      return run('sudo', [...(input.interactive ? [] : ['-n']), ...inner], options);
    },
  };
}

const clean = (value: string) => value.replace(/\0/g, '').replace(/^\uFEFF/, '');

async function findDistribution(input: ContainerEngineInput): Promise<{ distribution: string } | { state: 'no-wsl' | 'no-distribution' | 'wsl-silent' | 'strange-name' }> {
  const run = input.run ?? runContainerCommand;
  const options = { timeoutMs: SECONDS.probe * 1000 }; // not-policy: seconds to milliseconds
  const list = await run('wsl.exe', ['--list', '--quiet'], options);
  if (list.errorCode) return { state: 'no-wsl' };
  if (list.status === 0) {
    // The default one stands first. Docker Desktop's own systems are not the person's.
    const names = clean(list.stdout).split(/\r?\n/).map(name => name.trim()).filter(name => name && !name.toLowerCase().startsWith('docker-desktop'));
    const found = input.distribution
      ? names.find(name => name.toLowerCase() === input.distribution!.toLowerCase())
      : names[0];
    return !found ? { state: 'no-distribution' } : NAME.test(found) ? { distribution: found } : { state: 'strange-name' };
  }
  const silent = (result: ContainerCommandResult) => result.status === null || result.status === 124;
  if (silent(list)) return { state: 'wsl-silent' };
  const status = await run('wsl.exe', ['--status'], options);
  if (silent(status)) return { state: 'wsl-silent' };
  // Windows ends --list with the same code for «none» and for a failure: whoever installs a system must ask for more than this.
  return { state: status.status === 0 ? 'no-distribution' : 'no-wsl' };
}

const PROBE_SCRIPT = `
. /etc/os-release 2>/dev/null
echo "os=\${ID:-}"
echo "user=$(id -un)"
echo "kernel=$(uname -r)"
[ -d /run/systemd/system ] && echo systemd=1
bin=$(command -v docker 2>/dev/null)
echo "bin=$bin"
[ -n "$bin" ] && echo "real=$(readlink -f "$bin")"
has() { dpkg-query -W -f='\${Status}' "$1" 2>/dev/null | grep -q 'install ok installed'; }
if has docker-ce; then echo source=docker; elif has docker.io; then echo source=distribution; fi
if [ -n "$bin" ]; then
  version=$(timeout 20 docker info --format '{{.ServerVersion}}' 2>/dev/null) && [ -n "$version" ] && echo "version=$version"
  timeout 20 docker compose version --short >/dev/null 2>&1 && echo compose=1
fi
exit 0
`;

function values(text: string): Record<string, string> {
  return Object.fromEntries(clean(text).split(/\r?\n/).map(line => /^([a-z]+)=(.*)$/.exec(line.trim())).filter(row => row !== null).map(row => [row[1]!, row[2]!]));
}

/** Reads only. */
export async function probeContainerEngine(input: ContainerEngineInput): Promise<ContainerEngineProbe> {
  let distribution: string | undefined;
  if (input.platform === 'wsl') {
    const found = await findDistribution(input);
    if ('state' in found) return { state: found.state, compose: false };
    distribution = found.distribution;
  }
  const answer = await target(input, distribution).guest(PROBE_SCRIPT, SECONDS.probe, 'user');
  const row = values(answer.stdout);
  const base = {
    ...(distribution ? { distribution } : {}),
    ...(row.user && USER.test(row.user) ? { user: row.user } : {}),
    systemd: row.systemd === '1',
  };
  const compose = row.compose === '1';
  if (row.version) {
    return { ...base, state: 'ready', version: row.version, compose, source: row.source === 'docker' || row.source === 'distribution' ? row.source : 'other' };
  }
  // WSL 1 has no Linux kernel of its own, so no engine can run there.
  const wsl1 = input.platform === 'wsl' && !/wsl2|microsoft-standard/i.test(row.kernel ?? '');
  if (answer.status !== 0 || !['ubuntu', 'debian'].includes(row.os ?? '') || wsl1) return { ...base, state: 'unsupported-system', compose: false };
  if (!row.bin) return { ...base, state: 'absent', compose: false };
  if (/^\/mnt\//.test(row.bin) || /docker-desktop/.test(row.real ?? '')) return { ...base, state: 'shim-not-answering', compose: false };
  return { ...base, state: 'present-not-answering', compose, source: row.source === 'docker' || row.source === 'distribution' ? row.source : 'other' };
}

const REFUSED: Record<Exclude<ContainerEngineState, 'ready' | 'absent' | 'present-not-answering'>, string> = {
  'no-wsl': 'WSL is not installed on this PC. The engine needs it first.',
  'no-distribution': 'WSL has no Linux system yet. The engine needs Ubuntu first.',
  'wsl-silent': 'WSL does not answer, so it is not known what is on this PC. Restart Windows, then try again. Nothing was changed.',
  'strange-name': 'The name of the Linux system in WSL has characters that Elanous does not support. Nothing was changed.',
  'unsupported-system': 'The engine can be installed on Ubuntu or Debian only, and on Windows only in a WSL 2 system.',
  'shim-not-answering': 'Docker Desktop is connected to this Linux system but does not answer. Start Docker Desktop or switch its WSL integration on, then try again. Nothing was changed.',
};

const fail = (at: ContainerEngineStep, code: ContainerEngineTrouble, reason: string, retryable: boolean, left: readonly string[] = []): ContainerEngineResult => ({ ok: false, at, code, reason, retryable, left });

interface Trouble { readonly code: ContainerEngineTrouble; readonly reason: string; readonly retryable: boolean }

function why(at: ContainerEngineStep, result: ContainerCommandResult, seconds: number): Trouble {
  const text = `${result.stderr}\n${result.stdout}`;
  if (result.status === 124 || result.status === 137) return { code: 'slow', reason: `This step did not finish within ${seconds} seconds (${at}).`, retryable: true };
  if (/a password is required|a terminal is required/i.test(text)) return { code: 'password', reason: 'This computer asks for the administrator password. Run the same command in a terminal.', retryable: false };
  if (/no space left on device|not enough free space/i.test(text)) return { code: 'space', reason: 'There is not enough free space for the engine.', retryable: true };
  if (/could not get lock|unable to acquire the dpkg/i.test(text)) return { code: 'busy', reason: 'Another program is installing packages in this Linux system. Try again when it is done.', retryable: true };
  if (/packages need to be removed but remove is disabled/i.test(text)) return { code: 'other-docker', reason: 'Other container packages are installed and would have to be removed. They were left as they are.', retryable: false };
  if (/could not resolve|temporary failure resolving|failed to connect|connection timed out|failed to fetch/i.test(text)) return { code: 'offline', reason: 'The packages could not be fetched. Check the internet connection and try again.', retryable: true };
  if (/unable to locate package|does not have a release file/i.test(text)) return { code: 'unsupported', reason: 'Docker offers no packages for this Linux version.', retryable: false };
  const what = { prerequisites: 'The download tools could not be prepared', repository: 'Docker\'s package list could not be added', packages: 'The packages could not be installed',
    'service-start': 'The engine is installed but did not start', verify: 'The engine started but does not answer' }[at];
  return { code: 'step', reason: `${what} (code ${result.status ?? result.errorCode ?? 'unknown'}).`, retryable: true };
}

/**
 * What was there before is written down before anything changes. `mine` names the packages this step put in, written right after it did.
 * Without `mine` an earlier run was cut off: what came since may be the person's own, so the record starts anew.
 */
const beginScript = (user: string) => `
set -eu
export LC_ALL=C
mkdir -p ${RECORD_FOLDER}
cd ${RECORD_FOLDER}
list() { dpkg-query -W -f='\${db:Status-Abbrev} \${Package}\\n' | sed -n 's/^ii  *//p' | sort -u; }
rm -f asked
if [ ! -e mine ]; then
  rm -f before done
  list > before.new
  if grep -rqs 'download.docker.com' /etc/apt/sources.list /etc/apt/sources.list.d; then echo kept > repository; else echo ours > repository; fi
  if id -nG '${user}' | tr ' ' '\\n' | grep -Fxq docker; then echo kept > group; else echo '${user}' > group; fi
  mv before.new before
fi
echo "repository=$(cat repository)"
[ -e done ] && echo finished=1
exit 0
`;

/** Only names that were missing right before are ours. `asked` serves the same run, should it be cut off in the middle. */
const installScript = (packages: readonly string[]) => `
set -eu
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
dpkg --configure -a
apt-get -o DPkg::Lock::Timeout=120 update
cd ${RECORD_FOLDER}
missing() { dpkg-query -W -f='\${db:Status-Abbrev} \${Package}\\n' | sed -n 's/^ii  *//p' | sort -u > now; printf '%s\\n' "$@" | sort -u | comm -23 - now; rm -f now; }
missing ${packages.join(' ')} > asked
code=0
# --no-remove: a package of somebody else is never taken away to make room for ours.
apt-get -o DPkg::Lock::Timeout=120 install --yes --no-remove --no-install-recommends ${packages.join(' ')} || code=$?
missing ${packages.join(' ')} > still
{ cat mine 2>/dev/null || true; comm -23 asked still; } | sort -u > mine.new
rm -f still
mv mine.new mine
exit $code
`;

const INSTALLED = `
export LC_ALL=C
cd ${RECORD_FOLDER} 2>/dev/null || exit 0
[ -e before ] || exit 0
if [ "\${1:-}" = finish ]; then touch mine done; rm -f asked; fi
[ -e mine ] && sed 's/^/mine /' mine
dpkg-query -W -f='\${db:Status-Abbrev} \${Package}\\n' | sed -n 's/^ii  *//p' | sort -u | comm -13 before - | sed 's/^/added /'
`;

const UNDO = `
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
cd ${RECORD_FOLDER} 2>/dev/null || { echo no-record; exit 0; }
# Later only what is known to be ours goes. In the run that asked for them, the packages it asked for are ours too.
[ "\${1:-}" = same-run ] || [ -e mine ] || { echo no-record; exit 0; }
[ -e before ] || { echo no-record; exit 0; }
known=$(cat mine 2>/dev/null; [ "\${1:-}" = same-run ] && cat asked 2>/dev/null)
ours() { dpkg-query -W -f='\${db:Status-Abbrev} \${Package}\\n' | sed -n 's/^ii  *//p' | sort -u | comm -13 before -; }
packages=$(ours | grep -Fx -e docker-ce -e docker-ce-cli -e containerd.io -e docker-buildx-plugin -e docker-compose-plugin -e docker-compose-v2 | grep -Fx -e "$known" || true)
[ -n "$known" ] || packages=
if [ -n "$packages" ]; then
  dpkg --configure -a >&2 || true
  # Only these: when something that came later needs one of them, nothing is taken away.
  if apt-get -s remove $packages | sed -n 's/^Remv \\([^ ]*\\).*/\\1/p' | grep -vFx "$packages" | grep -q .; then echo 'left other programs now need the engine'; exit 65; fi
  apt-get -o DPkg::Lock::Timeout=60 remove --yes $packages >&2 || exit 66
  for name in $packages; do echo "removed $name"; done
fi
if [ "$(cat repository 2>/dev/null)" = ours ]; then rm -f /etc/apt/sources.list.d/docker.list /etc/apt/keyrings/docker.asc; fi
user=$(cat group 2>/dev/null || echo kept)
if [ "$user" != kept ] && getent group docker | cut -d: -f4 | tr ',' '\\n' | grep -Fxq "$user"; then gpasswd --delete "$user" docker >&2 || echo 'left the docker group of this user'; fi
count=$(ours | grep -c .)
[ "$count" = 0 ] || echo "left $count small helper packages that came along, such as curl and iptables"
[ -n "$(ls -A /var/lib/docker 2>/dev/null)" ] && echo 'left the data of containers in /var/lib/docker'
rm -rf ${RECORD_FOLDER}
exit 0
`;

const rows = (text: string, word: string) => clean(text).split(/\r?\n/).filter(line => line.startsWith(`${word} `)).map(line => line.slice(word.length + 1).trim());

async function undo(on: Target, sameRun = false): Promise<{ removed: string[]; left: string[]; record: boolean; result: ContainerCommandResult }> {
  const result = await on.guest(sameRun ? `set -- same-run\n${UNDO}` : UNDO, SECONDS.packages, 'root');
  const left = rows(result.stdout, 'left');
  if (result.status !== 0 && !left.length) left.push('the packages of the engine');
  return { removed: rows(result.stdout, 'removed'), left, record: !/^no-record$/m.test(clean(result.stdout)), result };
}

/** Installs what is missing and nothing else. Without `confirmed` it only says what it would do. Safe to call again. */
export async function applyContainerEngine(input: ContainerEngineInput & { readonly confirmed: boolean }): Promise<ContainerEngineResult> {
  const probe = await probeContainerEngine(input);
  if (probe.state === 'ready' && probe.compose) return { ok: true, state: 'ready', installed: [], version: probe.version ?? '', compose: true };
  if (probe.state in REFUSED) return fail('prerequisites', probe.state === 'shim-not-answering' ? 'other-docker' : probe.state === 'unsupported-system' ? 'unsupported'
    : probe.state === 'wsl-silent' || probe.state === 'strange-name' ? probe.state : 'no-linux', REFUSED[probe.state as keyof typeof REFUSED], probe.state === 'shim-not-answering' || probe.state === 'wsl-silent');
  const { user } = probe;
  if (!user) return fail('prerequisites', 'step', 'The user of this Linux system could not be read.', true);

  const present = probe.state !== 'absent';
  if (present && probe.source === 'other') {
    return fail('prerequisites', 'other-docker', probe.state === 'ready'
      ? 'The engine on this system answers but has no compose, and it did not come from a package. Add the compose plugin the way the engine was installed.'
      : 'A Docker program is installed but its engine does not answer. Start it the way it was installed, then try again. Nothing was changed.', probe.state !== 'ready');
  }
  const packages: readonly string[] = !present ? CONTAINER_ENGINE_PACKAGES
    : probe.compose ? [] : [COMPOSE_PACKAGE[probe.source as 'docker' | 'distribution']];
  const size = !present ? FULL_SIZE : packages.length ? COMPOSE_SIZE : { downloadMb: 0, diskMb: 0 };
  if (!input.confirmed) {
    const where = probe.distribution ? `the WSL system ${probe.distribution}` : 'this Linux system';
    return { ok: true, state: 'planned', packages, ...size, text: [
      packages.length ? `Would install in ${where}: ${packages.join(', ')} (about ${size.downloadMb} MB to fetch, ${size.diskMb} MB on disk).` : `Would start the engine that is installed in ${where}.`,
      ...(probe.state === 'ready' || user === 'root' ? [] : [`The user ${user} may then use the engine, which is as strong as administrator rights inside this Linux system.`]),
      'No Docker Desktop, no other tool, no restart of Windows.',
    ].join('\n') };
  }
  // Checked before anything is fetched: without systemd the engine would be installed and never start.
  if (!probe.systemd) {
    return fail('service-start', 'systemd', input.platform === 'wsl'
      ? 'This WSL system does not run systemd, which starts the engine. Switch it on in /etc/wsl.conf ([boot] systemd=true), run «wsl --shutdown» in Windows, then try again. Nothing was changed.'
      : 'This Linux system does not run systemd, which starts the engine. Nothing was changed.', true);
  }

  const on = target(input, probe.distribution);
  const step = async (at: ContainerEngineStep, script: string, seconds: number) => {
    input.onLine?.(`[containers] ${at}`);
    const result = await on.guest(script, seconds, 'root', true);
    return result.status === 0 ? { ok: true as const, result } : { ok: false as const, result, ...why(at, result, seconds) };
  };
  // An engine that an earlier run finished is in use: a later failure must never take it away.
  let finished = false;
  const stop = async (at: ContainerEngineStep, bad: Trouble) => {
    if (finished) return fail(at, bad.code, bad.reason, bad.retryable);
    const back = await undo(on, true);
    return fail(at, bad.code, bad.reason, bad.retryable, back.left);
  };

  const begun = await step('prerequisites', beginScript(user), SECONDS.probe);
  if (!begun.ok) return fail('prerequisites', begun.code, begun.reason, begun.retryable);
  finished = values(begun.result.stdout).finished === '1';
  if (packages.length) {
    if (!present) {
      const tools = await step('prerequisites', buildWslDockerPrerequisiteScript(), SECONDS.prerequisites);
      if (!tools.ok) return stop('prerequisites', tools);
      if (values(begun.result.stdout).repository === 'ours') {
        const repository = await step('repository', buildWslDockerRepositoryScript(), SECONDS.repository);
        if (!repository.ok) return stop('repository', repository);
      }
    }
    const installed = await step('packages', installScript(packages), SECONDS.packages);
    if (!installed.ok) return stop('packages', installed);
  }
  if (probe.state !== 'ready') {
    const service = await step('service-start', [
      'set -eu',
      present ? 'systemctl start docker' : 'systemctl enable --now docker',
      `usermod --append --groups docker '${user}'`,
    ].join('\n'), SECONDS.service);
    if (!service.ok) return stop('service-start', service);
  }
  // As the person, with the groups a new sign-in gets: root would say yes even when the person may not use it.
  const verified = await step('verify', [
    `version=$(runuser -u '${user}' -- docker info --format '{{.ServerVersion}}') || exit 1`,
    '[ -n "$version" ] || exit 1',
    `runuser -u '${user}' -- docker compose version --short >/dev/null || exit 2`,
    'echo "version=$version"',
  ].join('\n'), SECONDS.verify);
  if (!verified.ok) return stop('verify', verified);
  const added = await on.guest(`set -- finish\n${INSTALLED}`, SECONDS.probe, 'root');
  return { ok: true, state: 'ready', installed: rows(added.stdout, 'added'), version: values(verified.result.stdout).version ?? '', compose: true };
}

/** Takes away what this step added, and only that. Containers' data stays and is named. */
export async function removeContainerEngine(input: ContainerEngineInput & { readonly confirmed: boolean }): Promise<ContainerEngineResult> {
  const probe = await probeContainerEngine(input);
  if (probe.state === 'no-wsl' || probe.state === 'no-distribution') return { ok: true, state: 'removed', removed: [], left: [] };
  if (probe.state === 'wsl-silent' || probe.state === 'strange-name') return fail('packages', probe.state, REFUSED[probe.state], probe.state === 'wsl-silent');
  const on = target(input, probe.distribution);
  if (!input.confirmed) {
    const added = rows((await on.guest(INSTALLED, SECONDS.probe, 'root')).stdout, 'mine');
    return { ok: true, state: 'planned', packages: added, downloadMb: 0, diskMb: 0,
      text: added.length ? `Would remove: ${added.join(', ')}. The data of containers stays.` : 'Elanous installed no engine here. Nothing to remove.' };
  }
  const back = await undo(on);
  if (!back.record) return { ok: true, state: 'removed', removed: [], left: [] };
  if (back.result.status !== 0) return fail('packages', back.left.includes('other programs now need the engine') ? 'in-use' : why('packages', back.result, SECONDS.packages).code, back.left.includes('other programs now need the engine')
    ? 'Other programs in this Linux system now need the engine. It was left as it is.' : why('packages', back.result, SECONDS.packages).reason, true, back.left);
  return { ok: true, state: 'removed', removed: back.removed, left: back.left };
}
