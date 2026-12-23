// A computer with an installed release for the installer scenes: the shipped install.sh, a real Bun archive (this Bun, zipped) and the shipped
// first lines of the entry. The program behind those lines is a stand-in, so nothing here starts the Elanous CLI (R-LIVE10 is about that).
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repo = join(import.meta.dir, '../..');
const target = `${process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x64'}`;
export const PIN = Bun.version;
export let root = '';
let made = 0;
export const sha = (path: string) => new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex');
const must = (command: string, args: string[], cwd = root) => {
  const run = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(`${command} ${args.join(' ')}: ${run.stderr}`);
};

// The first lines of the shipped entry, as they are; what follows them is a small stand-in for the program.
const shipped = readFileSync(join(repo, 'bin/elanous.mjs'), 'utf8');
const ENTRY = `${shipped.slice(0, shipped.indexOf('// Pin the resolved tree'))}
const args = process.argv.slice(2);
if (args[0] === 'who') console.log(JSON.stringify({ bun: process.execPath, pid: process.pid, stdin: args[1] ? await Bun.stdin.text() : '' }));
else if (args[0] === 'nexus') {
  const server = Bun.serve({ port: 0, fetch: () => Response.json({ bun: process.execPath, pid: process.pid }) });
  console.log(server.port);
} else if (args[0] === 'doctor') console.log(JSON.stringify({ ok: true, readiness: { items: [] } }));
`;

/** A released package; its version line is the only difference between two of them. */
function release(version: string): string {
  const dir = join(root, `release-${version}`), pkg = join(dir, 'package');
  for (const d of ['bin', 'scripts', 'src/nexus/install', 'apps/pwa/out']) mkdirSync(join(pkg, d), { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'elanous', version, bin: { elanous: './bin/elanous.mjs' } }));
  writeFileSync(join(pkg, 'bin/elanous.mjs'), ENTRY);
  writeFileSync(join(pkg, 'apps/pwa/out/index.html'), '<html></html>\n');
  copyFileSync(join(repo, 'scripts/install.sh'), join(pkg, 'scripts/install.sh'));
  copyFileSync(join(repo, 'src/nexus/install/own-bun.ts'), join(pkg, 'src/nexus/install/own-bun.ts'));
  mkdirSync(join(dir, 'out/latest/download'), { recursive: true });
  must('tar', ['-czf', join(dir, 'out/latest/download/elanous.tgz'), '-C', dir, 'package']);
  writeFileSync(join(dir, 'out/latest/download/SHA256SUMS'), `${sha(join(dir, 'out/latest/download/elanous.tgz'))}  elanous.tgz\n`);
  return join(dir, 'out');
}

/** Makes the Bun archive and two releases in a new folder; returns what removes it. */
export function makeWorld(): () => void {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'elanous-own-bun-')));
  const files = join(root, `bun/bun-v${PIN}`), names = [`bun-${target}`, `bun-${target}-baseline`];
  mkdirSync(files, { recursive: true });
  for (const name of names) {
    mkdirSync(join(root, 'zip', name), { recursive: true });
    symlinkSync(process.execPath, join(root, 'zip', name, 'bun'));
    must('python3', ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1],"w").write(sys.argv[2], sys.argv[3])', join(files, `${name}.zip`), join(root, 'zip', name, 'bun'), `${name}/bun`]);
  }
  writeFileSync(join(files, 'SHASUMS256.txt'), names.map(n => `${sha(join(files, `${n}.zip`))}  ${n}.zip\n`).join(''));
  release('0.0.1'); release('0.0.2');
  return () => rmSync(root, { recursive: true, force: true });
}

/** A person with their own Bun, an earlier release running on it, and the start-up definition that release wrote. */
export function person(earlier = true) {
  const dir = join(root, `person-${++made}`), home = join(dir, 'home'), prefix = join(home, '.local/share/elanous');
  const theirs = join(home, '.bun/bin/bun'), service = join(home, '.config/systemd/user/elanous-nexus.service');
  mkdirSync(join(home, '.bun/bin'), { recursive: true });
  mkdirSync(join(home, '.config/systemd/user'), { recursive: true });
  copyFileSync(process.execPath, theirs); chmodSync(theirs, 0o755);
  writeFileSync(join(home, '.bashrc'), 'export KEEP=1\n');
  writeFileSync(join(dir, 'install.sh'), readFileSync(join(repo, 'scripts/install.sh')));
  const entry = join(prefix, 'current/node_modules/elanous/bin/elanous.mjs');
  const env = (extra: Record<string, string> = {}) => ({ PATH: `${join(home, '.bun/bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, LANG: 'C', TMPDIR: dir, GH_CONFIG_DIR: join(dir, 'no-gh'),
    ELANOUS_BUN_VERSION: PIN, ELANOUS_BUN_RELEASE_BASE: `file://${root}/bun`, ELANOUS_RELEASE_BASE: `file://${root}/release-0.0.2/out`, ...extra });
  const install = (args: string[] = [], extra: Record<string, string> = {}) => spawnSync('/bin/bash',
    [join(dir, 'install.sh'), '--yes', '--no-setup', '--no-modify-path', ...args], { cwd: dir, encoding: 'utf8', env: env(extra) });
  if (earlier) {
    const first = install([], { ELANOUS_OWN_BUN: '0', ELANOUS_RELEASE_BASE: `file://${root}/release-0.0.1/out` });
    if (first.status !== 0) throw new Error(first.stderr);
    writeFileSync(service, `[Service]\nExecStart=${theirs} ${prefix}/current/node_modules/elanous/bin/elanous.mjs nexus run\n`);
  }
  const who = (...via: string[]) => {
    const run = spawnSync(via[0] ?? join(prefix, 'bin/elanous'), [...via.slice(1), 'who', 'in'], { encoding: 'utf8', env: env(), input: 'typed' });
    return { ...(JSON.parse(run.stdout || '{}') as { bun?: string; pid?: number; stdin?: string }), started: run.pid };
  };
  /** The service as the earlier definition starts it: the person's Bun and the installed entry. */
  const serve = () => Bun.spawn([theirs, entry, 'nexus', 'run'], { env: env(), stdout: 'pipe' });
  return { dir, home, prefix, theirs, service, env, install, who, own: join(prefix, `runtime/bun/${PIN}/bun`), entry, serve };
}
