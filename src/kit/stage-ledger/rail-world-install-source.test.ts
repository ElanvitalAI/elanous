// INSTALL-GETS-THE-COMMIT: 12-23 15:49, five of twenty servers were left on the old build with «its copy of the source does not have this
// commit», while the commit was in their copy under another name than `main`. Two more had a checkout that no install had ever filled.
import { afterEach, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRailInstallDevice, prepareRailSource, RAIL_EDGE_CHECKOUT } from './rail-world-install.js';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function server() {
  const home = mkdtempSync(join(tmpdir(), 'rail-source-')); dirs.push(home);
  const work = join(home, 'work'), mirror = join(home, 'mirror.git'), checkout = join(home, RAIL_EDGE_CHECKOUT);
  mkdirSync(work); mkdirSync(join(home, 'source'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (text: string) => { writeFileSync(join(work, 'a.txt'), text); git(work, 'add', '.');
    git(work, '-c', 'user.name=s', '-c', 'user.email=s@example.invalid', 'commit', '-qm', text); return git(work, 'rev-parse', 'HEAD'); };
  git(work, 'init', '-q', '-b', 'main');
  const old = commit('old');
  git(home, 'clone', '-q', '--bare', work, mirror);
  git(home, 'clone', '-q', '--no-checkout', mirror, checkout);
  const sha = commit('new'), arrive = () => git(work, 'push', '-q', mirror, `${sha}:refs/checks/1`);
  let asked = 0, onAsk = (_: number) => {};
  const install = () => createRailInstallDevice('hq', undefined, { origin: async () => mirror, async run(_host, argv) {
    const [bin, ...args] = argv;
    if (bin === 'eln') return git(checkout, 'rev-parse', 'HEAD');
    if (bin !== 'git' && bin !== 'sh') return '';
    if (args.includes('fetch') && args.at(-1) === sha) onAsk(++asked);
    return execFileSync(bin, args, { cwd: home, encoding: 'utf8', env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  } }, { restMs: 1 })({ host: 'spot-1', sha, env: {} });
  return { home, work, mirror, old, sha, checkout, git, arrive, install, asked: () => asked, onAsk: (f: typeof onAsk) => { onAsk = f; } };
}

test('a commit that is in the copy under another name than main is installed, also over a checkout that was never filled', async () => {
  const s = server();
  s.arrive();
  const r = await s.install();
  expect(r).toMatchObject({ ok: true, installedSha: s.sha });
  expect([r.patchPath, s.asked(), existsSync(join(s.checkout, 'a.txt'))]).toEqual([undefined, 1, true]);
}, 60_000);

test('a server whose copy gets the commit a little later is installed in the same round', async () => {
  const s = server();
  s.onAsk(n => { if (n === 3) s.arrive(); });
  expect(await s.install()).toMatchObject({ ok: true, installedSha: s.sha });
  expect(s.asked()).toBe(3);
}, 60_000);

test('a copy that never gets the commit ends with its reason, after eight rests of 15 seconds', async () => {
  const s = server();
  expect(await s.install()).toMatchObject({ ok: false, detail: 'its copy of the source does not have this commit: replace the server' });
  expect(s.asked()).toBe(9);
}, 60_000);

test('changes that somebody made in the checkout are still saved first', async () => {
  const s = server();
  s.arrive(); s.git(s.checkout, 'reset', '-q', '--hard', 'HEAD');
  writeFileSync(join(s.checkout, 'a.txt'), 'by hand');
  const r = await s.install();
  expect(r.ok).toBe(true);
  expect(execFileSync('cat', [r.patchPath!], { encoding: 'utf8' })).toContain('+by hand');
}, 60_000);


test('the gate commit door fills a stale mirror once, without moving its branch, before the verified install', async () => {
  const s = server();
  let pushes = 0;
  const runner = {
    async local(cmd: string, args: string[], cwd: string) {
      pushes++;
      const a = args.map(arg => arg === `spot-1:${s.mirror}` ? s.mirror : arg);
      const r = spawnSync(cmd, a, { cwd, encoding: 'utf8' });
      return { rc: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
    async ssh(_host: string, script: string) {
      const r = spawnSync('sh', ['-c', script], { cwd: s.home, encoding: 'utf8', env: { ...process.env, HOME: s.home } });
      return { rc: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
  };
  const prepare = () => prepareRailSource('spot-1', s.sha, s.work, { origin: s.mirror, runner });
  expect(await prepare()).toMatchObject({ ok: true });
  expect(s.git(s.mirror, 'rev-parse', 'refs/heads/main')).toBe(s.old);
  expect(await prepare()).toMatchObject({ ok: true });
  expect(pushes).toBe(1);
  expect(await s.install()).toMatchObject({ ok: true, installedSha: s.sha });
});


test('a relative local mirror receives the gate ref and keeps main unchanged', async () => {
  const s = server();
  let pushes = 0;
  const runner = {
    async local(cmd: string, args: string[], cwd: string) {
      pushes++;
      const r = spawnSync(cmd, args.map(a => a === 'spot-1:mirror.git' ? s.mirror : a), { cwd, encoding: 'utf8' });
      return { rc: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
    async ssh(_host: string, script: string) {
      const r = spawnSync('sh', ['-c', script], { cwd: s.home, encoding: 'utf8' });
      return { rc: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
    },
  };
  expect(await prepareRailSource('spot-1', s.sha, s.work, { origin: 'mirror.git', runner })).toMatchObject({ ok: true });
  expect(pushes).toBe(1);
  expect(s.git(s.mirror, 'rev-parse', 'refs/heads/main')).toBe(s.old);
  expect(await s.install()).toMatchObject({ ok: true, installedSha: s.sha });
});

test('an unresponsive transport is isolated at its deadline', async () => {
  const s = server();
  const started = Date.now();
  const runner = { local: async () => ({ rc: 0, stdout: '', stderr: '' }), ssh: async () => new Promise<never>(() => {}) };
  expect(await prepareRailSource('spot-1', s.sha, s.work, { origin: s.mirror, runner, timeoutMs: 80 })).toMatchObject({ ok: false, detail: 'source preparation timed out' });
  expect(Date.now() - started).toBeLessThan(1000);
});
