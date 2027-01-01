import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ContainerCommandRunner } from '../../../cli/container-engine-step.js';

/**
 * A made-up Ubuntu in a folder: the shipped scripts run in a real bash, only the programs they call and the system folders are
 * stand-ins. `wsl.exe` is answered here; everything after `--exec` goes to that Ubuntu.
 */
export interface ContainerWorldOptions {
  readonly wsl?: 'none' | 'empty' | 'ubuntu';
  readonly os?: string;
  readonly kernel?: string;
  readonly systemd?: boolean;
  readonly packages?: readonly string[];
  readonly engine?: 'running' | 'stopped' | 'broken';
  /** A `docker` program that no package brought: Docker Desktop's connection. */
  readonly desktop?: 'answers' | 'silent';
  readonly failing?: 'repository' | 'packages' | 'service';
  /** The Linux systems in Windows' own list; `Ubuntu` is the one behind this world. Left out: `wsl` decides. */
  readonly systems?: readonly string[];
  /** What `wsl --list` does, one word for each call; the last one stays. */
  readonly list?: readonly ('ok' | 'fails' | 'silent')[];
  readonly registry?: 'unreadable';
}

export interface ContainerWorld {
  readonly run: ContainerCommandRunner;
  readonly calls: { command: string; args: readonly string[]; script: string }[];
  packages(): string[];
  group(): string[];
  has(path: string): boolean;
  text(path: string): string;
  systems(): string[];
  set(name: 'engine' | 'failing' | 'packages' | 'home/elanous/notes.txt', value: string): void;
  close(): void;
}

const STUBS: Record<string, string> = {
  id: 'if [ "$1" = -un ]; then echo person; else printf "person"; grep -qx person "$W/group" && printf " docker"; echo; fi',
  uname: 'cat "$W/kernel"',
  timeout: 'while case "$1" in --*) true ;; *) false ;; esac; do shift; done; shift; exec "$@"',
  runuser: 'shift 3; grep -qx person "$W/group" || { echo "permission denied" >&2; exit 1; }; exec "$@"',
  'dpkg-query': `case "$2" in *Status-Abbrev*) sed 's/^/ii  /' "$W/packages" ;; *) grep -qx "$3" "$W/packages" && echo 'install ok installed' ;; esac`,
  dpkg: '[ "$1" = --print-architecture ] && echo amd64; exit 0',
  curl: '[ "$(cat "$W/failing")" = repository ] && { echo "curl: (6) Could not resolve host" >&2; exit 6; }; while [ $# -gt 0 ]; do [ "$1" = -o ] && echo key > "$2"; shift; done; exit 0',
  'apt-get': `say=0; verb=; names=
while [ $# -gt 0 ]; do case "$1" in -s) say=1 ;; -o) shift ;; -*) ;; update|install|remove) verb=$1 ;; *) names="$names $1" ;; esac; shift; done
case "$verb" in
  install) for n in $names; do echo "$n" >> "$W/packages"; [ "$n" = docker-ce ] && [ "$(cat "$W/failing")" = packages ] && { echo 'E: Failed to fetch https://download.docker.com/x' >&2; exit 100; }; done
    case "$names" in *docker-ce*) echo iptables >> "$W/packages" ;; esac; sort -u -o "$W/packages" "$W/packages" ;;
  remove) for n in $names; do if [ $say = 1 ]; then echo "Remv $n [1]"; else grep -vx "$n" "$W/packages" > "$W/p"; mv "$W/p" "$W/packages"; fi; done; [ $say = 1 ] || echo none > "$W/engine" ;;
esac; exit 0`,
  systemctl: `[ "$(cat "$W/failing")" = service ] && exit 1; [ "$(cat "$W/engine")" = broken ] || echo running > "$W/engine"; exit 0`,
  usermod: 'echo person >> "$W/group"',
  getent: 'echo "docker:x:999:$(paste -sd, "$W/group")"',
  gpasswd: ': > "$W/group"',
  docker: `if [ "$1" = info ]; then [ "$(cat "$W/engine")" = running ] || exit 1; grep -qx person "$W/group" || [ -e "$W/desktop" ] || exit 1; echo 29.10.2; exit 0; fi
if [ "$1" = compose ]; then [ -e "$W/desktop" ] || grep -qx -e docker-compose-plugin -e docker-compose-v2 "$W/packages" || exit 1; echo 5.8.1; fi`,
};

