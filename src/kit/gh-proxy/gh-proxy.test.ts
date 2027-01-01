// GH-PROXY-LAYER kit — policy · cacheable / scope rules · real-gh resolution · the transparent door over a fake gh · mirror setup
// refusals. Expected values are literals (exit codes · call logs · keys), never re-derived from the kit.
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { classifyGhCall, parseGhGovernorPolicy, ghGovernorPolicyPath, type GovernorDeps } from '../gh-governor/index.js';
import { isCacheableRead, isGhShim, readScope, resolveRealGh, runGhDoor, type DoorIo } from './door.js';
import { realGit, setupMirror, mirrorTick, mirrorStatePath, refreshOnce, isFresh, reconcileConsumers, type MirrorDeps, type MirrorState } from './mirror.js';
import { ghProxyPolicyPath, parseGhProxyPolicy } from './policy.js';

const REPO = resolve(import.meta.dir, '../../..');
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'gh-proxy-kit-')); dirs.push(d); return d; };
const proxyPolicy = () => parseGhProxyPolicy(readFileSync(ghProxyPolicyPath(REPO), 'utf8'));
const govPolicy = () => parseGhGovernorPolicy(readFileSync(ghGovernorPolicyPath(REPO), 'utf8'));

function fakeGh(root: string): { bin: string; calls: () => string[] } {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  const log = join(root, 'calls.log');
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho "$*" >> '${log}'\ncase "$1" in\n  auth) echo "auth ok"; exit 0;;\n  pr) case "$2" in view) echo "view $3"; exit 0;; ready) echo "readied" >&2; exit 0;; esac;;\n  api) echo "boom" >&2; exit 4;;\nesac\nexit 9\n`);
  chmodSync(join(bin, 'gh'), 0o755);
  return { bin, calls: () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [] };
}
function capture(tty = false): DoorIo & { o: string; e: string } {
  const io = { o: '', e: '', stdoutIsTTY: tty, out: (b: Buffer) => { io.o += b.toString(); }, err: (b: Buffer) => { io.e += b.toString(); } };
  return io;
}

test('conflicting rewrite is preserved and fallback is not falsely reported as direct', () => {
  const root = tmp(), gitDir = join(root, 'consumer.git'), now = Date.now();
  expect(realGit(['init', '--bare', gitDir]).status).toBe(0);
  const upstream = 'https://github.invalid/o/r.git';
  const mirror = join(root, 'mirror.git');
  const other = 'url.file:///other-mirror/.insteadOf';
  expect(realGit(['--git-dir', gitDir, 'config', '--add', other, upstream]).status).toBe(0);
  const s: MirrorState = { schema: 1, mirror, upstream, consumers: [gitDir], lastOkAt: now, lastTryAt: now, lastError: '', fallback: false, refreshes: 1, failures: 0 };
  const d: MirrorDeps = { stateRoot: root, policy: proxyPolicy(), now: () => now, sleep: () => {}, git: realGit };
  expect(reconcileConsumers(d, s)[0].error).toContain('conflicting insteadOf');
  expect(realGit(['--git-dir', gitDir, 'config', '--get-all', `url.${mirror}.insteadOf`]).status).toBe(1);
  expect(reconcileConsumers(d, { ...s, lastError: 'offline' })[0].error).toContain('fallback blocked');
  expect(realGit(['--git-dir', gitDir, 'config', '--get-all', other]).stdout.trim()).toBe(upstream);
});

test('failed mirror falls back to the original URL without deleting other mirror values', () => {
  const root = tmp(), gitDir = join(root, 'consumer.git'), now = Date.now();
  expect(realGit(['init', '--bare', gitDir]).status).toBe(0);
  const upstream = 'https://github.invalid/o/r.git', mirror = join(root, 'mirror.git');
  const key = `url.${mirror}.insteadOf`;
  expect(realGit(['--git-dir', gitDir, 'remote', 'add', 'origin', upstream]).status).toBe(0);
  expect(realGit(['--git-dir', gitDir, 'config', '--add', key, upstream]).status).toBe(0);
  expect(realGit(['--git-dir', gitDir, 'config', '--add', key, 'https://other.invalid/']).status).toBe(0);
  const s: MirrorState = { schema: 1, mirror, upstream, consumers: [gitDir], lastOkAt: now, lastTryAt: now, lastError: 'offline', fallback: false, refreshes: 1, failures: 1 };
  const d: MirrorDeps = { stateRoot: root, policy: proxyPolicy(), now: () => now, sleep: () => {}, git: realGit };
  expect(reconcileConsumers(d, s)[0].change).toBe('to-github');
  expect(realGit(['--git-dir', gitDir, 'remote', 'get-url', 'origin']).stdout.trim()).toBe(upstream);
  expect(realGit(['--git-dir', gitDir, 'config', '--get-all', key]).stdout.trim()).toBe('https://other.invalid/');
});

describe('gh-proxy policy', () => {
  test('the shipped YAML parses', () => {
    const p = proxyPolicy();
    expect(p.shim.readCacheSec).toBe(20);
    expect(p.shim.readCacheTaggedPruneSec).toBe(21600);
    expect(p.shim.prVerbsOverRest).toBe('when_graphql_rests');
    expect(p.mirror.refreshMinIntervalSec).toBe(60);
    expect(p.mirror.refspecs).toEqual(['+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*', '+refs/pull/*/head:refs/pull/*/head']);
  });
  test('a broken refspec or number is refused', () => {
    const text = readFileSync(ghProxyPolicyPath(REPO), 'utf8');
    expect(() => parseGhProxyPolicy(text.replace("'+refs/tags/*:refs/tags/*'", "'refs/tags'"))).toThrow('mirror.refspecs');
    expect(() => parseGhProxyPolicy(text.replace(/refresh_min_interval_sec: \d+/, 'refresh_min_interval_sec: 0'))).toThrow('refresh_min_interval_sec');
  });
});

describe('cacheable reads and their scope', () => {
  test('reads are cacheable; writes, meta, watch, web and terminals are not', () => {
    const ok = (a: string[], tty = false) => isCacheableRead(classifyGhCall(a), a, tty);
    expect(ok(['pr', 'view', '7', '--json', 'state'])).toBe(true);
    expect(ok(['api', 'repos/o/r/compare/a...b'])).toBe(true);
    expect(ok(['pr', 'view', '7'], true)).toBe(false);
    expect(ok(['pr', 'ready', '7'])).toBe(false);
    expect(ok(['auth', 'status'])).toBe(false);
    expect(ok(['pr', 'checks', '7', '--watch'])).toBe(false);
    expect(ok(['run', 'watch', '12'])).toBe(false);
    expect(ok(['pr', 'view', '7', '--web'])).toBe(false);
    expect(ok(['api', '-X', 'POST', 'repos/o/r/issues'])).toBe(false);
  });
  test('repository scope is shared across worktrees; the current branch makes it per checkout', () => {
    const common = () => '/hq/repo.git';
    expect(readScope(['pr', 'view', '7'], '/hq/seats/A', {}, common)).toBe('git:/hq/repo.git');
    expect(readScope(['pr', 'view', '7'], '/hq/seats/B', {}, common)).toBe('git:/hq/repo.git');
    expect(readScope(['pr', 'view', '--json', 'state'], '/hq/seats/A', {}, common)).toBe('cwd:/hq/seats/A');
    expect(readScope(['pr', 'status'], '/hq/seats/A', {}, common)).toBe('cwd:/hq/seats/A');
    expect(readScope(['pr', 'list', '--repo', 'Acme/Widget'], '/x', {}, common)).toBe('repo:acme/widget');
    expect(readScope(['pr', 'list'], '/x', { GH_REPO: 'acme/widget' }, common)).toBe('repo:acme/widget');
    expect(readScope(['pr', 'list'], '/x', {}, () => null)).toBe('cwd:/x');
  });
});

describe('real gh resolution', () => {
  test('a shim on PATH is skipped; ELN_GH_REAL wins when it is real', () => {
    const root = tmp();
    const shimDir = join(root, 'shim'); mkdirSync(shimDir);
    writeFileSync(join(shimDir, 'gh'), readFileSync(join(REPO, 'bin', 'gh-shim', 'gh')));
    chmodSync(join(shimDir, 'gh'), 0o755);
    const { bin } = fakeGh(root);
    expect(isGhShim(join(shimDir, 'gh'))).toBe(true);
    expect(isGhShim(join(bin, 'gh'))).toBe(false);
    expect(resolveRealGh({ PATH: `${shimDir}:${bin}` })).toBe(join(bin, 'gh'));
    expect(resolveRealGh({ PATH: `${shimDir}:${bin}`, ELN_GH_REAL: join(shimDir, 'gh') })).toBe(join(bin, 'gh'));
    expect(resolveRealGh({ PATH: shimDir })).toBeNull();
  });
});

describe('a wrapper that calls the shim again', () => {
  // GH-SHIM-LOOP: PATH holds a personal `gh` wrapper that hands over to the shim. One that hides the shim's path is taken for the real gh.
  const world = (wrapperLine: (shim: string) => string) => {
    const root = tmp();
    const shim = join(REPO, 'bin', 'gh-shim', 'gh');
    const wrap = join(root, 'wrap'); mkdirSync(wrap);
    const count = join(root, 'count');
    writeFileSync(join(wrap, 'gh'), `#!/bin/sh\necho x >> '${count}'\n${wrapperLine(shim)}\n`); chmodSync(join(wrap, 'gh'), 0o755);
    const eln = join(root, 'eln'); // the governed door: it runs the gh it was told is real
    writeFileSync(eln, '#!/bin/sh\nshift\nELN_GH_DOOR=1 "$ELN_GH_REAL" "$@"\n'); chmodSync(eln, 0o755);
    const gh = fakeGh(root);
    const run = (env: Record<string, string>) => {
      const p = Bun.spawnSync([shim, 'pr', 'list'], { env: { PATH: `${wrap}:${gh.bin}:/usr/bin:/bin`, SHIM: shim, ...env }, timeout: 20_000 });
      return { rc: p.exitCode, err: p.stderr.toString(), calls: existsSync(count) ? readFileSync(count, 'utf8').trim().split('\n').length : 0, real: gh.calls() };
    };
    return { run, eln, wrap };
  };
  test('it is stopped at the first repeat, and the line names the wrapper', () => {
    const w = world(() => 'exec "$SHIM" "$@"');
    const r = w.run({ ELN_GH_ELN: w.eln });
    expect(r.rc).toBe(70);
    expect(r.calls).toBe(2); // the door's call, then the shim's own hand-over that shows the loop
    expect(r.err).toContain(`'${join(w.wrap, 'gh')}' was called as the real gh and called this shim again`);
  });
  test('the same without eln, and through a child instead of exec', () => {
    const plain = world(() => 'exec "$SHIM" "$@"').run({ ELN_GH_ELN: '/nonexistent' });
    expect([plain.rc, plain.calls]).toEqual([70, 1]);
    const child = world(() => '"$SHIM" "$@"').run({ ELN_GH_ELN: '/nonexistent' });
    expect(child.rc).toBe(70);
    expect(child.calls).toBeLessThanOrEqual(8);
  });
  test('a wrapper that names the shim is passed over, even when it clears the environment', () => {
    const environments: Record<string, string>[] = [{ ELN_GH_ELN: '/nonexistent' }, { ELN_GH_DOOR: '1' }];
    for (const env of environments) {
      const r = world(shim => `exec env -i PATH="$PATH" '${shim}' "$@"`).run(env);
      expect([r.rc, r.calls, r.real]).toEqual([9, 0, ['pr list']]); // 9 = the fake real gh's own answer
    }
  });
  test('a real gh that turns into another gh call in the same process still works', () => {
    const root = tmp(); const { bin, calls } = fakeGh(root); const shim = join(REPO, 'bin', 'gh-shim', 'gh');
    const real = join(root, 'real'); mkdirSync(real);
    writeFileSync(join(real, 'gh'), `#!/bin/sh\n[ "$1" = ext ] || exec '${bin}/gh' "$@"\nexec "$SHIM" pr view 7\n`); chmodSync(join(real, 'gh'), 0o755);
    const p = Bun.spawnSync([shim, 'ext'], { env: { PATH: `${real}:/usr/bin:/bin`, SHIM: shim, ELN_GH_DOOR: '1' } });
    expect([p.exitCode, p.stdout.toString(), calls()]).toEqual([0, 'view 7\n', ['pr view 7']]);
  });
  test('the same arguments under another PATH are another call, and a comment that names the shim is no wrapper', () => {
    const root = tmp(); const { bin, calls } = fakeGh(root); const shim = join(REPO, 'bin', 'gh-shim', 'gh');
    const real = join(root, 'real'); mkdirSync(real);
    writeFileSync(join(real, 'gh'), `#!/bin/sh\n# installed beside bin/gh-shim/gh\necho real >> '${join(root, 'seen')}'\nPATH='${bin}:/usr/bin:/bin'; export PATH; exec "$SHIM" "$@"\n`); chmodSync(join(real, 'gh'), 0o755);
    const p = Bun.spawnSync([shim, 'pr', 'view', '7'], { env: { PATH: `${real}:/usr/bin:/bin`, SHIM: shim, ELN_GH_DOOR: '1' } });
    expect([p.exitCode, p.stdout.toString(), calls()]).toEqual([0, 'view 7\n', ['pr view 7']]);
    expect(readFileSync(join(root, 'seen'), 'utf8')).toBe('real\n');
  });
  test('an ordinary call to a real gh that is a program starts no helper process', () => {
    const root = tmp(), shim = join(REPO, 'bin', 'gh-shim', 'gh'), used = join(root, 'used');
    const tools = join(root, 'tools'), real = join(root, 'real'); mkdirSync(tools); mkdirSync(real);
    // Stand-ins for all the shim could call: each writes its name and does the work.
    for (const t of ['head', 'grep', 'tr', 'cksum', 'dirname']) { writeFileSync(join(tools, t), `#!/bin/sh\necho ${t} >> '${used}'\nPATH=/usr/bin:/bin exec ${t} "$@"\n`); chmodSync(join(tools, t), 0o755); }
    symlinkSync(process.execPath, join(real, 'gh'));   // any program that is no script
    const run = (env: Record<string, string>) => {
      const p = Bun.spawnSync([shim, '--version'], { env: { PATH: `${tools}:${join(REPO, 'bin', 'gh-shim')}:${real}:/usr/bin:/bin`, LANG: 'en_US.UTF-8', ...env } });
      return [p.exitCode, p.stdout.toString(), p.stderr.toString()];
    };
    expect(run({ ELN_GH_DOOR: '1' })).toEqual([0, `${Bun.version}\n`, '']);
    expect(run({ ELN_GH_ELN: '/nonexistent' })).toEqual([0, `${Bun.version}\n`, '']);
    // Only the shim that also lies on PATH is a script, and it is known by its place.
    expect(existsSync(used) ? readFileSync(used, 'utf8') : '').toBe('');
  });
  test('a real gh whose extension calls gh once more still works', () => {
    const root = tmp(); const { bin, calls } = fakeGh(root); const shim = join(REPO, 'bin', 'gh-shim', 'gh');
    const real = join(root, 'real'); mkdirSync(real);
    writeFileSync(join(real, 'gh'), `#!/bin/sh\nif [ "$1" = ext ]; then PATH='${bin}:/usr/bin:/bin'; unset ELN_GH_REAL; "$SHIM" pr view 7; else exec '${bin}/gh' "$@"; fi\n`); chmodSync(join(real, 'gh'), 0o755);
    const p = Bun.spawnSync([shim, 'ext'], { env: { PATH: `${real}:/usr/bin:/bin`, SHIM: shim, ELN_GH_DOOR: '1' } });
    expect([p.exitCode, p.stdout.toString(), calls()]).toEqual([0, 'view 7\n', ['pr view 7']]);
  });
});

