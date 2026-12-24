// INSTALL-GETS-THE-COMMIT: 12-23 15:49, five of twenty servers were left on the old build with «its copy of the source does not have this
// commit», while the commit was in their copy under another name than `main`. Two more had a checkout that no install had ever filled.
import { afterEach, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetOpsValuesMemo, setOpsValue } from '../ops-values/live.js';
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
  let asked = 0, mainAsked = 0, onAsk = (_: number) => {};
  const install = () => createRailInstallDevice('hq', undefined, { origin: async () => mirror, async run(_host, argv) {
    const [bin, ...args] = argv;
    if (bin === 'eln') return git(checkout, 'rev-parse', 'HEAD');
    if (bin !== 'git' && bin !== 'sh') return '';
    if (args.includes('fetch') && args.at(-1) === sha) onAsk(++asked);
    if (args.includes('fetch') && args.at(-1) === 'main') mainAsked++;
    return execFileSync(bin, args, { cwd: home, encoding: 'utf8', env: { ...process.env, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  } }, { restMs: 1 })({ host: 'spot-1', sha, env: {} });
  return { home, work, mirror, old, sha, checkout, git, arrive, install, asked: () => asked, mainAsked: () => mainAsked, onAsk: (f: typeof onAsk) => { onAsk = f; } };
}

test('a commit that is in the copy under another name than main is installed, also over a checkout that was never filled', async () => {
  const s = server();
  s.arrive();
  const r = await s.install();
  expect(r).toMatchObject({ ok: true, installedSha: s.sha });
  expect([r.patchPath, s.asked(), existsSync(join(s.checkout, 'a.txt'))]).toEqual([undefined, 1, true]);
}, 60_000);

test('a commit that the preparation already brought is installed without another fetch', async () => {
  const s = server();
  s.arrive(); s.git(s.checkout, 'fetch', '-q', s.mirror, s.sha);
  expect(await s.install()).toMatchObject({ ok: true, installedSha: s.sha });
  expect([s.mainAsked(), s.asked()]).toEqual([0, 0]);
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

// 12-24 22:24: a server busy with a full suite got the missing commit after more than a minute, and kept the old build.
test('a server that needs 70 seconds to get the commit is left out at 60 and served once the operating value says 120', async () => {
  const now = Date.now, before = process.env.ELANOUS_STATE_DIR;
  const root = mkdtempSync(join(tmpdir(), 'rail-source-values-')); dirs.push(root);
  let clock = 0;
  const run = (cmd: string, args: string[], cwd: string) => { const r = spawnSync(cmd, args, { cwd, encoding: 'utf8' }); return { rc: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
  // A server of its own each time: nothing of the first try is there for the second.
  const prepare = async () => {
    const s = server();
    const result = await prepareRailSource('slow', s.sha, s.work, { origin: s.mirror, runner: {
      async local(cmd: string, args: string[], cwd: string) { if (args.includes('push')) clock += 70_000; await Bun.sleep(5); return run(cmd, args.map(a => a === `slow:${s.mirror}` ? s.mirror : a), cwd); },
      async ssh(_host: string, script: string) { return run('sh', ['-c', script], s.home); },
    } });
    return { result, sha: s.sha, there: () => run('git', ['cat-file', '-e', s.sha], s.mirror).rc === 0 };
  };
  try {
    process.env.ELANOUS_STATE_DIR = root; resetOpsValuesMemo();
    Date.now = () => now() + clock;
    expect((await prepare()).result).toEqual({ ok: false, installedSha: null, detail: 'source preparation timed out' });
    expect(await setOpsValue({ key: 'rail-install.yaml#send_source_seconds', value: '120', by: 'OP', why: 'the server is busy' }, { stateRoot: root })).toMatchObject({ ok: true });
    resetOpsValuesMemo();
    const second = await prepare();
    expect(second.result).toMatchObject({ ok: true, installedSha: second.sha });
    expect(second.there()).toBe(true);
  } finally {
    Date.now = now; resetOpsValuesMemo();
    if (before === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = before;
  }
});

function codeHost() {
  const s = server(), forge = join(s.home, 'forge.git'), checkout = join(s.home, RAIL_EDGE_CHECKOUT), url = `ssh://forge${forge}`;
  const commit = (text: string) => { writeFileSync(join(s.work, 'a.txt'), text); s.git(s.work, 'add', '.'); s.git(s.work, '-c', 'user.name=s', '-c', 'user.email=s@example.invalid', 'commit', '-qm', text); return s.git(s.work, 'rev-parse', 'HEAD'); };
  let head = ''; for (let i = 0; i < 30; i++) head = commit(`v${i}`);
  s.git(s.home, 'clone', '-q', '--bare', s.work, forge);
  s.git(forge, 'config', 'uploadpack.allowFilter', 'true'); s.git(forge, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const wire = join(s.home, 'wire.sh'); writeFileSync(wire, '#!/bin/sh\nfor last; do :; done\nexec sh -c "$last"\n', { mode: 0o755 });
  const bin = join(s.home, 'bin'); mkdirSync(bin);
  const prepare = (sha: string) => prepareRailSource('far', sha, s.work, { origin: url, runner: { local: async () => ({ rc: 1, stdout: '', stderr: '' }), async ssh(_host: string, script: string) {
    const r = spawnSync('sh', ['-c', script], { cwd: s.home, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: s.home, GIT_SSH_COMMAND: wire, GIT_SSH_VARIANT: 'ssh' } });
    return { rc: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  } } });
  const push = () => { const next = commit('next'); s.git(s.work, 'push', '-q', forge, `${next}:refs/heads/next`); return next; };
  const objects = () => { const n = Object.fromEntries(s.git(checkout, 'count-objects', '-v').split('\n').map(l => l.split(': '))); return Number(n.count) + Number(n['in-pack']); };
  rmSync(checkout, { recursive: true, force: true });
  return { ...s, forge, checkout, bin, head, prepare, push, objects };
}

// The cause of that minute: the server's copy is a partial clone, and asking it for a commit it does not have made git fetch the whole history again.
test('a server that reads the code host gets only what is new, not every commit and tree again', async () => {
  const s = codeHost();
  expect(await s.prepare(s.head)).toMatchObject({ ok: true });
  const first = s.objects(), next = s.push();
  expect(first).toBeGreaterThan(60);
  expect(await s.prepare(next)).toMatchObject({ ok: true, installedSha: next });
  expect(s.objects() - first).toBe(2); // one commit, one tree
});

// 28 of the 29 servers of 12-24 have a full copy.
test('a full copy of the source stays full', async () => {
  const s = codeHost();
  s.git(s.home, 'clone', '-q', '--no-checkout', s.forge, s.checkout);
  const next = s.push();
  expect(await s.prepare(next)).toMatchObject({ ok: true, installedSha: next });
  expect(s.git(s.checkout, 'config', '--local', '--list')).not.toMatch(/promisor|partialclone/iu);
  expect(s.git(s.checkout, 'rev-list', '--objects', '--missing=print', next)).not.toContain('?');
});

test('a server where the short way fails gets the commit the old way', async () => {
  const s = codeHost();
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), log = join(s.home, 'refused');
  expect(await s.prepare(s.head)).toMatchObject({ ok: true });
  writeFileSync(join(s.bin, 'git'), `#!/bin/sh\ncase "$GIT_NO_LAZY_FETCH $*" in "1 "*" fetch "*) echo no >> '${log}'; exit 128;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const next = s.push();
  expect(await s.prepare(next)).toMatchObject({ ok: true, installedSha: next });
  expect(existsSync(log)).toBe(true);
});