export function containerWorld(options: ContainerWorldOptions = {}): ContainerWorld {
  const root = mkdtempSync(join(tmpdir(), 'container-engine-'));
  const bin = join(root, 'bin');
  for (const folder of [bin, join(root, 'etc/apt/sources.list.d'), join(root, 'var/lib'), join(root, 'etc/sudoers.d'), join(root, 'home/elanous')]) mkdirSync(folder, { recursive: true });
  const write = (name: string, value: string) => writeFileSync(join(root, name), value);
  write('packages', [...new Set(['bash', ...(options.packages ?? [])])].sort().map(name => `${name}\n`).join(''));
  write('kernel', `${options.kernel ?? '6.6.87.2-microsoft-standard-WSL2'}\n`);
  write('group', options.engine && options.engine !== 'broken' ? 'person\n' : '');
  write('engine', options.desktop === 'answers' ? 'running' : options.engine ?? 'none');
  write('failing', options.failing ?? 'none');
  write('etc/os-release', `ID=${options.os ?? 'ubuntu'}\nVERSION_CODENAME=noble\n`);
  write('etc/wsl.conf', '# the person\'s own\n');
  if (options.desktop) write('desktop', '');
  if (options.systemd !== false) mkdirSync(join(root, 'run/systemd/system'), { recursive: true });
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(bin, name), `#!/bin/bash\nW='${root}'\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const calls: ContainerWorld['calls'] = [];
  const read = (name: string) => readFileSync(join(root, name), 'utf8').split('\n').filter(Boolean);
  const guest = (script: string) => {
    // `docker` is there only when a package or Docker Desktop brought it.
    const there = options.desktop || read('packages').some(name => ['docker-ce', 'docker.io'].includes(name));
    const place = options.desktop ? '/mnt/wsl/docker-desktop/cli-tools/docker' : join(bin, 'docker');
    const seen = script
      .replaceAll('command -v docker', there ? `echo ${place}` : 'false')
      .replaceAll('command -v curl', `grep -qx curl '${root}/packages'`)
      .replaceAll('find /home /root /srv /opt /usr/local', `find ${root}/home`).replaceAll('find /home ', `find ${root}/home `)
      .replaceAll('/run/systemd', `${root}/run/systemd`).replaceAll('/var/lib/', `${root}/var/lib/`).replaceAll('/etc/', `${root}/etc/`);
    const result = spawnSync('/bin/bash', ['-s'], { input: seen, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin` } });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  };
  let systems = [...options.systems ?? (options.wsl && options.wsl !== 'ubuntu' ? ['docker-desktop'] : ['docker-desktop', 'Ubuntu'])].map((name, at) => ({ id: `{00000000-0000-0000-0000-00000000000${at}}`, name }));
  const said = [...options.list ?? ['ok' as const]];
  const run: ContainerCommandRunner = async (command, args, { input = '' }) => {
    calls.push({ command, args, script: input });
    const answer = (status: number, stdout = '') => ({ status, stdout, stderr: '' });
    if (command === 'powershell.exe') {
      const asked = Buffer.from(args[args.indexOf('-EncodedCommand') + 1] ?? '', 'base64').toString('utf16le');
      if (!asked.includes('DistributionName')) return answer(0, '26200||True|False|80');
      return options.registry ? answer(1) : answer(0, [...systems.map(one => `system ${one.id} ${Buffer.from(one.name).toString('base64')}`), 'end'].join('\r\n'));
    }
    if (command === 'docker.exe') return { ...answer(1), errorCode: 'ENOENT' };
    if (args[0] === '--install') {
      const name = String(args[2]);
      if (systems.some(one => one.name === name)) return answer(1);
      systems.push({ id: '{00000000-0000-0000-0000-0000000000ff}', name });
      return answer(0);
    }
    if (args[0] === '--unregister') { systems = systems.filter(one => one.name !== args[1]); return answer(0); }
    if (args[0] === '--terminate') return answer(0);
    if (options.systems && args[0] === '--list') {
      const word = said.length > 1 ? said.shift() : said[0], names = systems.map(one => one.name);
      return word === 'silent' ? answer(124) : word === 'fails' || !names.length ? answer(1) : answer(0, `${names.join('\r\n')}\r\n`);
    }
    if (command !== 'wsl.exe' || args.includes('--exec')) return guest(input);
    const wsl = options.wsl ?? 'ubuntu';
    if (args[0] === '--list') return wsl === 'ubuntu' ? { status: 0, stdout: 'docker-desktop\r\nUbuntu\r\n', stderr: '' } : { status: 1, stdout: '', stderr: '' };
    return { status: wsl === 'none' ? 50 : 0, stdout: '', stderr: '' };
  };
  return { run, calls, packages: () => read('packages'), group: () => read('group'), has: path => existsSync(join(root, path)),
    text: path => readFileSync(join(root, path), 'utf8'), systems: () => systems.map(one => one.name),
    set: write, close: () => rmSync(root, { recursive: true, force: true }) };
}
