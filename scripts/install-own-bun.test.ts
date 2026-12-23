// OWN-BUN-RUNTIME-UNIX — the real install.sh, a real Bun archive (this Bun, zipped) and the real move at a service start.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld, person, PIN, root, sha } from '../test/helpers/unix-install-world.js';

setDefaultTimeout(240_000);
let clear = () => {};
beforeAll(() => { clear = makeWorld(); });
afterAll(() => clear());

const untouched = (p: ReturnType<typeof person>) => {
  expect(readdirSync(join(p.home, '.bun/bin'))).toEqual(['bun']);
  expect(sha(p.theirs)).toBe(sha(process.execPath));
  expect(readFileSync(join(p.home, '.bashrc'), 'utf8')).toBe('export KEEP=1\n');
};

test('an update gives the new copy its own Bun; the person\'s Bun, PATH and shell file stay; the earlier copy keeps what it ran on', () => {
  const p = person();
  const run = p.install();
  expect(run.status, run.stderr).toBe(0);
  expect(p.who().bun).toBe(p.own);
  expect(readFileSync(p.service, 'utf8')).toContain(`ExecStart=${p.prefix}/bin/bun ${p.prefix}/current/`);
  expect(readlinkSync(join(p.prefix, 'versions/0.0.1/bun'))).toBe(p.theirs);
  // the rollback: `current` moves back, and the Bun with it
  rmSync(join(p.prefix, 'current')); symlinkSync('versions/0.0.1', join(p.prefix, 'current'));
  expect(p.who().bun).toBe(p.theirs);
  untouched(p);
});

test('a first install on a computer without Bun never makes ~/.bun', () => {
  const p = person(false);
  rmSync(join(p.home, '.bun'), { recursive: true });
  const run = p.install();
  expect(run.status, run.stderr).toBe(0);
  expect(p.who().bun).toBe(p.own);
  expect(existsSync(join(p.home, '.bun/bin'))).toBe(false);
  expect(readFileSync(join(p.home, '.bashrc'), 'utf8')).toBe('export KEEP=1\n');
});

const broken: [string, (p: ReturnType<typeof person>) => Record<string, string>][] = [
  ['no internet', () => ({ ELANOUS_BUN_RELEASE_BASE: `file://${root}/nowhere` })],
  ['a file that is not the official one', () => {
    const bad = join(root, 'bad'); cpSync(join(root, 'bun'), bad, { recursive: true });
    for (const name of readdirSync(join(bad, `bun-v${PIN}`)).filter(n => n.endsWith('.zip'))) writeFileSync(join(bad, `bun-v${PIN}`, name), 'not it');
    return { ELANOUS_BUN_RELEASE_BASE: `file://${bad}` };
  }],
  ['a full disk', (p) => {
    const bin = join(p.dir, 'full'); mkdirSync(bin);
    writeFileSync(join(bin, 'curl'), '#!/bin/bash\ncase "$*" in *bun-v*.zip*) head -c 1000 /dev/zero > "${@: -2:1}"; exit 23 ;; esac\nexec /usr/bin/curl "$@"\n', { mode: 0o755 });
    return { PATH: `${bin}:${p.env().PATH}` };
  }],
];
for (const [name, breakIt] of broken) test(`${name}: the update still finishes on the Bun it has, and the next start fetches it`, async () => {
  const p = person();
  const run = p.install([], breakIt(p));
  expect(run.status, run.stderr).toBe(0);
  expect(run.stderr).toContain('Elanous keeps using the Bun it has');
  expect(p.who().bun).toBe(p.theirs);
  expect(readdirSync(join(p.prefix, 'runtime/bun'))).toEqual([]);
  // the service starts: it works on the old Bun and fetches its own beside
  const service = p.serve();
  const port = Number(new TextDecoder().decode((await service.stdout.getReader().read()).value).trim());
  expect(((await (await fetch(`http://127.0.0.1:${port}/`)).json()) as { bun: string }).bun).toBe(p.theirs);
  for (let i = 0; i < 300 && p.who().bun !== p.own; i++) await Bun.sleep(100);
  service.kill(); await service.exited;
  expect(p.who().bun).toBe(p.own);
  for (let i = 0; i < 50 && !readFileSync(p.service, 'utf8').includes('/bin/bun'); i++) Bun.sleepSync(100);
  expect(readFileSync(p.service, 'utf8')).toContain(`ExecStart=${p.prefix}/bin/bun `);
  untouched(p);
});