describe('the transparent door', () => {
  const setup = () => {
    const root = tmp();
    const gh = fakeGh(root);
    let now = Date.parse('2026-11-28T12:00:00.000Z');
    const gov: GovernorDeps = { stateRoot: join(root, 'state'), now: () => now, seat: 'HAND-A', policy: govPolicy() };
    const env = { PATH: `${gh.bin}:/usr/bin:/bin` };
    return { root, gh, gov, env, tick: (ms: number) => { now += ms; } };
  };

  test('an identical read inside read_cache_sec is answered from the cache; after it, GitHub again', async () => {
    const { gh, gov, env, tick } = setup();
    const opts = { env, cwd: '/x', governor: gov, policy: proxyPolicy(), commonDir: () => null };
    const a = capture(); const b = capture(); const c = capture();
    expect(await runGhDoor(['pr', 'view', '7', '--json', 'reviewDecision'], { ...opts, io: a })).toBe(0);
    tick(5_000);
    expect(await runGhDoor(['pr', 'view', '7', '--json', 'reviewDecision'], { ...opts, io: b })).toBe(0);
    tick(21_000);
    expect(await runGhDoor(['pr', 'view', '7', '--json', 'reviewDecision'], { ...opts, io: c })).toBe(0);
    expect([a.o, b.o, c.o]).toEqual(['view 7\n', 'view 7\n', 'view 7\n']);
    expect(gh.calls()).toEqual(['pr view 7 --json reviewDecision', 'pr view 7 --json reviewDecision']);
  });

  test('exit codes and stderr pass through; a failure is never cached; writes are never cached', async () => {
    const { gh, gov, env } = setup();
    const opts = { env, cwd: '/x', governor: gov, policy: proxyPolicy(), commonDir: () => null };
    const f1 = capture(); const f2 = capture(); const w1 = capture(); const w2 = capture();
    expect(await runGhDoor(['api', 'repos/o/r/pulls/1'], { ...opts, io: f1 })).toBe(4);
    expect(await runGhDoor(['api', 'repos/o/r/pulls/1'], { ...opts, io: f2 })).toBe(4);
    expect(f1.e).toBe('boom\n');
    expect(await runGhDoor(['pr', 'ready', '7'], { ...opts, io: w1 })).toBe(0);
    expect(await runGhDoor(['pr', 'ready', '7'], { ...opts, io: w2 })).toBe(0);
    expect(w1.e).toBe('readied\n');
    expect(gh.calls()).toEqual(['api repos/o/r/pulls/1', 'api repos/o/r/pulls/1', 'pr ready 7', 'pr ready 7']);
  });

  test('during a cooldown a read is refused without a call; auth status still passes through', async () => {
    const { gh, gov, env } = setup();
    mkdirSync(join(gov.stateRoot, 'gh-governor'), { recursive: true });
    writeFileSync(join(gov.stateRoot, 'gh-governor', 'cooldown.json'), JSON.stringify({ until: gov.now() + 60_000, at: gov.now(), durationSec: 60, reason: 'secondary rate limit', seat: 'JUD', label: 'pr list', hits: 1 }));
    const v = capture();
    expect(await runGhDoor(['pr', 'view', '7'], { env, cwd: '/x', governor: gov, policy: proxyPolicy(), io: v })).toBe(75);
    expect(v.o).toBe('');
    expect(v.e.startsWith('[gh-governor] SKIPPED pr view · GitHub cooldown until ')).toBe(true);
    expect(gh.calls()).toEqual([]);
    // auth is meta: stdio inherited (not captured here) — the call itself is what matters.
    expect(await runGhDoor(['auth', 'status'], { env, cwd: '/x', governor: gov, policy: proxyPolicy(), io: capture() })).toBe(0);
    expect(gh.calls()).toEqual(['auth status']);
  });

  test('no real gh → 127 with one line', async () => {
    const io = capture();
    expect(await runGhDoor(['pr', 'view', '1'], { env: { PATH: '/nonexistent' }, governor: null, policy: null, io })).toBe(127);
    expect(io.e).toBe('[gh-door] real gh not found on PATH (gh shims skipped) — install gh or fix PATH\n');
  });
});