test('a Bun of another version on PATH and no download: it stays as it is, also from an archive with its own pin and a relative prefix', () => {
  const p = person(false);
  mkdirSync(join(p.dir, 'archive/scripts'), { recursive: true });
  copyFileSync(join(p.dir, 'install.sh'), join(p.dir, 'archive/scripts/install.sh'));
  writeFileSync(join(p.dir, 'archive/.bun-version'), '9.9.9\n');
  const run = spawnSync('/bin/bash', ['archive/scripts/install.sh', '--yes', '--no-setup', '--no-modify-path', '--prefix', 'home/.local/share/elanous'],
    { cwd: p.dir, encoding: 'utf8', env: p.env() });
  expect(run.status, run.stderr).toBe(0);
  expect(p.who().bun).toBe(p.theirs);
  untouched(p);
  const again = p.install(['--prefix', 'home/.local/share/elanous']);
  expect(again.status, again.stderr).toBe(0);
  expect(p.who().bun).toBe(p.own);
});

test('killed in the middle: the old copy keeps running, and the next run clears the leftovers', async () => {
  const p = person(), bin = join(p.dir, 'slow');
  mkdirSync(bin);
  writeFileSync(join(bin, 'curl'), '#!/bin/bash\ncase "$*" in *bun-v*.zip*) exec sleep 60 ;; esac\nexec /usr/bin/curl "$@"\n', { mode: 0o755 });
  const child = spawn('/bin/bash', [join(p.dir, 'install.sh'), '--yes', '--no-setup', '--no-modify-path'],
    { cwd: p.dir, env: p.env({ PATH: `${bin}:${p.env().PATH}` }), detached: true, stdio: 'ignore' });
  const runtime = join(p.prefix, 'runtime/bun');
  for (let i = 0; i < 300 && !(existsSync(runtime) && readdirSync(runtime).length); i++) await Bun.sleep(50);
  await Bun.sleep(300);
  process.kill(-child.pid!, 'SIGKILL');
  await new Promise(resolve => child.on('exit', resolve));
  expect(readdirSync(runtime)).toHaveLength(1);
  expect(p.who().bun).toBe(p.theirs);
  expect(p.install().status).toBe(0);
  expect(readdirSync(runtime)).toEqual([PIN]);
  expect(p.who().bun).toBe(p.own);
});

test('two at once: both finish, one whole Bun stays', async () => {
  const p = person();
  expect(p.install([], { ELANOUS_BUN_RELEASE_BASE: 'file:///nowhere' }).status).toBe(0);
  const both = [1, 2].map(() => Bun.spawn(['/bin/bash', join(p.dir, 'install.sh'), '--own-bun-only', '--prefix', p.prefix], { env: p.env(), stderr: 'pipe' }));
  expect(await Promise.all(both.map(b => b.exited))).toEqual([0, 0]);
  expect(readdirSync(join(p.prefix, 'runtime/bun'))).toEqual([PIN]);
  expect(sha(p.own)).toBe(sha(process.execPath));
  expect(p.who().bun).toBe(p.own);
});

test('a start-up definition that names the old Bun: the same process moves over before it listens, with its input; one service answers', async () => {
  const p = person();
  expect(p.install().status).toBe(0);
  const moved = p.who(p.theirs, p.entry);
  expect(moved).toMatchObject({ bun: p.own, stdin: 'typed' });
  expect(moved.pid).toBe(moved.started);
  const service = p.serve();
  try {
    const reader = service.stdout.getReader();
    const port = Number(new TextDecoder().decode((await reader.read()).value).trim());
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).json()).toEqual({ bun: p.own, pid: service.pid });
  } finally { service.kill(); await service.exited; }
});

test('the own Bun does not start here: the service stays up on the old one', () => {
  const p = person();
  expect(p.install().status).toBe(0);
  renameSync(p.own, `${p.own}.whole`);
  writeFileSync(p.own, 'not a program', { mode: 0o755 });
  expect(p.who(p.theirs, p.entry).bun).toBe(p.theirs);
  chmodSync(p.own, 0o644);
  expect(p.who(p.theirs, p.entry).bun).toBe(p.theirs);
});