describe('mirror setup refusals', () => {
  test('an explicit pushurl that the insteadOf would rewrite is refused; push stays GitHub otherwise', () => {
    const root = tmp();
    const consumer = join(root, 'seat.git');
    realGit(['init', '--quiet', '--bare', consumer]);
    realGit(['--git-dir', consumer, 'remote', 'add', 'origin', 'https://github.invalid/acme/widget.git']);
    realGit(['--git-dir', consumer, 'config', 'remote.origin.pushurl', 'https://github.invalid/acme/widget.git']);
    const d: MirrorDeps = { stateRoot: join(root, 'state'), policy: proxyPolicy(), now: Date.now, git: realGit, sleep: () => {} };
    const r = setupMirror(d, join(root, 'mirror.git'), 'https://github.invalid/acme/widget.git', [consumer]);
    expect(r.ok).toBe(false);
    expect(r.lines[0]).toStartWith(`REFUSE ${consumer}: explicit pushurl would follow the mirror`);
    expect(setupMirror(d, 'relative/mirror.git', 'https://github.invalid/acme/widget.git', [consumer]).lines).toEqual(['REFUSE mirror path must be absolute: relative/mirror.git']);
  });
});


describe('mirror refresh regressions', () => {
  test('failed refresh immediately falls back despite a recent successful fetch', () => {
    const root = tmp(); const stateRoot = join(root, 'state'); const mirror = join(root, 'mirror');
    mkdirSync(mirror, { recursive: true }); mkdirSync(join(stateRoot, 'gh-proxy'), { recursive: true });
    const now = Date.now();
    const s: MirrorState = { schema: 1, mirror, upstream: 'https://github.invalid/o/r.git', consumers: ['seat'], lastOkAt: now - 1000, lastTryAt: null, lastError: '', fallback: false, refreshes: 1, failures: 0 };
    writeFileSync(mirrorStatePath(stateRoot), JSON.stringify(s));
    let sleeps = 0; let fetches = 0; let routed = true;
    const d: MirrorDeps = { stateRoot, policy: proxyPolicy(), now: () => now, sleep: () => { sleeps++; }, git: (args) => {
      if (args.includes('fetch')) { fetches++; return { status: 1, stdout: '', stderr: 'offline' }; }
      if (args.includes('--get-all')) return { status: routed ? 0 : 1, stdout: routed ? s.upstream + '\n' : '', stderr: '' };
      if (args.includes('--unset-all')) { routed = false; return { status: 0, stdout: '', stderr: '' }; }
      return { status: 0, stdout: '', stderr: '' };
    } };
    const result = mirrorTick(d);
    expect(result.outcome).toBe('fail'); expect(result.fresh).toBe(false);
    expect(fetches).toBe(1); expect(sleeps).toBe(0); expect(routed).toBe(false);
    const failed = JSON.parse(readFileSync(mirrorStatePath(stateRoot), 'utf8'));
    expect(failed.fallback).toBe(true);
    expect(isFresh(failed, d.policy, now)).toBe(false);
  });
  test('a stale snapshot is rechecked under lock before fetching', () => {
    const root = tmp(), stateRoot = join(root, 'state'), now = Date.now();
    mkdirSync(join(stateRoot, 'gh-proxy'), { recursive: true });
    const s: MirrorState = { schema: 1, mirror: join(root, 'mirror'), upstream: 'https://github.invalid/o/r.git', consumers: [], lastOkAt: null, lastTryAt: null, lastError: '', fallback: true, refreshes: 0, failures: 0 };
    writeFileSync(mirrorStatePath(stateRoot), JSON.stringify({ ...s, lastOkAt: now, lastTryAt: now, refreshes: 1 }));
    let calls = 0; const d: MirrorDeps = { stateRoot, policy: proxyPolicy(), now: () => now, sleep: () => {}, git: () => { calls++; return { status: 0, stdout: '', stderr: '' }; } };
    expect(refreshOnce(d, s).result.skipped).toBe('interval'); expect(calls).toBe(0);
  });
});
