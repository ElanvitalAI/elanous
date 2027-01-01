import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { createFakeExecutableDevice, withFakeBins } from '../ux-sim/fake-bin.js';
import { debug } from '../debug/log.js';
import {
  annotateJsonStdout, decideGateDispatch, decodeRemoteRun, dispatchHeavyCheck, extractGateRemoteFlags, GATE_REMOTE_DEFAULTS, relativizeArgs,
  gateRemoteHostCap, gateReservationAlternateHosts, hostSlotScript, isValidGateHost, looksLikeHost, outsideRepoArgs, unreproducibleArgs, realGateRemoteRunner, remoteScript, remoteSelfGateArgv, remoteSupervisorScript, resolveGateRemoteSettings, resolveGatePrBase, runOnRemote, type DispatchOptions, type GateRemoteRunner, type SshResult,
} from './gate-remote.js';
import { parseGateRemoteConfig } from '../user-config.js';
import { readGateHostResources, reserveReleaseGateHosts, type GateHostResourceReading } from '../release-loop/gate-host-reservation.js';

// Spawned CLI integration checks can exceed Bun's 5 s unit-test default under concurrent gate load.
setDefaultTimeout(60_000);

const HEAD = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);
const dirs: string[] = [];
const slotDir = () => { const d = mkdtempSync(join(tmpdir(), 'gate-remote-slots-')); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fakeRunner(opts: { dirty?: boolean; push?: number; ssh?: SshResult | (() => SshResult); object?: 'commit' | 'tree' | 'missing'; origin?: string } = {}): GateRemoteRunner & { calls: string[][]; scripts: string[] } {
  const calls: string[][] = [];
  const scripts: string[] = [];
  return {
    calls, scripts,
    local(cmd, args) {
      calls.push([cmd, ...args]);
      if (args[0] === 'status') return { rc: 0, stdout: opts.dirty ? ' M src/x.ts\n' : '', stderr: '' };
      if (args[0] === 'config') return opts.origin ? { rc: 0, stdout: `${opts.origin}\n`, stderr: '' } : { rc: 1, stdout: '', stderr: 'missing origin' };
      if (args[0] === 'cat-file') return { rc: opts.object === 'missing' ? 1 : 0, stdout: `${opts.object ?? 'commit'}\n`, stderr: '' };
      if (args[0] === 'rev-parse') {
        const ref = args.at(-1)!;
        return { rc: 0, stdout: `${ref.startsWith('HEAD') ? HEAD : ref.startsWith('feature') ? 'c'.repeat(40) : MAIN}\n`, stderr: '' };
      }
      if (args[0] === 'push') return { rc: opts.push ?? 0, stdout: '', stderr: opts.push ? 'ssh: connect to host msb1 port 22: Operation timed out' : '' };
      return { rc: 0, stdout: '', stderr: '' };
    },
    ssh(host, script) {
      calls.push(['ssh', host]);
      scripts.push(script);
      if (typeof opts.ssh === 'function') return opts.ssh();
      return opts.ssh ?? { rc: 0, stdout: '{"exportOnly":[],"preexisting":[],"notExported":[],"exportRan":3,"privateRan":3}\n', stderr: 'Ran 3 tests\nwarn: x\n\n__GATE_REMOTE_RC=0\n' };
    },
  };
}

const settings = { ...GATE_REMOTE_DEFAULTS, candidates: () => ['msb1', 'elanainuc-wsl'], slotWaitSeconds: 0 };
// Real process-group contract tests keep the one-second wall limit, but poll and TERM grace are shortened
// so the supervisor's five-second production polling interval does not dominate every test run.
const TEST_SUPERVISOR_TIMING = { pollIntervalSeconds: 0.05, termGraceSeconds: 0.05 };
const TEST_SUPERVISOR_OUTER_TIMEOUT_MS = 6_000;
const sink = () => { const out: string[] = []; const err: string[] = []; return { out, err, write: { out: (t: string | Uint8Array) => { out.push(typeof t === 'string' ? t : Buffer.from(t).toString()); }, err: (t: string | Uint8Array) => { err.push(typeof t === 'string' ? t : Buffer.from(t).toString()); } } }; };

// The light pregate runs this suite inside a remote gate child (ELANOUS_GATE_REMOTE_CHILD=1); dispatch tests drop that marker.
const withoutRemoteChild = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => { const { ELANOUS_GATE_REMOTE_CHILD: _child, TSC_BASE_REF: _baseRef, ...rest } = env; return rest; };

describe('live remote spawn transport contracts', () => {
  test.each([
    ['placed execution', { stdout: 'placed output\n', stderr: 'placed warning\n\n__GATE_REMOTE_RC=3\n', exitCode: 0 }, 3, 0, 'placed output\n', 'placed warning\n'],
    ['unreachable host', { stderr: 'ssh: connection refused\n', exitCode: 255 }, 7, 1, '', 'fallback to local'],
    ['connection lost after marker', { stdout: 'partial output', stderr: '\n__GATE_REMOTE_RC=0\n', exitCode: 255 }, 7, 1, '', 'ssh-incomplete'],
  ] as const)('%s', async (_name, ssh, expectedRc, expectedLocal, expectedOut, expectedErr) => {
    await withFakeBins({ ssh }, async (bins) => {
      const localRunner = fakeRunner();
      const runner = { local: localRunner.local, ssh: realGateRemoteRunner.ssh };
      const io = sink();
      let local = 0;
      const rc = await dispatchHeavyCheck({ tool: 'ci-typecheck-changed', repo: '/r', flags: { local: false, remote: 'placed-host' },
        remoteArgv: ['check'], runLocal: () => { local++; return 7; } },
      { runner, settings, env: {}, load1: 1, write: io.write });
      expect(rc).toBe(expectedRc);
      expect(local).toBe(expectedLocal);
      expect(localRunner.calls.some(call => call[0] === 'git' && call[1] === 'rev-parse')).toBe(true);
      expect(io.out.join('')).toBe(expectedOut);
      expect(io.err.join('')).toContain(expectedErr);
      const calls = bins.calls().filter(call => call.name === 'ssh');
      expect(calls).toHaveLength(1);
      expect(calls[0]!.argv).toEqual(['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'placed-host', 'sh', '-s']);
    });
  });

  test('oversized remote output is bounded and never treated as a completed result', async () => {
    await withFakeBins({ ssh: {} }, async (bins) => {
      writeFileSync(bins.bin('ssh'), '#!/bin/sh\ndd if=/dev/zero bs=1048576 count=260 2>/dev/null\n');
      chmodSync(bins.bin('ssh'), 0o755);
      const localRunner = fakeRunner();
      const io = sink();
      let local = 0;
      const outcomes: string[] = [];
      const rc = await dispatchHeavyCheck({ tool: 'ci-typecheck-changed', repo: '/r', flags: { local: false, remote: 'placed-host' },
        remoteArgv: ['check'], runLocal: () => { local++; return 7; },
        onRemoteOutcome: (outcome) => { outcomes.push(outcome.kind === 'infra' ? `${outcome.stage}: ${outcome.reason}` : outcome.kind); } },
      { runner: { local: localRunner.local, ssh: realGateRemoteRunner.ssh }, settings, env: {}, load1: 1, write: io.write });
      expect(rc).toBe(7);
      expect(local).toBe(1);
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0]).toContain('ssh: ssh rc=null');
      expect(outcomes[0]).toContain('ENOBUFS');
      expect(io.out.join('')).toBe('');
      expect(io.err.join('')).toContain('fallback to local');
    });
  });

  test('mid-run signal termination (SIGKILL before marker) falls back without flushing partial output', async () => {
    await withFakeBins({ ssh: {} }, async (bins) => {
      writeFileSync(bins.bin('ssh'), "#!/bin/sh\nprintf 'partial'\nprintf 'connection lost\\n' >&2\nkill -KILL $$\n");
      chmodSync(bins.bin('ssh'), 0o755);
      const localRunner = fakeRunner();
      const io = sink();
      let local = 0;
      let capturedBytes = 0;
      const runner: GateRemoteRunner = {
        local: localRunner.local,
        ssh(host, script, timeoutMs) {
          const result = realGateRemoteRunner.ssh(host, script, timeoutMs);
          capturedBytes = Buffer.byteLength(result.stdout);
          return result;
        },
      };
      const rc = await dispatchHeavyCheck({ tool: 'ci-typecheck-changed', repo: '/r', flags: { local: false, remote: 'placed-host' },
        remoteArgv: ['check'], runLocal: () => { local++; return 7; } },
      { runner, settings, env: {}, load1: 1, write: io.write });
      expect(rc).toBe(7);
      expect(local).toBe(1);
      expect(capturedBytes).toBe(Buffer.byteLength('partial'));
      expect(io.out.join('')).toBe('');
      expect(io.err.join('')).toContain('ssh rc=null');
      expect(io.err.join('')).toContain('fallback to local');
      expect(localRunner.calls.filter(call => call[1] === 'push')).toHaveLength(1);
    });
  });
});

describe('dispatch decision', () => {
  test('a PR range is remote-reproducible only when its exact head is checked out and its base commit exists', () => {
    const base = 'c'.repeat(40);
    const head = 'a'.repeat(40);
    const path = 'src/기능 파일.ts';
    const gh = () => ({ status: 0, stdout: JSON.stringify({ baseRefOid: base, headRefOid: head, files: [{ path }] }) });
    const git = (args: readonly string[]) => args[0] === 'rev-parse'
      ? { status: 0, stdout: `${head}\n` }
      : args[0] === 'diff' ? { status: 0, stdout: `${path}\0` }
      : { status: 0, stdout: '' };
    expect(resolveGatePrBase('34796', '/repo', { gh, git })).toBe(base);
    expect(remoteSelfGateArgv({ changed: true, base: resolveGatePrBase('34796', '/repo', { gh, git }) ?? undefined }, ref => ref))
      .toEqual(['bun', 'bin/elanous.mjs', 'self', 'gate', '--local', '--changed', '--base', base]);
    expect(resolveGatePrBase('34796', '/repo', { gh, git: () => ({ status: 0, stdout: `${'d'.repeat(40)}\n` }) })).toBeNull();
    expect(resolveGatePrBase('34796', '/repo', { gh, git: (args) => args[0] === 'cat-file' ? { status: 1, stdout: '' } : git(args) })).toBeNull();
    expect(resolveGatePrBase('34796', '/repo', { gh, git: (args) => args[0] === 'diff' ? { status: 0, stdout: 'src/other.ts\0' } : git(args) })).toBeNull();
  });

  test('remote importer sweep carries a shard plan even when --shards was omitted', () => {
    const argv = remoteSelfGateArgv({ changed: true, base: 'origin/main', includeImporters: true }, () => { throw new Error('origin/main must stay pinned'); });
    expect(argv).toEqual(['bun', 'bin/elanous.mjs', 'self', 'gate', '--local', '--changed', '--base', 'origin/main', '--shards', '2', '--include-importers']);
    expect(remoteSelfGateArgv({ changed: true, base: 'feature', shards: 16, includeImporters: true, artifactDir: '/tmp/gate-artifacts' }, () => HEAD))
      .toEqual(['bun', 'bin/elanous.mjs', 'self', 'gate', '--local', '--changed', '--base', HEAD, '--shards', '16', '--include-importers', '--artifact-dir', '/tmp/gate-artifacts']);
    expect(remoteSelfGateArgv({ changed: true, base: 'origin/main' }, () => MAIN)).not.toContain('--shards');
    expect(remoteSelfGateArgv({ changed: true, base: 'origin/main', shards: 3, shardConcurrency: 4 }, () => MAIN))
      .toContain('--shard-concurrency');
    expect(remoteSelfGateArgv({ changed: true, base: 'origin/main', noInherit: true }, () => MAIN))
      .toContain('--no-inherit');
  });
  test('load above the threshold goes remote; at or below stays local', () => {
    expect(decideGateDispatch({ flags: { local: false }, settings, load1: 25, env: {} })).toMatchObject({ mode: 'remote', host: 'msb1' });
    expect(decideGateDispatch({ flags: { local: false }, settings, load1: 20, env: {} })).toMatchObject({ mode: 'local' });
  });
  test('the default threshold is the guardian per-cpu line × cores: msb1 32c at load 28 (0.875) stays local, 33 goes remote', () => {
    const hostSettings = resolveGateRemoteSettings(undefined, {}, 32);
    expect(decideGateDispatch({ flags: { local: false }, settings: hostSettings, load1: 28, env: {} })).toMatchObject({ mode: 'local' });
    expect(decideGateDispatch({ flags: { local: false }, settings: hostSettings, candidates: settings.candidates, load1: 33, env: {} })).toMatchObject({ mode: 'remote' });
  });
  test('--local always wins; config off stays local; explicit --remote overrides config off', () => {
    expect(decideGateDispatch({ flags: { local: true }, settings, load1: 99, env: {} })).toMatchObject({ mode: 'local', reason: 'flag-local' });
    const off = { ...settings, enabled: false };
    expect(decideGateDispatch({ flags: { local: false }, settings: off, load1: 99, env: {} })).toMatchObject({ mode: 'local', reason: 'config-off' });
    expect(decideGateDispatch({ flags: { local: false, remote: 'msb2' }, settings: off, load1: 1, env: {} })).toMatchObject({ mode: 'remote', host: 'msb2' });
  });
  test('the remote child and a test run never auto-dispatch', () => {
    expect(decideGateDispatch({ flags: { local: false, remote: true }, settings, load1: 99, env: { ELANOUS_GATE_REMOTE_CHILD: '1' } }).mode).toBe('local');
    expect(decideGateDispatch({ flags: { local: false }, settings, load1: 99, env: { NODE_ENV: 'test' } })).toMatchObject({ mode: 'local', reason: 'test-env' });
  });
  test('config > env > default', () => {
    expect(resolveGateRemoteSettings(undefined, {}, 32)).toEqual({ ...GATE_REMOTE_DEFAULTS, loadThreshold: 32 }); // guardian host_load_per_cpu_max 1.0 × 32 cores
    expect(resolveGateRemoteSettings(undefined, { ELANOUS_GATE_REMOTE: 'off', ELANOUS_GATE_REMOTE_LOAD: '12' })).toMatchObject({ enabled: false, loadThreshold: 12 });
    expect(resolveGateRemoteSettings(undefined, { ELANOUS_GATE_REMOTE_LOAD: '9'.repeat(400) }, 16).loadThreshold).toBe(16);
    expect(resolveGateRemoteSettings({ enabled: true, loadThreshold: 30, host: 'msb9' }, { ELANOUS_GATE_REMOTE: 'off', ELANOUS_GATE_REMOTE_LOAD: '12' }))
      .toMatchObject({ enabled: true, loadThreshold: 30, host: 'msb9' });
    expect(parseGateRemoteConfig({ enabled: false, hostCap: 1, host: ' msb1 ', junk: 1 })).toEqual({ enabled: false, hostCap: 1, host: 'msb1' });
    expect(parseGateRemoteConfig('x')).toBeUndefined();
    expect(parseGateRemoteConfig({ hostCap: 0 })).toBeUndefined();
    expect(parseGateRemoteConfig({ hostCap: 1.5 })).toBeUndefined();
    expect(parseGateRemoteConfig({ hostCap: 3, hostCaps: { 'msb1': 4, 'minih': 1, 'bad host': 5, wsl: 9, zero: 0 } }))
      .toEqual({ hostCap: 3, hostCaps: { 'msb1': 4, 'minih': 1 } });
    expect(parseGateRemoteConfig({ hostCaps: { 'msb1': 8 } })).toEqual({ hostCaps: { 'msb1': 8 } });
    expect(parseGateRemoteConfig({ hostCaps: { 'msb1': 1.5 } })).toBeUndefined();
    expect(resolveGateRemoteSettings({ hostCap: 9 }, {}).hostCap).toBe(8);
    const perHost = resolveGateRemoteSettings({ hostCaps: { 'msb1': 6, 'minih': 3, bad: 9 } }, {});
    expect(gateRemoteHostCap(perHost, 'msb1')).toBe(6);
    expect(gateRemoteHostCap(perHost, 'ubuntu@msb1')).toBe(6);
    expect(gateRemoteHostCap(perHost, 'minih')).toBe(3);
    expect(gateRemoteHostCap(perHost, 'other', () => undefined)).toBe(2);
    expect(gateRemoteHostCap(perHost, 'spot-a', () => ({ guardian: { capacity: { slots: 3 } } }))).toBe(3);
    expect(gateRemoteHostCap(perHost, 'msb1', () => ({ guardian: { capacity: { slots: 3 } } }))).toBe(6);
    expect(hostSlotScript(9).join('\n')).toContain('while [ $n -le 8 ]');
  });
  test('flag extraction leaves the tool arguments alone', () => {
    expect(extractGateRemoteFlags(['--remote', 'msb1', '--json', 'src/a.test.ts'])).toMatchObject({ remote: 'msb1', local: false, rest: ['--json', 'src/a.test.ts'] });
    expect(extractGateRemoteFlags(['--remote', 'src/a.test.ts'])).toMatchObject({ remote: true, rest: ['src/a.test.ts'] });
    expect(extractGateRemoteFlags(['--local', '--base', 'x']).rest).toEqual(['--base', 'x']);
    expect(extractGateRemoteFlags(['--remote', '--local']).error).toContain('cannot be combined');
    expect(extractGateRemoteFlags(['--remote', 'foo.test.js'])).toMatchObject({ remote: true, rest: ['foo.test.js'] });
    expect(extractGateRemoteFlags(['--remote', 'README'])).toMatchObject({ remote: 'README' });
    expect(extractGateRemoteFlags(['--remote=user@msb1.lan', 'a.test.ts'])).toMatchObject({ remote: 'user@msb1.lan', rest: ['a.test.ts'] });
    expect(extractGateRemoteFlags(['--remote', 'msb1.lan', 'a.test.ts'])).toMatchObject({ remote: 'msb1.lan', rest: ['a.test.ts'] });
    expect(extractGateRemoteFlags(['--remote', 'user@msb1.lan', '--json'])).toMatchObject({ remote: 'user@msb1.lan', rest: ['--json'] });
    expect(looksLikeHost('package.json')).toBe(false);
    expect(looksLikeHost('list.txt')).toBe(false);
    expect(looksLikeHost('Makefile', () => true)).toBe(false);
  });
});

const has = (tool: string) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0;

describe.each([['lockf'], ['flock']] as const)('host lock (on the host) — %s path pinned', (tool) => {
  const lockTool = has(tool);
  /** One dispatcher: a scratch $W whose run.sh marks itself started and holds its slot for `holdMs`. */
  const slotRun = (dir: string, holdMs: number) => {
    const w = mkdtempSync(join(tmpdir(), 'gate-remote-w-'));
    dirs.push(w);
    writeFileSync(join(w, 'run.sh'), `: > "$W/started"\nsleep ${holdMs / 1000}\nexit 3\n`);
    const script = ['infra() { echo "__GATE_REMOTE_INFRA=$1" >&2; exit 97; }', ...hostSlotScript(2, dir, [tool])].join('\n');
    // Own process group, so a test can kill the whole holder tree by its pid (never by pattern).
    return { w, child: spawn('sh', ['-c', script], { env: { ...process.env, W: w }, detached: true }) };
  };
  /** Both holders have taken their slots (their run.sh wrote "started") — not a fixed sleep. */
  const waitStarted = async (...ws: string[]) => {
    for (let i = 0; i < 200 && !ws.every((w) => existsSync(join(w, 'started'))); i++) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(ws.every((w) => existsSync(join(w, 'started')))).toBe(true);
  };
  const exitOf = (child: ReturnType<typeof spawn>) => new Promise<{ code: number | null; err: string }>((resolve) => {
    let err = '';
    child.stderr!.on('data', (chunk) => { err += String(chunk); });
    child.on('close', (code) => resolve({ code, err }));
  });

  test.skipIf(!lockTool)('cap 2: a third concurrent run is refused (busy); a slot frees when its run ends; the run\'s own rc passes through', async () => {
    const dir = slotDir();
    const a = slotRun(dir, 1500);
    const b = slotRun(dir, 1500);
    const aDone = exitOf(a.child);
    const bDone = exitOf(b.child);
    await waitStarted(a.w, b.w);
    const c = slotRun(dir, 0);
    const third = await exitOf(c.child);
    expect(third.code).toBe(98);
    expect(third.err).toContain('__GATE_REMOTE_BUSY=2');
    expect(existsSync(join(c.w, 'started'))).toBe(false);
    expect((await aDone).code).toBe(3);
    expect((await bDone).code).toBe(3);
    const d = slotRun(dir, 0);
    expect((await exitOf(d.child)).code).toBe(3);
    expect(existsSync(join(d.w, 'started'))).toBe(true);
  });

  test.skipIf(!lockTool)('a killed holder releases its slot (kernel lock — no staleness guess)', async () => {
    const dir = slotDir();
    const a = slotRun(dir, 30_000);
    const b = slotRun(dir, 30_000);
    const aDone = exitOf(a.child);
    const bDone = exitOf(b.child);
    await waitStarted(a.w, b.w);
    // A run that dies (its whole tree) releases its slot; a run whose ssh merely dropped keeps running and keeps it.
    process.kill(-a.child.pid!, 'SIGKILL');
    process.kill(-b.child.pid!, 'SIGKILL');
    await aDone; await bDone;
    const c = slotRun(dir, 0);
    expect((await exitOf(c.child)).code).not.toBe(98);
  });

  test.skipIf(!lockTool)(`the pinned ${tool} path is the one the script takes`, () => {
    const script = hostSlotScript(2, '/x', [tool]).join('\n');
    expect(script).toContain(tool === 'lockf' ? 'GL="lockf -k -s -t 0"' : 'GL="flock -n"');
    expect(script).not.toContain(tool === 'lockf' ? 'flock' : 'lockf');
  });
});

test('remote gate transports canonical repository identity instead of the host-local mirror origin', () => {
  const runner = fakeRunner({ origin: 'https://user:secret@GitHub.com/joosung80/elanous-agent.git?token=private' });
  const result = runOnRemote({ repo: '/repo', host: 'msb1', mirror: '~/mirror/elanous-agent.git', argv: ['bun', 'bin/elanous.mjs', 'self', 'gate', '--local'], refs: [], installPwa: false }, runner);
  expect(result.kind).toBe('ran');
  expect(runner.scripts[0]).toContain(`ELANOUS_GATE_REPOSITORY_IDENTITY='https://github.com/joosung80/elanous-agent'`);
  expect(runner.scripts[0]).not.toContain('secret');
  const scpRunner = fakeRunner({ origin: 'git@GitHub.com:joosung80/elanous-agent.git?token=private#fragment' });
  const scpResult = runOnRemote({ repo: '/repo', host: 'msb1', mirror: '~/mirror/elanous-agent.git', argv: ['bun', 'bin/elanous.mjs', 'self', 'gate', '--local'], refs: [], installPwa: false }, scpRunner);
  expect(scpResult.kind).toBe('ran');
  expect(scpRunner.scripts[0]).toContain(`ELANOUS_GATE_REPOSITORY_IDENTITY='github.com/joosung80/elanous-agent'`);
  expect(scpRunner.scripts[0]).not.toContain('private');
  expect(scpRunner.scripts[0]).not.toContain('fragment');
  expect(runner.scripts[0]).toContain('git clone -q --shared --no-checkout');
});

test('remote gate omits repository identity when the caller origin cannot be normalized', () => {
  const runner = fakeRunner({ origin: 'local-mirror-without-url-shape' });
  const result = runOnRemote({ repo: '/repo', host: 'msb1', mirror: '~/mirror/elanous-agent.git', argv: ['bun', 'bin/elanous.mjs', 'self', 'gate', '--local'], refs: [], installPwa: false }, runner);
  expect(result.kind).toBe('ran');
  expect(runner.scripts[0]).not.toContain('ELANOUS_GATE_REPOSITORY_IDENTITY=');
});

describe('host lock wiring', () => {
  test('remote scratch uses disk and refuses low free space before checkout', () => {
    const home = slotDir();
    mkdirSync(join(home, '.bun', 'bin'), { recursive: true });
    writeFileSync(join(home, '.bun', 'bin', 'df'), '#!/bin/sh\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/fake 100 99 1 99%% /var/tmp\\n"\n', { mode: 0o755 });
    const script = remoteScript({ mirror: '~/m.git', commit: HEAD, fetchShas: [HEAD], argv: ['x'], installPwa: false });
    expect(script).toContain('TMPDIR=/var/tmp; export TMPDIR');
    expect(script).toContain('mktemp -d /var/tmp/elanous-gate-remote-XXXXXXXX');
    const run = spawnSync('sh', ['-s'], { input: script, encoding: 'utf8', env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } });
    expect(run.status).toBe(97);
    expect(run.stderr).toContain('__GATE_REMOTE_INFRA=disk-low:1KiB');
    expect(run.stderr).not.toContain('clone');
  });

  test('heavy typecheck uses a stable slot checkout and a private per-slot cache', () => {
    const script = remoteScript({ mirror: '~/m.git', commit: HEAD, fetchShas: [HEAD],
      argv: ['bun', 'run', 'scripts/ci-typecheck-changed.ts', '--local'], installPwa: true, stableCheckout: true });
    expect(script).toContain('env GATE_REMOTE_SLOT="$n" sh "$W/supervise.sh"');
    expect(script).toContain('T="$HOME/.cache/elanous/gate-remote/slot$GATE_REMOTE_SLOT/checkout"');
    expect(script).toContain('ELANOUS_TSC_CACHE_DIR="$HOME/.cache/elanous/gate-remote/slot$GATE_REMOTE_SLOT/cache"');
    expect(script).toContain('git -C "$T" reset --hard -q');
    expect(script).toContain('git -C "$T" clean -ffd -q');
    expect(script).toContain('rm -rf "$T/apps/pwa/.next"');
    expect(script).not.toContain('trap \'rm -rf "$T"\' EXIT');
  });

  test('typecheck dispatch forwards stable checkout and does not run locally on remote failure', async () => {
    const runner = fakeRunner({ ssh: { rc: 97, stdout: '', stderr: '__GATE_REMOTE_INFRA=offline\n' } });
    const io = sink();
    let localCalls = 0;
    const rc = await dispatchHeavyCheck({ tool: 'ci-typecheck-changed', repo: '/r', flags: { remote: true, local: false },
      explicitRemoteOnly: true, stableCheckout: true, installPwa: true, remoteArgv: ['bun', 'run', 'scripts/ci-typecheck-changed.ts', '--local'],
      runLocal: () => { localCalls++; return 0; } }, { runner, settings, env: withoutRemoteChild(process.env), write: io.write });
    expect(rc).toBe(1);
    expect(localCalls).toBe(0);
    expect(io.err.join('')).toContain('remote unmeasured');
    expect(runner.scripts[0]).toContain('ELANOUS_TSC_CACHE_DIR="$HOME/.cache/elanous/gate-remote/slot$GATE_REMOTE_SLOT/cache"');
    expect(runner.scripts[0]).toContain('bun-install-pwa');
  });

  test('the remote script does all work inside run.sh under the slot lock', () => {
    const script = remoteScript({ mirror: '~/m.git', commit: HEAD, fetchShas: [HEAD], argv: ['x'], installPwa: false, hostCap: 2 });
    const runStart = script.indexOf("<<'__GATE_REMOTE_RUN__'");
    expect(runStart).toBeLessThan(script.indexOf('git clone'));
    expect(script.lastIndexOf('__GATE_REMOTE_RUN__')).toBeLessThan(script.indexOf('$GL "$GS/slot$n" sh "$W/supervise.sh"'));
    expect(script).toContain('POSIX::setpgid(0,0)');
    expect(script).toContain('while [ $n -le 2 ]');
  });

  test('production supervisor defaults retain the wall-limit poll and TERM grace', () => {
    const script = remoteSupervisorScript();
    expect(script).toContain('  sleep 2');
    expect(script).toContain('  sleep 5');
  });

  test('supervisor wall limit reaps its own worker group and leaves an unrelated process alive', () => {
    expect(has('perl') && has('ps')).toBe(true);
    const w = slotDir();
    writeFileSync(join(w, 'run.sh'), 'echo $$ > "$W/worker.pid"\nsleep 30\necho done\n');
    const unrelated = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    try {
      const result = spawnSync('sh', ['-s'], { input: remoteSupervisorScript(1, TEST_SUPERVISOR_TIMING), encoding: 'utf8', timeout: TEST_SUPERVISOR_OUTER_TIMEOUT_MS,
        env: { ...process.env, W: w, GATE_REMOTE_SSH_SHELL: String(process.pid) } });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(124);
      expect(existsSync(join(w, 'supervisor-timeout'))).toBe(true);
      expect(existsSync(join(w, 'worker.pid'))).toBe(true);
      const worker = Number(readFileSync(join(w, 'worker.pid'), 'utf8').trim());
      expect(Number.isSafeInteger(worker)).toBe(true);
      expect(() => process.kill(worker, 0)).toThrow();
      expect(() => process.kill(unrelated.pid!, 0)).not.toThrow();
    } finally {
      if (unrelated.pid) { try { process.kill(-unrelated.pid, 'SIGTERM'); } catch { /* already gone */ } }
    }
  });

  test('remote supervisor orphan contract: wall limit kills bun test while the shell is stopped', async () => {
    const policy = (parse(readFileSync(join(import.meta.dir, 'gate-remote-supervise.policy.yaml'), 'utf8')) as {
      test: { timeout_seconds: number; watchdog_ms: number; ready_interval_seconds: number; cleanup_margin_seconds: number };
    }).test;
    const w = slotDir();
    const runner = join(import.meta.dir, '../../scripts/test-deterministic.ts');
    expect(spawnSync('git', ['init', '-q', w]).status).toBe(0);
    writeFileSync(join(w, 'blocked.test.ts'), `
import { test } from 'bun:test';
import { writeFileSync } from 'node:fs';
test('stopped test worker', () => {
  writeFileSync('bun.pid.tmp', String(process.pid));
  require('node:fs').renameSync('bun.pid.tmp', 'bun.pid');
  process.kill(process.pid, 'SIGSTOP');
});
`);
    writeFileSync(join(w, 'run.sh'), 'exec "$BUN_EXE" "$TEST_RUNNER" ./blocked.test.ts\n');
    const supervisor = spawn('sh', ['-s'], {
      cwd: w,
      env: { ...process.env, W: w, BUN_EXE: process.execPath, TEST_RUNNER: runner, GATE_REMOTE_SSH_SHELL: String(process.pid) },
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    const exited = new Promise<number | null>((resolve, reject) => {
      supervisor.once('error', reject);
      supervisor.once('exit', resolve);
    });
    const watchdog = setTimeout(() => supervisor.kill('SIGKILL'), policy.watchdog_ms);
    try {
      supervisor.stdin.end(remoteSupervisorScript(policy.timeout_seconds, {
        ...TEST_SUPERVISOR_TIMING, cleanupMarginSeconds: policy.cleanup_margin_seconds,
      }));
      const pidFile = join(w, 'bun.pid');
      const deadline = Date.now() + policy.watchdog_ms;
      while (!existsSync(pidFile) && Date.now() < deadline) await Bun.sleep(policy.ready_interval_seconds * 1000);
      const pid = Number(readFileSync(pidFile, 'utf8'));
      expect(() => process.kill(pid, 0)).not.toThrow();
      expect(supervisor.kill('SIGSTOP')).toBe(true);
      // While the shell is stopped, only its in-group watchdog can enforce the deadline.
      await Bun.sleep(policy.timeout_seconds * 1000);
      const live = () => {
        try { process.kill(pid, 0); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
          throw error;
        }
        const ps = spawnSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' });
        // A zombie has already died. If process inspection is sandboxed, require ESRCH instead.
        if (ps.error || ps.stderr) return true;
        return ps.status !== 1 && !(ps.status === 0 && ps.stdout.trim().startsWith('Z'));
      };
      const reapDeadline = Date.now() + policy.cleanup_margin_seconds * 1000;
      while (live() && Date.now() < reapDeadline) await Bun.sleep(policy.ready_interval_seconds * 1000);
      expect({ alive: live() }).toEqual({ alive: false });
      expect(existsSync(join(w, 'supervisor-timeout'))).toBe(true);
      supervisor.kill('SIGCONT');
      expect(await exited).toBe(124);
      expect(existsSync(join(w, 'supervisor-timeout'))).toBe(true);
    } finally {
      clearTimeout(watchdog);
      if (supervisor.exitCode === null && supervisor.signalCode === null) {
        supervisor.kill('SIGCONT');
        supervisor.kill('SIGTERM');
        await exited;
      }
      if (existsSync(join(w, 'bun.pid'))) {
        const pid = Number(readFileSync(join(w, 'bun.pid'), 'utf8'));
        try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
      }
    }
  });

  test('wall limit kills a TERM-ignoring worker after the owned group leader exits', () => {
    expect(has('perl') && has('ps')).toBe(true);
    const w = slotDir();
    writeFileSync(join(w, 'run.sh'), 'echo $$ > "$W/worker.pid"\ntrap "" TERM\nsleep 30\n');
    const result = spawnSync('sh', ['-s'], { input: remoteSupervisorScript(1, TEST_SUPERVISOR_TIMING), encoding: 'utf8', timeout: TEST_SUPERVISOR_OUTER_TIMEOUT_MS,
      env: { ...process.env, W: w, GATE_REMOTE_SSH_SHELL: String(process.pid) } });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(124);
    const worker = Number(readFileSync(join(w, 'worker.pid'), 'utf8').trim());
    expect(() => process.kill(worker, 0)).toThrow();
  });

  test('wall limit reaps an exec-replaced group leader after startup ownership proof', () => {
    expect(has('perl') && has('ps')).toBe(true);
    const w = slotDir();
    writeFileSync(join(w, 'run.sh'), 'echo $$ > "$W/worker.pid"\nexec sleep 30\n');
    const result = spawnSync('sh', ['-s'], { input: remoteSupervisorScript(1, TEST_SUPERVISOR_TIMING), encoding: 'utf8', timeout: TEST_SUPERVISOR_OUTER_TIMEOUT_MS,
      env: { ...process.env, W: w, GATE_REMOTE_SSH_SHELL: String(process.pid) } });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(124);
    expect(existsSync(join(w, 'supervisor-timeout'))).toBe(true);
    const worker = Number(readFileSync(join(w, 'worker.pid'), 'utf8').trim());
    expect(spawnSync('sh', ['-c', `kill -0 ${worker} 2>/dev/null`]).status).not.toBe(0);
  });

  test('remote supervisor orphan contract: supervisor reaps its worker when the owning SSH shell disappears', async () => {
    expect(has('perl') && has('ps')).toBe(true);
    const w = slotDir();
    writeFileSync(join(w, 'run.sh'), 'echo $$ > "$W/worker.pid.tmp"\nmv "$W/worker.pid.tmp" "$W/worker.pid"\nsleep 30\necho done\n');
    writeFileSync(join(w, 'supervise.sh'), remoteSupervisorScript(30, TEST_SUPERVISOR_TIMING));
    const supervisor = spawn('sh', ['-c', '(sleep 30 >/dev/null 2>&1 & echo $! > "$W/owner.pid.tmp" && mv "$W/owner.pid.tmp" "$W/owner.pid")\nwhile [ ! -f "$W/owner.pid" ]; do sleep 0.01; done\nGATE_REMOTE_SSH_SHELL=$(cat "$W/owner.pid"); export GATE_REMOTE_SSH_SHELL\nexec sh "$W/supervise.sh"'], {
      env: { ...process.env, W: w },
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    const exited = new Promise<number | null>((resolve, reject) => {
      supervisor.once('error', reject);
      supervisor.once('exit', resolve);
    });
    const watchdog = setTimeout(() => supervisor.kill('SIGKILL'), TEST_SUPERVISOR_OUTER_TIMEOUT_MS);
    try {
      const ownerPidFile = join(w, 'owner.pid');
      const pidFile = join(w, 'worker.pid');
      const deadline = Date.now() + TEST_SUPERVISOR_OUTER_TIMEOUT_MS;
      while ((!existsSync(ownerPidFile) || !existsSync(pidFile)) && Date.now() < deadline) await Bun.sleep(20);
      expect(existsSync(ownerPidFile)).toBe(true);
      expect(existsSync(pidFile)).toBe(true);
      const owner = Number(readFileSync(ownerPidFile, 'utf8').trim());
      const worker = Number(readFileSync(pidFile, 'utf8').trim());
      expect(() => process.kill(owner, 0)).not.toThrow();
      expect(() => process.kill(worker, 0)).not.toThrow();
      process.kill(owner, 'SIGKILL');
      const killDeadline = Date.now() + TEST_SUPERVISOR_OUTER_TIMEOUT_MS;
      while (Date.now() < killDeadline) {
        try { process.kill(owner, 0); await Bun.sleep(10); } catch { break; }
      }
      expect(await exited).toBe(125);
      expect(existsSync(join(w, 'supervisor-infra'))).toBe(true);
      expect(() => process.kill(worker, 0)).toThrow();
    } finally {
      clearTimeout(watchdog);
      if (supervisor.exitCode === null && supervisor.signalCode === null) {
        supervisor.kill('SIGKILL');
        await exited;
      }
      for (const name of ['owner.pid', 'worker.pid']) {
        if (existsSync(join(w, name))) {
          const pid = Number(readFileSync(join(w, name), 'utf8').trim());
          try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
        }
      }
    }
  });

  test.each([
    ['missing worker', false, String(process.pid), 'supervisor-worker-unreadable'],
    ['empty owner', true, '', 'supervisor-owner-invalid'],
    ['invalid owner', true, '-1', 'supervisor-owner-invalid'],
    ['unavailable owner', true, String(2 ** 31 - 1), 'supervisor-owner-unavailable'],
  ] as const)('remote supervisor orphan contract: refuses %s without starting a worker', (_case, hasWorker, owner, reason) => {
    const w = slotDir();
    if (hasWorker) writeFileSync(join(w, 'run.sh'), 'echo started > "$W/started"\n');
    const before = readdirSync(w);
    const result = spawnSync('sh', ['-s'], {
      input: remoteSupervisorScript(), encoding: 'utf8', timeout: TEST_SUPERVISOR_OUTER_TIMEOUT_MS,
      env: { ...process.env, W: w, GATE_REMOTE_SSH_SHELL: owner },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(97);
    expect(result.stderr).toBe(`__GATE_REMOTE_INFRA=${reason}\n`);
    expect(result.stdout).toBe('');
    expect(readdirSync(w)).toEqual(before);
  });

  test('a naturally completed worker keeps its exit code without a supervisor failure marker', () => {
    expect(has('perl') && has('ps')).toBe(true);
    const w = slotDir();
    writeFileSync(join(w, 'run.sh'), 'exit 124\n');
    const result = spawnSync('sh', ['-s'], { input: remoteSupervisorScript(30), encoding: 'utf8', timeout: 12_000,
      env: { ...process.env, W: w, GATE_REMOTE_SSH_SHELL: String(process.pid) } });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(124);
    expect(existsSync(join(w, 'supervisor-timeout'))).toBe(false);
    expect(existsSync(join(w, 'supervisor-infra'))).toBe(false);
  });

  test('a broken stderr pipe reaps the owned worker group', () => {
    expect(has('perl') && has('ps')).toBe(true);
    const w = slotDir();
    writeFileSync(join(w, 'run.sh'), 'echo $$ > "$W/worker.pid"\nsleep 30\n');
    const result = spawnSync('sh', ['-s'], { input: `exec 2>&-\n${remoteSupervisorScript(30)}`, encoding: 'utf8', timeout: 12_000,
      env: { ...process.env, W: w, GATE_REMOTE_SSH_SHELL: String(process.pid) } });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(125);
    expect(existsSync(join(w, 'supervisor-infra'))).toBe(true);
    const worker = Number(readFileSync(join(w, 'worker.pid'), 'utf8').trim());
    expect(spawnSync('sh', ['-c', `kill -0 ${worker} 2>/dev/null`]).status).not.toBe(0);
  });

  test('busy marker carries the host-observed occupied slots and load', () => {
    const runner = fakeRunner({ ssh: { rc: 98, stdout: '', stderr: '__GATE_REMOTE_BUSY=4;load1=31.5\n' } });
    expect(runOnRemote({ repo: '/r', host: 'msb1', mirror: '~/m.git', argv: ['x'], hostCap: 4 }, runner))
      .toEqual({ kind: 'busy', occupied: 4, load1: 31.5, rc: 98 });
    expect(runner.scripts[0]).toContain('while [ $n -le 4 ]');
    expect(runner.scripts[0]).toContain('load1=$(load1)');
  });

  test('an empty optional load sample preserves the legacy busy classification', () => {
    const runner = fakeRunner({ ssh: { rc: 98, stdout: '', stderr: '__GATE_REMOTE_BUSY=4;load1=\n' } });
    expect(runOnRemote({ repo: '/r', host: 'msb1', mirror: '~/m.git', argv: ['x'], hostCap: 4 }, runner))
      .toEqual({ kind: 'busy', occupied: 4, load1: null, rc: 98 });
  });

  test.each([
    ['load above configured threshold', 41.2, 40],
    ['slots full while load is below threshold', 18.5, 40],
  ])('reports %s on every busy poll and names the wait resolution', async (_case, load1, threshold) => {
    let sshCalls = 0;
    let clock = 0;
    const runner = fakeRunner({ ssh: () => {
      if (++sshCalls === 1) {
        clock += 7000; // Initial SSH setup is not slot waiting time.
        return { rc: 98, stdout: '', stderr: `__GATE_REMOTE_BUSY=2;load1=${load1}\n` };
      }
      return { rc: 0, stdout: 'remote check\n', stderr: '\n__GATE_REMOTE_RC=0\n' };
    } });
    const io = sink();
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' }, explicitRemoteOnly: true,
      remoteArgv: ['x'], runLocal: () => { throw new Error('must not run locally'); } },
    { runner, settings: { ...settings, loadThreshold: threshold, slotWaitSeconds: 30 }, env: {}, load1: 1, write: io.write,
      now: () => clock, sleep: async (ms) => { clock += ms; }, log: (event, data) => events.push({ event, data }) });
    expect(rc).toBe(0);
    expect(io.err.slice(0, 2)).toEqual([
      '[gate.remote] waiting on msb1 — reason=host-busy load=' + load1 + '/' + threshold + ' slots=2/2 elapsed=0s\n',
      '[gate.remote] wait ended on msb1 — reason=slot-open elapsed=15s\n',
    ]);
    expect(io.err.slice(2)).toEqual(['']);
    expect(events).toEqual([
      { event: 'wait-reason', data: { tool: 'self-gate', host: 'msb1', reason: 'host-busy', load1, loadThreshold: threshold, occupied: 2, cap: 2, elapsedMs: 0 } },
      { event: 'wait-ended', data: { tool: 'self-gate', host: 'msb1', reason: 'slot-open', elapsedMs: 15000 } },
    ]);
  });

  test('an explicit host uses its own configured cap and reports observed occupancy on busy', async () => {
    const runner = fakeRunner({ ssh: { rc: 98, stdout: '', stderr: '__GATE_REMOTE_BUSY=3\n' } });
    const io = sink();
    const configured = resolveGateRemoteSettings({ hostCaps: { 'msb1': 6, 'minih': 3 }, slotWaitSeconds: 0 }, {});
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'minih' }, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { throw new Error('local gate must not run'); } },
      { runner, settings: configured, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(1);
    expect(runner.scripts[0]).toContain('while [ $n -le 3 ]');
    expect(io.err.join('')).toContain('occupied 3/3');
  });

  test('a busy host is retried, then self gate fails without running locally', async () => {
    const runner = fakeRunner({ ssh: { rc: 98, stdout: '', stderr: '__GATE_REMOTE_BUSY\n' } });
    const io = sink();
    let local = 0;
    let clock = 0;
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { local++; return 0; } },
      { runner, settings: { ...settings, slotWaitSeconds: 30 }, env: {}, load1: 1, write: io.write, now: () => clock, sleep: async (ms) => { clock += ms; } });
    expect(rc).toBe(1);
    expect(local).toBe(0);
    // Attempts at t=0 and t=15s; the wait to t=30s reaches the deadline, so no third attempt.
    expect(runner.calls.filter((c) => c[0] === 'ssh').length).toBe(2);
    expect(io.err.join('')).toContain('remote unmeasured on msb1 (stage=host-busy, rc=98) — host-busy');
  });

  test('a slot that frees exactly at the deadline is not used — the expired wait stays remote-unmeasured', async () => {
    let calls = 0;
    const runner = fakeRunner({ ssh: () => (++calls < 3
      ? { rc: 98, stdout: '', stderr: '__GATE_REMOTE_BUSY\n' }
      : { rc: 0, stdout: 'remote', stderr: '\n__GATE_REMOTE_RC=0\n' }) });
    const io = sink();
    let local = 0;
    let clock = 0;
    await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { local++; return 0; } },
      { runner, settings: { ...settings, slotWaitSeconds: 20 }, env: {}, load1: 1, write: io.write, now: () => clock, sleep: async (ms) => { clock += ms; } });
    expect(calls).toBe(2);
    expect(local).toBe(0);
    expect(io.err.join('')).toContain('remote unmeasured on msb1 (stage=host-busy, rc=98) — host-busy');
    expect(io.out.join('')).toBe('');
  });
});

describe('onRemoteOutcome hook (self gate --artifact-dir fetch)', () => {
  test('called once with the ran outcome and the runner; the rc and output stay the tool\'s own', async () => {
    const runner = fakeRunner({ ssh: { rc: 0, stdout: 'out', stderr: '\n__GATE_REMOTE_RC=1\n' } });
    const io = sink();
    const seen: string[] = [];
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'minih' }, remoteArgv: ['x'], runLocal: () => { throw new Error('no local'); },
      onRemoteOutcome: (outcome, host, r) => { seen.push(`${outcome.kind}@${host}`); expect(r).toBe(runner); } },
      { runner, settings, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(1);
    expect(seen).toEqual(['ran@minih']);
    expect(io.out.join('')).toBe('out');
  });

  test('a throwing hook never changes the rc (fetch failure is not a verdict)', async () => {
    const runner = fakeRunner({ ssh: { rc: 0, stdout: '', stderr: '\n__GATE_REMOTE_RC=0\n' } });
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, remoteArgv: ['x'], runLocal: () => { throw new Error('no local'); },
      onRemoteOutcome: () => { throw new Error('fetch exploded'); } },
      { runner, settings, env: {}, load1: 1, write: sink().write });
    expect(rc).toBe(0);
  });

  test('infra reaches the hook without a local fallback; a local decision never calls it', async () => {
    const order: string[] = [];
    await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { order.push('local'); return 0; },
      onRemoteOutcome: (outcome) => { order.push(outcome.kind); } },
      { runner: fakeRunner({ ssh: { rc: 255, stdout: '', stderr: 'timed out' } }), settings, env: {}, load1: 1, write: sink().write });
    expect(order).toEqual(['infra']);
    const none: string[] = [];
    await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: true }, remoteArgv: ['x'], runLocal: () => 0, onRemoteOutcome: (o) => { none.push(o.kind); } },
      { runner: fakeRunner(), settings, env: {}, load1: 1, write: sink().write });
    expect(none).toEqual([]);
  });
});

describe('self gate explicit remote placement', () => {
  test('a fresh selected state root initializes its empty reservation directory before remote placement', async () => {
    const root = slotDir();
    const runner = fakeRunner();
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'mshq' },
      explicitRemoteOnly: true, reservationRoot: root, remoteArgv: ['x'], runLocal: () => { throw new Error('must stay remote'); } },
    { runner, settings, env: {}, load1: 1, write: sink().write });
    expect(rc).toBe(0);
    const reservations = join(root, 'release', 'gate-host-reservations');
    expect(readdirSync(reservations)).toEqual([]);
    expect(statSync(reservations).mode & 0o777).toBe(0o700);
    expect(runner.calls).toContainEqual(['ssh', 'mshq']);
  });

  test('reservation directory initialization failure stays unmeasured and never starts the remote runner', async () => {
    const parent = slotDir();
    const root = join(parent, 'not-a-directory');
    writeFileSync(root, 'file blocks ledger parent');
    const runner = fakeRunner();
    const io = sink();
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'mshq' },
      explicitRemoteOnly: true, reservationRoot: root, remoteArgv: ['x'], runLocal: () => { throw new Error('must stay remote'); } },
    { runner, settings, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(1);
    expect(io.err.join('')).toContain('remote unmeasured — reservation directory initialization failed:');
    expect(runner.calls.some(([kind]) => kind === 'ssh')).toBe(false);
  });

  test('production probe resolves the configured Pod pool and reads its ledger without an injected runner', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'production-probe-seed', ['msb1']);
    release();
    const leaseRoot = slotDir();
    const previousLeaseDir = process.env.ELANOUS_POD_LEASE_DIR;
    process.env.ELANOUS_POD_LEASE_DIR = leaseRoot;
    try {
      await withFakeBins({ kubectl: { stdout: '{"items":[]}' } }, async (fakeBins) => {
        const io = sink();
        const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: process.cwd(), flags: { local: false, remote: 'msb1' },
          reservationRoot: root, explicitRemoteOnly: true, localOnlyReason: 'intentional fixture stop', remoteArgv: ['x'], runLocal: () => 0 },
        { settings, env: { ...withoutRemoteChild(fakeBins.env), ELANOUS_POD_POOL: 'probe-msb1@msb1:1', NODE_ENV: 'test' }, load1: 1, write: io.write });
        expect(rc).toBe(1);
        expect(io.err.join('')).toContain('intentional fixture stop');
        expect(io.err.join('')).not.toContain('host-reserved');
        expect(fakeBins.calls().filter(call => call.name === 'kubectl')).toContainEqual(expect.objectContaining({
          argv: expect.arrayContaining(['--context', 'probe-msb1', 'get', 'pods', '--all-namespaces']),
        }));
      });
    } finally {
      if (previousLeaseDir === undefined) delete process.env.ELANOUS_POD_LEASE_DIR;
      else process.env.ELANOUS_POD_LEASE_DIR = previousLeaseDir;
    }
  });

  test('the selected gate host is probed from resource ledgers before dispatch', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'test-probe-seed', ['msb1']);
    release();
    const measured = readGateHostResources({ leases: [], activeJobs: [] });
    const hosts: string[] = [];
    const runner = fakeRunner();
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
      reservationRoot: root, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { throw new Error('remote only'); } },
    { runner, settings, env: {}, load1: 1, write: sink().write, readHostResources: host => { hosts.push(host); return measured; } });
    expect(rc).toBe(0);
    expect(hosts).toEqual(['msb1']);
    expect(runner.calls.some(([kind, host]) => kind === 'ssh' && host === 'msb1')).toBe(true);
  });

  test('an unreadable Pod ledger does not hide a concrete release reservation owner', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'graph-run-live', ['msb1']);
    try {
      const runner = fakeRunner();
      const io = sink();
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
        reservationRoot: root, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { throw new Error('remote only'); } },
      { runner, settings, env: {}, load1: 1, write: io.write,
        readHostResources: () => ({ status: 'unmeasurable', empty: null, reason: 'pod-list-unavailable' }) });
      expect(rc).toBe(1);
      expect(runner.calls.some(([kind]) => kind === 'ssh')).toBe(false);
      expect(io.err.join('')).toContain('graph-run-live holds msb1');
      expect(io.err.join('')).toContain('owner=graph-run-live');
    } finally { release(); }
  });

  test('an unavailable Pod probe without a release claim warns and proceeds remotely', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'probe-seed', ['msb1']);
    release();
    const runner = fakeRunner();
    const io = sink();
    let localCalls = 0;
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
      reservationRoot: root, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { localCalls++; return 0; } },
    { runner, settings, env: {}, load1: 1, write: io.write,
      readHostResources: () => ({ status: 'unmeasurable', empty: null, reason: 'pod-list-unavailable' }) });
    expect(rc).toBe(0);
    expect(localCalls).toBe(0);
    expect(runner.calls).toContainEqual(['ssh', 'msb1']);
    expect(io.err.join('')).toContain('host reservation probe unavailable on msb1: pod-list-unavailable; no active release claim — proceeding remotely');
    expect(io.err.join('')).not.toContain('host-reserved');
  });

  test('each diagnosed Pod probe failure warns through when free and stays blocked behind a live release claim', async () => {
    const reasons = ['pod-pool-unconfigured', 'host-not-in-pod-pool', 'kubectl-unavailable', 'kubectl-context-missing', 'kubectl-api-unavailable'] as const;
    for (const reason of reasons) {
      const reservedRoot = slotDir();
      const release = reserveReleaseGateHosts(reservedRoot, `claim-${reason}`, ['msb1']);
      try {
        const reservedRunner = fakeRunner();
        const reserved = sink();
        const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
          explicitRemoteOnly: true, reservationRoot: reservedRoot, remoteArgv: ['x'], runLocal: () => 0 },
        { runner: reservedRunner, settings, env: {}, load1: 1, write: reserved.write,
          readHostResources: () => ({ status: 'unmeasurable', empty: null, reason }) });
        expect(rc).toBe(1);
        expect(reservedRunner.calls.some(([kind]) => kind === 'ssh')).toBe(false);

        const freeRunner = fakeRunner();
        const free = sink();
        const freeRoot = slotDir();
        mkdirSync(join(freeRoot, 'release', 'gate-host-reservations'), { recursive: true });
        const freeRc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
          explicitRemoteOnly: true, reservationRoot: freeRoot, remoteArgv: ['x'], runLocal: () => 1 },
        { runner: freeRunner, settings, env: {}, load1: 1, write: free.write,
          readHostResources: () => ({ status: 'unmeasurable', empty: null, reason }) });
        if (freeRc !== 0) throw new Error(`${reason}: ${free.err.join('')}`);
        expect(freeRc).toBe(0);
        expect(freeRunner.calls).toContainEqual(['ssh', 'msb1']);
        expect(free.err.join('')).toContain(`host reservation probe unavailable on msb1: ${reason}; no active release claim — proceeding remotely`);
      } finally { release(); }
    }
  });

  test('an empty Pod probe failure reason still warns and permits a claim-free host', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'probe-seed', ['msb1']);
    release();
    const runner = fakeRunner();
    const io = sink();
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
      reservationRoot: root, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { throw new Error('remote only'); } },
    { runner, settings, env: {}, load1: 1, write: io.write,
      readHostResources: () => ({ status: 'unmeasurable', empty: null, reason: '' } as unknown as GateHostResourceReading) });
    expect(rc).toBe(0);
    expect(io.err.join('')).toContain('host reservation probe unavailable on msb1: unspecified; no active release claim — proceeding remotely');
    expect(runner.calls).toContainEqual(['ssh', 'msb1']);
  });

  test('a free but unmeasured alternate is rejected and reports its probe reason', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'gate-run', ['msb1']);
    try {
      const runner = fakeRunner();
      const io = sink();
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
        explicitRemoteOnly: true, reservationRoot: root, reservationWaitSeconds: 0, remoteArgv: ['x'], runLocal: () => 0 },
      { runner, settings, env: {}, load1: 1, write: io.write,
        readHostResources: () => ({ status: 'unmeasurable', empty: null, reason: '' } as unknown as GateHostResourceReading) });
      expect(rc).toBe(1);
      expect(runner.calls.some(([kind]) => kind === 'ssh')).toBe(false);
      expect(io.err.join('')).toContain('host reservation probe unavailable on elanainuc-wsl: unspecified; alternate not selected');
      expect(io.err.join('')).toContain('owner=gate-run');
    } finally { release(); }
  });

  test('a Pod probe failure after a release claim clears warns and then proceeds', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'gate-run', ['msb1']);
    let clock = Date.parse('2026-10-27T00:00:00.000Z');
    let probeCount = 0;
    const runner = fakeRunner();
    const io = sink();
    try {
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
        explicitRemoteOnly: true, reservationRoot: root, reservationAltHosts: [], reservationWaitSeconds: 10, remoteArgv: ['x'],
        runLocal: () => { throw new Error('remote only'); } },
      { runner, settings, env: {}, load1: 1, write: io.write, now: () => clock,
        sleep: async (ms) => { clock += ms; release(); },
        readHostResources: () => ++probeCount === 1
          ? readGateHostResources({ leases: [], activeJobs: [] })
          : ({ status: 'unmeasurable', empty: null, reason: 'pod-list-unavailable' }) });
      expect(rc).toBe(0);
      expect(runner.calls).toContainEqual(['ssh', 'msb1']);
      expect(io.err.join('')).toContain('host reservation probe unavailable on msb1: pod-list-unavailable; no active release claim — proceeding remotely');
      expect(io.err.join('')).not.toContain('host-reserved released');
    } finally { release(); }
  });

  test('an occupied Pod ledger reroutes the selected gate host to a measured free pool host', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'resource-probe-seed', ['msb1']);
    release();
    const occupied = readGateHostResources({ leases: [{ pid: 44, startedAt: 'start', at: 'now', stage: 'authoring' }], activeJobs: [] });
    const free = readGateHostResources({ leases: [], activeJobs: [] });
    const probed: string[] = [];
    const runner = fakeRunner();
    const io = sink();
    const observations: Array<{ event: string; data: unknown }> = [];
    const originalLog = debug.log;
    (debug as { log: typeof debug.log }).log = ((category, event, data) => {
      if (category === 'gate.remote') observations.push({ event, data });
    }) as typeof debug.log;
    try {
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
        reservationRoot: root, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { throw new Error('remote only'); } },
      { runner, settings, env: {}, load1: 1, write: io.write, readHostResources: host => {
        probed.push(host);
        return host === 'msb1' ? occupied : free;
      } });
      expect(rc).toBe(0);
      expect(probed).toEqual(['msb1', 'elanainuc-wsl']);
      expect(runner.calls).toContainEqual(['ssh', 'elanainuc-wsl']);
      expect(io.err.join('')).toContain('Pod resource pool occupied (1 reservations) on msb1');
      expect(io.err.join('')).toContain('rerouting to elanainuc-wsl');
      expect(observations).toContainEqual(expect.objectContaining({
        event: 'host-reserved-reroute',
        data: expect.objectContaining({ reason: 'Pod resource pool occupied (1 reservations) on msb1', podReservations: 1 }),
      }));
    } finally { debug.log = originalLog; }
  });

  test('a Pod pool reservation without a runId reports its measured count and host', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'resource-probe-seed', ['msb2']);
    release();
    const occupied = readGateHostResources({ leases: [
      { pid: 44, startedAt: 'start', at: 'now', stage: 'authoring' },
      { pid: 45, startedAt: 'start', at: 'now', stage: 'job', job: 'job-45', context: 'ctx', namespace: 'ns' },
    ], activeJobs: [] });
    const io = sink();
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb2' },
      reservationRoot: root, reservationAltHosts: [], reservationWaitSeconds: 0, explicitRemoteOnly: true,
      remoteArgv: ['x'], runLocal: () => { throw new Error('remote only'); } },
    { runner: fakeRunner(), settings, env: {}, load1: 1, write: io.write, readHostResources: () => occupied });
    expect(rc).toBe(1);
    expect(io.err.join('')).toContain('Pod resource pool occupied (2 reservations) on msb2');
    expect(io.err.join('')).not.toContain('owner=unknown');
  });

  test('changed typecheck keeps msb1 fixed and becomes unmeasured during a release reservation', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'gate-run', ['msb1']);
    try {
      const runner = fakeRunner();
      const io = sink();
      let localCalls = 0;
      const rc = await dispatchHeavyCheck({ tool: 'ci-typecheck-changed', repo: '/r', flags: { local: false, remote: 'msb1' },
        explicitRemoteOnly: true, reservationRoot: root, remoteArgv: ['x'], runLocal: () => { localCalls++; return 0; } },
      { runner, settings, env: {}, load1: 1, write: io.write });
      expect(rc).toBe(1);
      expect(localCalls).toBe(0);
      expect(runner.calls.some(([kind]) => kind === 'ssh')).toBe(false);
      expect(io.err.join('')).toContain('remote unmeasured');
      expect(io.err.join('')).not.toContain('using minih');
    } finally { release(); }
  });

  test.each(['ci-typecheck-changed', 'public-export-test-run'] as const)(
    '%s refuses a reserved aws1 without suggesting unverified hosts, then runs when free', async (tool) => {
      const root = slotDir();
      const release = reserveReleaseGateHosts(root, 'release-gate-fixture', ['aws1']);
      const runner = fakeRunner();
      const io = sink();
      const opts: DispatchOptions = { tool, repo: '/r', flags: { local: false, remote: 'aws1' },
        reservationRoot: root, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { throw new Error('remote only'); } };
      try {
        expect(await dispatchHeavyCheck(opts, { runner, settings, env: {}, load1: 1, write: io.write })).toBe(1);
        expect(runner.calls.some(([kind]) => kind === 'ssh')).toBe(false);
        expect(io.err.join('')).toContain('host-reserved: aws1');
        expect(io.err.join('')).not.toContain('--remote ');
      } finally { release(); }
      const free = sink();
      expect(await dispatchHeavyCheck(opts, { runner, settings, env: {}, load1: 1, write: free.write })).toBe(0);
      expect(runner.calls.some(([kind, host]) => kind === 'ssh' && host === 'aws1')).toBe(true);
    });

  test.each([['msb1', 'msb1'], [true, 'msb1']] as const)(
    'a release reservation reroutes self gate %s to the free WSL host without local execution', async (remote, reservedHost) => {
      const root = slotDir();
      const release = reserveReleaseGateHosts(root, 'gate-run', [reservedHost]);
      try {
        const runner = fakeRunner();
        const io = sink();
        let localCalls = 0;
        const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote },
          explicitRemoteOnly: true, reportRemoteHost: true, reservationRoot: root, remoteArgv: ['x'],
          runLocal: () => { localCalls++; return 0; } },
        { runner, settings, env: {}, load1: 1, write: io.write });
        expect(rc).toBe(0);
        expect(localCalls).toBe(0);
        expect(runner.calls).toContainEqual(['ssh', 'elanainuc-wsl']);
        expect(runner.calls.some(([kind, target]) => kind === 'ssh' && target === reservedHost)).toBe(false);
        expect(io.err.join('')).toContain(`host-reserved: ${reservedHost} (release gate gate-run holds ${reservedHost})`);
        expect(io.err.join('')).toContain('owner=gate-run');
        expect(io.err.join('')).toMatch(/reserved-at=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
        expect(io.err.join('')).toContain('rerouting to elanainuc-wsl');
        expect(io.err.join('')).not.toContain('using minih');
      } finally { release(); }
  });

  test('an explicitly selected WSL host stays selected while msb1 is reserved', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'gate-run', ['msb1']);
    try {
      const runner = fakeRunner();
      const io = sink();
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'elanainuc-wsl' },
        explicitRemoteOnly: true, reportRemoteHost: true, reservationRoot: root, remoteArgv: ['x'],
        runLocal: () => { throw new Error('must stay remote'); } },
      { runner, settings, env: {}, load1: 1, write: io.write });
      expect(rc).toBe(0);
      expect(runner.calls).toContainEqual(['ssh', 'elanainuc-wsl']);
      expect(io.err.join('')).toContain('executed on elanainuc-wsl (rc=0)');
    } finally { release(); }
  });

  test('an SSH user prefix still matches the reserved machine and reroutes with the prefix kept', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'gate-run', ['msb1']);
    try {
      const runner = fakeRunner();
      const io = sink();
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'agent@msb1' },
        explicitRemoteOnly: true, reservationRoot: root, remoteArgv: ['x'], runLocal: () => { throw new Error('must stay remote'); } },
      { runner, settings, env: {}, load1: 1, write: io.write });
      expect(rc).toBe(0);
      expect(runner.calls).toContainEqual(['ssh', 'agent@elanainuc-wsl']);
      expect(io.err.join('')).toContain('host-reserved: agent@msb1');
      expect(io.err.join('')).toContain('rerouting to agent@elanainuc-wsl');
    } finally { release(); }
  });

  test('a reserved msb1 whose alternative is reserved too ends unmeasured with owner and stamp', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'gate-run', ['msb1', 'elanainuc-wsl']);
    try {
      const runner = fakeRunner();
      const io = sink();
      let localCalls = 0;
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
        explicitRemoteOnly: true, reportRemoteHost: true, reservationRoot: root, remoteArgv: ['x'],
        runLocal: () => { localCalls++; return 0; } },
      { runner, settings, env: {}, load1: 1, write: io.write });
      expect(rc).toBe(1);
      expect(localCalls).toBe(0);
      expect(runner.calls).toEqual([]);
      const err = io.err.join('');
      expect(err).toContain('remote unmeasured on msb1 (stage=host-reserved, rc=unknown)');
      expect(err).toContain('owner=gate-run');
      const stamp = /reserved-at=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.exec(err);
      expect(stamp).toBeTruthy();
      expect(Math.abs(Date.parse(`${stamp![1]}Z`) - Date.now())).toBeLessThan(60_000);
      expect(err).toContain('waited=0s');
    } finally { release(); }
  });

  test('a reserved msb1 waits bounded for the release and then runs on the reserved host', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'gate-run', ['msb1', 'elanainuc-wsl']);
    let released = false;
    const drop = () => { if (!released) { released = true; release(); } };
    try {
      const runner = fakeRunner();
      const io = sink();
      let clock = Date.parse('2026-10-27T00:00:00.000Z');
      const sleeps: number[] = [];
      let localCalls = 0;
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
        explicitRemoteOnly: true, reservationRoot: root, remoteArgv: ['x'], reservationWaitSeconds: 30,
        runLocal: () => { localCalls++; return 0; } },
      { runner, settings, env: {}, load1: 1, write: io.write, now: () => clock,
        sleep: async (ms) => { sleeps.push(ms); clock += ms; if (sleeps.length === 2) drop(); } });
      expect(rc).toBe(0);
      expect(localCalls).toBe(0);
      expect(sleeps).toEqual([15_000, 15_000]);
      expect(runner.calls).toContainEqual(['ssh', 'msb1']);
      const err = io.err.join('');
      expect(err).toMatch(/waiting for host-reserved release on msb1 — owner=gate-run reserved-at=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z elapsed=0s\/30s/);
      expect(err).toContain('host-reserved released on msb1 after 30s — proceeding remotely');
    } finally { drop(); }
  });

  test('a reservation that never releases ends unmeasured after the bounded wait', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'gate-run', ['msb1', 'elanainuc-wsl']);
    try {
      const runner = fakeRunner();
      const io = sink();
      let clock = Date.parse('2026-10-27T00:00:00.000Z');
      const sleeps: number[] = [];
      let localCalls = 0;
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
        explicitRemoteOnly: true, reservationRoot: root, remoteArgv: ['x'], reservationWaitSeconds: 10,
        runLocal: () => { localCalls++; return 0; } },
      { runner, settings, env: {}, load1: 1, write: io.write, now: () => clock,
        sleep: async (ms) => { sleeps.push(ms); clock += ms; } });
      expect(rc).toBe(1);
      expect(localCalls).toBe(0);
      expect(sleeps).toEqual([10_000]);
      expect(runner.calls).toEqual([]);
      const err = io.err.join('');
      expect(err).toContain('remote unmeasured on msb1 (stage=host-reserved, rc=unknown)');
      expect(err).toContain('owner=gate-run');
      expect(err).toContain('waited=10s');
    } finally { release(); }
  });

  test('gateReservationAlternateHosts drops unusable entries', () => {
    expect(gateReservationAlternateHosts('msb1', [])).toEqual([]);
    expect(gateReservationAlternateHosts('msb1', ['elanainuc-wsl', 'msb1', 'msb1', '', '../bad'])).toEqual(['elanainuc-wsl']);
  });

  test('unreadable reservation evidence blocks the requested host without local fallback', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'gate-run', ['msb1']);
    release();
    writeFileSync(join(root, 'release', 'gate-host-reservations', 'broken.json'), '{broken');
    const runner = fakeRunner();
    const io = sink();
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb1' },
      explicitRemoteOnly: true, reservationRoot: root, remoteArgv: ['x'], runLocal: () => { throw new Error('must not run locally'); } },
    { runner, settings, env: {}, load1: 1, write: io.write,
      readHostResources: () => ({ status: 'unmeasurable', empty: null, reason: 'pod-list-unavailable' }) });
    expect(rc).toBe(1);
    expect(runner.calls.some(call => call[0] === 'ssh')).toBe(false);
    expect(io.err.join('')).toContain('remote unmeasured on msb1 (stage=host-reserved, rc=unknown) — host-reserved: msb1');
    expect(io.err.join('')).not.toContain('no active release claim');
  });

  test('a reserved non-msb1 request is refused without changing its explicit host', async () => {
    const root = slotDir();
    const release = reserveReleaseGateHosts(root, 'gate-run', ['msb2']);
    try {
      const runner = fakeRunner();
      const io = sink();
      const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'msb2' },
        reservationAltHosts: [], explicitRemoteOnly: true, reservationRoot: root, remoteArgv: ['x'], runLocal: () => { throw new Error('must not run locally'); } },
      { runner, settings, env: {}, load1: 1, write: io.write });
      expect(rc).toBe(1);
      expect(runner.calls.some(call => call[0] === 'ssh')).toBe(false);
      expect(io.err.join('')).toContain('host-reserved: msb2');
      expect(io.err.join('')).not.toContain('using minih');
      expect(io.err.join('')).not.toContain('elanainuc-wsl');
    } finally { release(); }
  });

  test('an explicit remote request inside a remote child cannot silently run the local runner', async () => {
    const io = sink();
    let local = 0;
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, explicitRemoteOnly: true,
      remoteArgv: ['x'], runLocal: () => { local++; return 0; } },
      { runner: fakeRunner(), settings, env: { ELANOUS_GATE_REMOTE_CHILD: '1' }, load1: 1, write: io.write });
    expect(rc).toBe(1);
    expect(local).toBe(0);
    expect(io.err).toEqual(['[gate.remote] remote unmeasured on <unplaced> (stage=placement, rc=unknown) — remote-child\n']);
  });

  test.each([
    ['SSH/remote infra', { runner: fakeRunner({ ssh: { rc: 255, stdout: '', stderr: 'ssh: timed out\nconnection lost' } }) }, 'stage=ssh, rc=255'],
    ['host-busy', { runner: fakeRunner({ ssh: { rc: 98, stdout: '', stderr: '__GATE_REMOTE_BUSY\n' } }) }, 'stage=host-busy, rc=98'],
  ])('%s refuses local execution with a clear reason', async (_case, setup, reason) => {
    const io = sink();
    let local = 0;
    const runner = 'runner' in setup ? setup.runner : fakeRunner();
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, explicitRemoteOnly: true,
      remoteArgv: ['x'],
      runLocal: () => { local++; return 0; } }, { runner, settings, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(1);
    expect(local).toBe(0);
    expect(io.out.join('')).toBe('');
    if (_case === 'SSH/remote infra') {
      expect(io.err[0]).toContain(reason);
      expect(io.err[0]!.trimEnd().split('\n')).toHaveLength(1);
      expect(io.err[0]).toContain('remote unmeasured on msb1');
      expect(io.err[1]).toBe('ssh: timed out\nconnection lost\n');
    } else {
      expect(io.err[0]).toContain('[gate.remote] waiting on msb1 — reason=host-busy');
      expect(io.err[1]).toContain('[gate.remote] wait ended on msb1 — reason=deadline-slot-still-busy');
      expect(io.err[2]).toContain(reason);
      expect(io.err[2]).toContain('remote unmeasured on msb1');
    }
  });

  test('self gate runs locally only with an explicit --local request', async () => {
    let local = 0;
    const io = sink();
    const options = { tool: 'self-gate' as const, repo: '/r', remoteArgv: ['x'], runLocal: () => { local++; return 7; } };
    const runner = fakeRunner();
    const deps = { runner, settings, env: {}, load1: 1, write: io.write };
    expect(await dispatchHeavyCheck({ ...options, flags: { local: false } }, deps)).toBe(0);
    expect(runner.calls).toContainEqual(['ssh', 'msb1']);
    expect(local).toBe(0);
    expect(await dispatchHeavyCheck({ ...options, flags: { local: true } }, deps)).toBe(7);
    expect(local).toBe(1);
  });

  test('automatic self gate without a reproducible base falls back locally; explicit remote remains unmeasured', async () => {
    const runner = fakeRunner();
    let local = 0;
    const io = sink();
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', localOnlyReason: 'self gate without --base',
      flags: { local: false }, remoteArgv: ['x'], runLocal: () => { local++; return 7; } },
    { runner, settings, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(7);
    expect(local).toBe(1);
    expect(runner.calls.length).toBe(0);
    expect(io.err.join('')).toContain('fallback to local');
  });


  test('automatic self gate remote failure stays unmeasured without local execution', async () => {
    const io = sink();
    let local = 0;
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false }, explicitRemoteOnly: false,
      remoteArgv: ['x'], runLocal: () => { local++; return 7; } },
      { runner: fakeRunner({ ssh: { rc: 255, stdout: '', stderr: 'ssh: timed out' } }), settings, env: {}, load1: 25, write: io.write });
    expect(rc).toBe(1);
    expect(local).toBe(0);
    expect(io.err.join('')).toContain('remote unmeasured on msb1 (stage=ssh, rc=255) — ssh rc=255');
    expect(io.err.join('')).toContain('ssh: timed out');
  });

  test('remote success names its execution host without overriding the remote return code', async () => {
    const io = sink();
    let local = 0;
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: 'minih' }, explicitRemoteOnly: true, reportRemoteHost: true,
      remoteArgv: ['x'], runLocal: () => { local++; return 0; } },
      { runner: fakeRunner({ ssh: { rc: 0, stdout: 'remote check\n', stderr: '\n__GATE_REMOTE_RC=3\n' } }), settings, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(3);
    expect(local).toBe(0);
    expect(io.out.join('')).toBe('remote check\n');
    expect(io.err.join('')).toBe('[gate.remote] executed on minih (rc=3)\n');
    const auto = sink();
    const autoRc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false }, reportRemoteHost: true, remoteArgv: ['x'],
      runLocal: () => { throw new Error('unexpected local check'); } },
      { runner: fakeRunner({ ssh: { rc: 0, stdout: 'automatic\n', stderr: '\n__GATE_REMOTE_RC=4\n' } }), settings, env: {}, load1: 25, write: auto.write });
    expect(autoRc).toBe(4);
    expect(auto.err.join('')).toBe('[gate.remote] executed on msb1 (rc=4)\n');
  });
});

describe('remote run and fallback', () => {
  test('remote result: rc and JSON shape are the tool\'s own, plus host and remote:true', async () => {
    const runner = fakeRunner();
    const io = sink();
    const rc = await dispatchHeavyCheck({ tool: 'public-export-test-run', repo: '/r', json: true, flags: { local: false, remote: 'msb1' }, remoteArgv: ['bun', 'scripts/public-export-test-run.ts', '--local', '--json'], runLocal: () => { throw new Error('must not run locally'); } },
      { runner, settings, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(0);
    const local = { exportOnly: [], preexisting: [], notExported: [], exportRan: 3, privateRan: 3 };
    const remote = JSON.parse(io.out.join(''));
    expect(remote).toEqual({ ...local, host: 'msb1', remote: true });
    expect(Object.keys(remote).slice(0, 5)).toEqual(Object.keys(local));
    // stderr is exactly the tool's own (marker stripped, nothing added).
    expect(io.err.join('')).toBe('Ran 3 tests\nwarn: x\n');
    const push = runner.calls.find((c) => c[1] === 'push')!;
    expect(push).toContain(`${HEAD}:refs/elanous/gate/${HEAD}`);
    expect(push).toContain('msb1:mirror/elanous-agent.git');
  });

  test('a failing check on the host is a real result (rc 1), not a fallback', async () => {
    const runner = fakeRunner({ ssh: { rc: 0, stdout: 'FAIL\n', stderr: '\n__GATE_REMOTE_RC=1\n' } });
    const io = sink();
    let local = 0;
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { local++; return 0; } },
      { runner, settings, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(1);
    expect(local).toBe(0);
  });

  test.each([
    ['ssh unreachable (no rc marker)', { ssh: { rc: 255, stdout: '', stderr: 'ssh: connect to host msb1: timed out' } }, 'ssh rc=255'],
    ['remote clone failure', { ssh: { rc: 97, stdout: '', stderr: '__GATE_REMOTE_INFRA=clone\n' } }, 'remote-clone'],
    ['push failure', { push: 128 }, 'push-failed'],
    ['rc marker cut before its newline', { ssh: { rc: 0, stdout: 'x', stderr: '\n__GATE_REMOTE_RC=1' } }, 'rc-unparsed'],
    ['rc marker out of the exit-code range', { ssh: { rc: 0, stdout: 'x', stderr: '\n__GATE_REMOTE_RC=999\n' } }, 'rc-unparsed'],
    ['empty rc marker value', { ssh: { rc: 0, stdout: 'x', stderr: '\n__GATE_REMOTE_RC=\n' } }, 'rc-unparsed'],
    ['ssh dropped after the marker (output may be cut)', { ssh: { rc: 255, stdout: 'partial', stderr: '\n__GATE_REMOTE_RC=0\n' } }, 'ssh-incomplete'],
    ['dirty tree', { dirty: true }, 'dirty-tree'],
  ] as const)('infra failure → local fallback, never a test result: %s', async (_name, opts, reason) => {
    const runner = fakeRunner(opts as Parameters<typeof fakeRunner>[0]);
    const io = sink();
    let local = 0;
    const rc = await dispatchHeavyCheck({ tool: 'ci-typecheck-changed', repo: '/r', flags: { local: false, remote: true }, remoteArgv: ['x'], runLocal: () => { local++; return 7; } },
      { runner, settings, env: {}, load1: 1, write: io.write });
    expect(local).toBe(1);
    expect(rc).toBe(7);
    expect(io.err.join('')).toContain(reason);
    expect(io.out.join('')).toBe('');
  });

  test('the remote script checks out the exact commit, pins origin/main, and isolates state', () => {
    const script = remoteScript({ mirror: '~/mirror/elanous-agent.git', commit: HEAD, fetchShas: [HEAD, MAIN], mainSha: MAIN, argv: ['bun', 'run', 'scripts/ci-typecheck-changed.ts', '--local'], installPwa: false });
    expect(script).toContain(`git checkout -q --detach ${HEAD}`);
    expect(script).toContain(`git update-ref refs/remotes/origin/main ${MAIN}`);
    expect(script).toContain('ELANOUS_STATE_DIR="$W/state"');
    expect(script).toContain('ELANOUS_GATE_REMOTE_CHILD=1');
    expect(script).toContain('target=$(cd -P -- "$W" 2>/dev/null && pwd -P)');
    expect(script).toContain('discard "$target"; [ ! -e "$target" ] || log_cleanup_failure');
    expect(script).toContain('ELANOUS_MODULE_ROOT=$(dirname "$(readlink -f "$(command -v eln)")")/../current/node_modules/elanous');
    expect(script).toContain('dependency-scratch.cleanup-failed');
    expect(script).not.toContain('$W/t/src/git-fs/worktree.ts');
    expect(script).not.toContain('apps/pwa');
    const outcome = runOnRemote({ repo: '/r', host: 'msb1', mirror: '~/mirror/elanous-agent.git', argv: ['x'], refs: ['origin/main'] }, fakeRunner());
    expect(outcome).toMatchObject({ kind: 'ran', rc: 0, commit: HEAD });
  });

  test('a tool stderr without a trailing newline is passed through exactly', async () => {
    const runner = fakeRunner({ ssh: { rc: 0, stdout: '', stderr: 'no newline at end\n__GATE_REMOTE_RC=1\n' } });
    const io = sink();
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, remoteArgv: ['x'], runLocal: () => { throw new Error('no local'); } },
      { runner, settings, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(1);
    expect(io.err.join('')).toBe('no newline at end');
  });

  test('transport heartbeats before and after the RC marker leave tool bytes unchanged', () => {
    const beat = '\n__GATE_REMOTE_HEARTBEAT=/var/tmp/elanous-gate-remote-Ab12Cd34\n';
    const stderr = Buffer.concat([Buffer.from([0xff, 0x00]), Buffer.from(`${beat}tool err\n__GATE_REMOTE_RC=1\n${beat}`)]);
    const outcome = runOnRemote({ repo: '/r', host: 'msb1', mirror: '~/m.git', argv: ['x'] }, fakeRunner({ ssh: { rc: 0, stdout: '', stderr } }));
    expect(outcome.kind).toBe('ran');
    if (outcome.kind === 'ran') expect(outcome.stderr).toEqual(Buffer.concat([Buffer.from([0xff, 0x00]), Buffer.from('tool err')]));
  });

  test('a completed run whose tool prints the busy/infra marker strings is still the tool\'s result', async () => {
    const toolErr = '__GATE_REMOTE_BUSY\n__GATE_REMOTE_INFRA=clone\n';
    const runner = fakeRunner({ ssh: { rc: 0, stdout: 'out', stderr: `${toolErr}\n__GATE_REMOTE_RC=1\n` } });
    const io = sink();
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, remoteArgv: ['x'], runLocal: () => { throw new Error('no local'); } },
      { runner, settings, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(1);
    expect(io.err.join('')).toBe(toolErr);
    expect(io.out.join('')).toBe('out');
  });

  test('a remote decision for a non-reproducible self gate invocation is unmeasured, not a local run', async () => {
    const runner = fakeRunner();
    const io = sink();
    let local = 0;
    const rc = await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', localOnlyReason: 'self gate without --base measures uncommitted files on this host', flags: { local: false, remote: true }, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { local++; return 0; } },
      { runner, settings, env: {}, load1: 1, write: io.write });
    expect(rc).toBe(1);
    expect(local).toBe(0);
    expect(runner.calls.length).toBe(0);
    expect(io.err.join('')).toContain('remote unmeasured on msb1 (stage=reproducibility, rc=unknown) — self gate without --base');
    // --local stays quiet: nothing was asked of a remote host.
    const quiet = sink();
    await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', localOnlyReason: 'x', flags: { local: true }, remoteArgv: ['x'], runLocal: () => 0 }, { runner, settings, env: {}, load1: 99, write: quiet.write });
    expect(quiet.err.join('')).toBe('');
  });

  test('the push is non-interactive and time-bounded; a hung push leaves self gate unmeasured', async () => {
    const seen: Array<{ timeoutMs?: number; env?: NodeJS.ProcessEnv }> = [];
    const base = fakeRunner();
    const runner: GateRemoteRunner = { ...base, local(cmd, args, cwd, options) {
      if (args[0] === 'push') { seen.push(options ?? {}); return { rc: null, stdout: '', stderr: '', error: 'Error: spawnSync git ETIMEDOUT' }; }
      return base.local(cmd, args, cwd, options);
    } };
    const io = sink();
    let local = 0;
    await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, explicitRemoteOnly: true, remoteArgv: ['x'], runLocal: () => { local++; return 0; } },
      { runner, settings, env: {}, load1: 1, write: io.write });
    expect(local).toBe(0);
    expect(seen[0]!.timeoutMs).toBeGreaterThan(0);
    expect(seen[0]!.env!.GIT_SSH_COMMAND).toContain('BatchMode=yes');
    expect(io.err.join('')).toContain('push-failed');
  });

  test('explicit commit on a dirty worktree uses cat-file and pushes and checks out that commit without status or HEAD lookup', () => {
    const runner = fakeRunner({ dirty: true });
    const outcome = runOnRemote({ repo: '/r', host: 'msb1', mirror: '~/m.git', commit: MAIN, argv: ['x'] }, runner);
    expect(outcome).toMatchObject({ kind: 'ran', rc: 0, commit: MAIN });
    expect(runner.calls[0]).toEqual(['git', 'cat-file', '-t', MAIN]);
    expect(runner.calls.some((call) => call[1] === 'status' || call.includes('HEAD^{commit}'))).toBe(false);
    expect(runner.calls.find((call) => call[1] === 'push')).toContain(`${MAIN}:refs/elanous/gate/${MAIN}`);
    expect(runner.scripts[0]).toContain(`git checkout -q --detach ${MAIN}`);
  });

  test.each([
    ['short', 'abc', 'invalid-commit'],
    ['non-hex', 'g'.repeat(40), 'invalid-commit'],
    ['missing', MAIN, 'commit-missing'],
    ['non-commit object', MAIN, 'commit-missing'],
  ])('explicit commit %s returns infra without push or ssh', (label, commit, reason) => {
    const runner = fakeRunner({ object: label === 'missing' ? 'missing' : label === 'non-commit object' ? 'tree' : 'commit' });
    expect(runOnRemote({ repo: '/r', host: 'msb1', mirror: '~/m.git', commit, argv: ['x'] }, runner)).toEqual({ kind: 'infra', reason });
    expect(runner.calls.find((call) => call[1] === 'push')).toBeUndefined();
    expect(runner.scripts).toEqual([]);
  });

  test('an unresolvable local origin/main falls back before any push', () => {
    const base = fakeRunner();
    const runner: GateRemoteRunner = { ...base, local(cmd, args, cwd, options) {
      if (args[0] === 'rev-parse' && args.at(-1)!.startsWith('origin/main')) return { rc: 1, stdout: '', stderr: '' };
      return base.local(cmd, args, cwd, options);
    } };
    expect(runOnRemote({ repo: '/r', host: 'msb1', mirror: '~/m.git', argv: ['x'] }, runner)).toEqual({ kind: 'infra', reason: 'origin-main-unresolved' });
    expect(base.calls.find((c) => c[1] === 'push')).toBeUndefined();
  });

  test('an argument line equal to the run.sh delimiter is refused (never ends the locked script early)', () => {
    expect(() => remoteScript({ mirror: '~/m.git', commit: HEAD, fetchShas: [HEAD], argv: ['bun', 'x\n__GATE_REMOTE_RUN__\nrm -rf ~'], installPwa: false })).toThrow('delimiter');
  });

  test('outside-repo arguments and bad hosts are detected', () => {
    expect(outsideRepoArgs(['/r/src/a.test.ts', '/tmp/x.test.ts', 'b.ts', '../external.test.ts', 'src/../../y.ts', '--json'], '/r')).toEqual(['/tmp/x.test.ts', '../external.test.ts', 'src/../../y.ts']);
    expect(isValidGateHost('msb1')).toBe(true);
    expect(isValidGateHost('user@msb1.lan')).toBe(true);
    expect(isValidGateHost('-oProxyCommand=x')).toBe(false);
    expect(isValidGateHost('a b')).toBe(false);
  });

  test('untracked/ignored files, ../ paths and anything reached through a symlink (file or directory) are not reproducible', () => {
    const repo = slotDir();
    const outside = slotDir();
    mkdirSync(join(repo, 'src'));
    mkdirSync(join(repo, 'real'));
    writeFileSync(join(repo, 'src/a.test.ts'), '');
    writeFileSync(join(repo, 'src/ignored.test.ts'), '');
    writeFileSync(join(repo, 'real/b.test.ts'), '');
    writeFileSync(join(outside, 'x.test.ts'), '');
    symlinkSync(join(outside, 'x.test.ts'), join(repo, 'src/link.test.ts'));
    symlinkSync(join(repo, 'src/a.test.ts'), join(repo, 'src/good-link.test.ts'));
    symlinkSync('loop-b.test.ts', join(repo, 'src/loop-a.test.ts'));
    symlinkSync('loop-a.test.ts', join(repo, 'src/loop-b.test.ts'));
    // A tracked file reached through an (untracked) directory link.
    symlinkSync(join(repo, 'real'), join(repo, 'dirlink'));
    const tracked = (path: string) => ['src/a.test.ts', 'real/b.test.ts', 'dirlink/b.test.ts', 'src/link.test.ts', 'src/good-link.test.ts', 'src/loop-a.test.ts'].includes(path);
    expect(unreproducibleArgs(['src/a.test.ts', 'real/b.test.ts', 'src/ignored.test.ts', '../z.test.ts', 'src/link.test.ts', 'src/good-link.test.ts', 'src/loop-a.test.ts', 'dirlink/b.test.ts'], repo, tracked))
      .toEqual(['src/ignored.test.ts', '../z.test.ts', 'src/link.test.ts', 'src/good-link.test.ts', 'src/loop-a.test.ts', 'dirlink/b.test.ts']);
  });

  test('non-UTF-8 bytes from the host pass through unchanged', async () => {
    const raw = Buffer.from([0xff, 0xfe, 0x41, 0x0a]);
    const runner = fakeRunner({ ssh: { rc: 0, stdout: raw, stderr: Buffer.concat([raw, Buffer.from('\n__GATE_REMOTE_RC=0\n')]) } });
    const out: Uint8Array[] = [];
    const err: Uint8Array[] = [];
    await dispatchHeavyCheck({ tool: 'self-gate', repo: '/r', flags: { local: false, remote: true }, remoteArgv: ['x'], runLocal: () => 0 },
      { runner, settings, env: {}, load1: 1, write: { out: (d) => out.push(Buffer.from(d)), err: (d) => err.push(Buffer.from(d)) } });
    expect(Buffer.concat(out).equals(raw)).toBe(true);
    expect(Buffer.concat(err).equals(raw)).toBe(true);
  });

  test('refs are resolved locally and the remote argv names the sha, not the ref', () => {
    const runner = fakeRunner();
    const outcome = runOnRemote({ repo: '/r', host: 'msb1', mirror: '~/m.git', refs: ['feature/x'], argv: (sha) => ['gate', '--base', sha('feature/x')] }, runner);
    expect(outcome.kind).toBe('ran');
    expect(runner.scripts[0]).toContain(`'--base' '${'c'.repeat(40)}'`);
    expect(runner.calls.find((c) => c[1] === 'push')).toContain(`${'c'.repeat(40)}:refs/elanous/gate/${'c'.repeat(40)}`);
  });

  test('helpers: JSON annotation passes non-JSON through; absolute repo paths become relative', () => {
    expect(annotateJsonStdout('plain\n', 'msb1')).toBe('plain\n');
    const pretty = '{\n  "a": "\\u00e9",\n  "b": [1, 2]\n}\n';
    expect(annotateJsonStdout(pretty, 'msb1')).toBe('{\n  "a": "\\u00e9",\n  "b": [1, 2]\n,"host":"msb1","remote":true}\n');
    expect(JSON.parse(annotateJsonStdout(pretty, 'msb1'))).toEqual({ a: 'é', b: [1, 2], host: 'msb1', remote: true });
    expect(annotateJsonStdout('{}\n', 'msb1')).toBe('{"host":"msb1","remote":true}\n');
    expect(relativizeArgs(['/r/src/a.test.ts', '/elsewhere/x', 'b.ts', '/r/..fixture.test.ts'], '/r')).toEqual(['src/a.test.ts', '/elsewhere/x', 'b.ts', '..fixture.test.ts']);
    expect(outsideRepoArgs(['..fixture.test.ts'], '/r')).toEqual([]);
  });
});

describe('payload files', () => {
  test('a payload travels in the script body (stdin), never argv, and is exposed by env inside the scratch dir', () => {
    const script = remoteScript({ mirror: '~/m.git', commit: HEAD, fetchShas: [HEAD], argv: ['bun', 'x'], installPwa: false, payloadFiles: [{ env: 'ELANOUS_EXPORT_REDACTIONS', content: 'real\tplaceholder\n' }] });
    expect(script.startsWith('{\numask 077')).toBe(true);
    expect(script).toContain("cat > \"$W/payload-0\" <<'__GATE_REMOTE_PAYLOAD_0__' || infra payload\nreal\tplaceholder\n__GATE_REMOTE_PAYLOAD_0__");
    expect(script).toContain('ELANOUS_EXPORT_REDACTIONS="$W/payload-0" ELANOUS_STATE_DIR=');
    expect(() => remoteScript({ mirror: '~/m.git', commit: HEAD, fetchShas: [HEAD], argv: ['x'], installPwa: false, payloadFiles: [{ env: 'A', content: '__GATE_REMOTE_PAYLOAD_0__' }] })).toThrow('delimiter');
  });
});

describe('the whole remote script, executed (no ssh)', () => {
  test('cleanup on run-timeout keeps __GATE_REMOTE_INFRA=run-timeout as the last stderr line and retries transient rm failure', () => {
    const root = slotDir();
    const bin = join(root, 'home', '.bun', 'bin');
    const scratch = join(root, 'scratch');
    mkdirSync(bin, { recursive: true });
    mkdirSync(scratch);
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nif [ "$1" = clone ]; then mkdir -p "$6"; fi\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(bin, 'bun'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(bin, 'mv'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(bin, 'rm'), '#!/bin/sh\ncase "$*" in "-rf -- "*/elanous-gate-remote-*) echo attempt >> "$HOME/rm-attempts"; if [ "$(wc -l < "$HOME/rm-attempts")" -eq 1 ]; then echo transient-rm-error >&2; exit 1; fi;; esac\nexec /bin/rm "$@"\n', { mode: 0o755 });
    const script = remoteScript({ mirror: '/fake/mirror', commit: HEAD, fetchShas: [HEAD], argv: ['sleep', '30'], installPwa: false, runLimitSeconds: 1, slotDir: join(root, 'slots') })
      .replaceAll('/var/tmp', scratch);
    const device = createFakeExecutableDevice({ sh: { whenArgsStartWith: ['never-matches'], otherwise: '/bin/sh' } });
    const { run: executeRemoteScript } = device;
    const result = (() => {
      try { return executeRemoteScript('sh', ['-s'], { input: script, timeout: 20_000, env: { HOME: join(root, 'home'), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } }); }
      finally { device.cleanup(); }
    })();
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(97);
    expect(result.stderr.trimEnd().split('\n').at(-1)).toBe('__GATE_REMOTE_INFRA=run-timeout');
    expect(readFileSync(join(root, 'home', 'rm-attempts'), 'utf8').trim().split('\n')).toEqual(['attempt', 'attempt']);
    expect(readdirSync(scratch).filter(name => name.startsWith('elanous-gate-remote-'))).toEqual([]);
  });

  test('clone → fetch → checkout of the exact sha → pinned origin/main → install → tool, with rc and stdout/stderr passed through', () => {
    const root = slotDir();
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const repo = join(root, 'repo');
    mkdirSync(repo);
    git(repo, 'init', '-q');
    writeFileSync(join(repo, 'marker.txt'), 'base\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base');
    const base = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'update-ref', 'refs/remotes/origin/main', base);
    writeFileSync(join(repo, 'marker.txt'), 'head\n');
    git(repo, 'commit', '-qam', 'head');
    const head = git(repo, 'rev-parse', 'HEAD');
    const mirror = join(root, 'mirror.git');
    git(root, 'init', '-q', '--bare', mirror);
    // A fake host home: bun is a stub that records its calls (bun install must run before the tool).
    const home = join(root, 'home');
    mkdirSync(join(home, '.bun', 'bin'), { recursive: true });
    writeFileSync(join(home, '.bun', 'bin', 'bun'), '#!/bin/sh\necho "bun $*" >> "$W/bun.calls"\nexit 0\n', { mode: 0o755 });
    const sharedStore = join(root, 'persistent-shared-store');
    mkdirSync(sharedStore);
    const sharedFile = join(sharedStore, 'index.js');
    writeFileSync(sharedFile, 'persistent');
    chmodSync(sharedFile, 0o444);
    const hostEnv = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: home, CLEANUP_SHARED_STORE: sharedStore };
    const runner: GateRemoteRunner = {
      local(cmd, args, cwd, options) {
        // The push goes to the local bare mirror path instead of host:path.
        const fixed = args[0] === 'push' ? ['push', '--quiet', mirror, ...args.slice(3)] : args;
        const r = spawnSync(cmd, fixed, { cwd, encoding: 'utf8', env: { ...(options?.env ?? process.env), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
        return { rc: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      },
      ssh(_host, script) {
        const r = spawnSync('sh', ['-s'], { input: script, encoding: 'utf8', env: hostEnv, cwd: root });
        return { rc: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
      },
    };
    const tool = 'mkdir -p "$W/state/worktree-deps/readonly/nested"; printf cache > "$W/state/worktree-deps/readonly/nested/cache.js"; ln -s "$CLEANUP_SHARED_STORE" "$W/state/worktree-deps/shared-link"; chmod 000 "$W/state/worktree-deps/readonly/nested" "$W/state/worktree-deps/readonly" "$W/state/worktree-deps"; printf "%s|%s|" "$(git rev-parse HEAD)" "$(git rev-parse origin/main)"; cat marker.txt; test -s "$W/bun.calls" && echo installed; printf "tmp=%s scratch=%s\\n" "$TMPDIR" "$W"; echo "tool err" >&2; exit 3';
    const outcome = runOnRemote({ repo, host: 'h', mirror, argv: ['sh', '-c', tool], slotDir: join(root, 'slots') }, runner);
    expect(outcome).toMatchObject({ kind: 'ran', rc: 3, commit: head });
    if (outcome.kind !== 'ran') return;
    expect(outcome.stdout.toString().startsWith(`${head}|${base}|head\ninstalled\n`)).toBe(true);
    expect(outcome.stdout.toString()).toContain('tmp=/var/tmp scratch=/var/tmp/elanous-gate-remote-');
    const firstScratch = outcome.stdout.toString().match(/scratch=(\S+)/)?.[1];
    expect(firstScratch).toBeTruthy();
    expect(existsSync(firstScratch!)).toBe(false);
    expect(statSync(sharedFile).mode & 0o777).toBe(0o444);
    expect(outcome.stderr.toString()).toBe('tool err\n');
    writeFileSync(join(repo, 'marker.txt'), 'dirty\n');
    const pinned = runOnRemote({ repo, host: 'h', mirror, commit: base, argv: ['sh', '-c', tool], slotDir: join(root, 'slots') }, runner);
    expect(pinned).toMatchObject({ kind: 'ran', rc: 3, commit: base });
    if (pinned.kind !== 'ran') return;
    expect(pinned.stdout.toString().startsWith(`${base}|${base}|base\ninstalled\n`)).toBe(true);
    const pinnedScratch = pinned.stdout.toString().match(/scratch=(\S+)/)?.[1];
    expect(pinnedScratch).toBeTruthy();
    expect(existsSync(pinnedScratch!)).toBe(false);
    expect(statSync(sharedFile).mode & 0o777).toBe(0o444);
    expect(pinned.stdout.toString()).toContain('tmp=/var/tmp scratch=/var/tmp/elanous-gate-remote-');
  });
});

// Entry points are verified through the entry points (in-process imports never take the `import.meta.main` branch).
describe('entry-point wiring (spawned, no remote work)', () => {
  const repoRoot = join(import.meta.dir, '..', '..');
  function placementLedger(root: string, host: string) {
    const path = join(root, 'world.jsonl');
    writeFileSync(path, JSON.stringify({ event: 'world-actor', at: new Date().toISOString(), by: 'sim-guardian',
      actor: { id: 'host:' + host, host, kind: 'host', registered: true, owner: 'RES', mode: 'owner',
        meta: { roles: ['gate'], health: 'healthy', registryHealth: 'ready', diskFreeMb: 100000, readiness: { verdict: 'ready', at: new Date().toISOString(), failed: [], passed: ['base', 'gate_runtime', 'root_disk', 'data_disk', 'tailnet_name', 'unheld', 'gate_role', 'gate_mirror', 'pty_spawn', 'impl_role', 'worker_identity'] } } } }) + '\n');
    return path;
  }
  const run = (args: string[]) => spawnSync('bun', args, { cwd: repoRoot, encoding: 'utf8', env: { ...withoutRemoteChild(process.env), NODE_ENV: 'test' } });
  test('ci-typecheck-changed: --remote and --local are parsed (combined = refused, rc 2); other arguments still refused', () => {
    const both = run(['run', 'scripts/ci-typecheck-changed.ts', '--remote', '--local']);
    expect(both.status).toBe(2);
    expect(both.stderr).toContain('cannot be combined');
    const other = run(['run', 'scripts/ci-typecheck-changed.ts', '--remote', 'msb1', '--base', 'x']);
    expect(other.status).toBe(2);
    expect(other.stderr).toContain('--base x');
  });
  test('public-export-test-run: an invalid --remote host is refused before any work (rc 2)', () => {
    const r = run(['scripts/public-export-test-run.ts', '--remote=-oProxyCommand=x', '--json']);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('invalid --remote host');
  });
  test('a valid --remote call reaches the dispatcher: missing origin/main refuses local measurement for tsc and self gate', async () => {
    // A scratch repo with no origin/main: the dispatcher refuses before any push/ssh, so no host is contacted.
    const scratch = slotDir();
    spawnSync('git', ['init', '-q'], { cwd: scratch });
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: scratch });
    // Drop remote-gate markers (ELANOUS_GATE_REMOTE_CHILD, TSC_BASE_REF): when this suite runs inside a remote gate,
    // it would otherwise skip dispatch or resolve the forwarded SHA instead of failing on missing origin/main.
    const env = { ...withoutRemoteChild(process.env), NODE_ENV: 'test', ELANOUS_STATE_DIR: join(scratch, '.state') };
    mkdirSync(join(env.ELANOUS_STATE_DIR, 'release', 'gate-host-reservations'), { recursive: true });
    mkdirSync(join(scratch, '.elanous-test', 'release', 'gate-host-reservations'), { recursive: true });
    // The CLI writes its test-universe state here on startup; untracked, it would make the preflight stop at dirty-tree first.
    writeFileSync(join(scratch, '.git', 'info', 'exclude'), '.elanous-test/\nlog/\n.state/\n');
    const runTsc = (extraEnv: NodeJS.ProcessEnv = {}) => spawnSync('bun', [join(repoRoot, 'scripts/ci-typecheck-changed.ts'), '--remote', 'msb1'], {
      cwd: scratch, encoding: 'utf8', env: { ...env, ...extraEnv },
    });
    const tsc = runTsc();
    expect(tsc.stderr).toContain('[tsc-gate] ⛔ 원격 판정 실패 원인 [base-env]');
    expect(tsc.stderr).toContain('merge-base(HEAD, origin/main) 을 이 트리에서 풀 수 없다');
    expect(tsc.stderr).toContain('msb1 를 띄우지 않는다');
    expect(tsc.status).toBe(2);
    const missingBaseSha = runTsc({ TSC_BASE_REF: '6ef0a00577c05a3f67c30343e6a92a1ca14c3ff9' });
    expect(missingBaseSha.stderr).toContain('[tsc-gate] ⛔ 원격 판정 실패 원인 [base-env]');
    expect(missingBaseSha.stderr).toContain('TSC_BASE_REF=6ef0a00577c05a3f67c30343e6a92a1ca14c3ff9 를 이 트리에서 sha 로 풀 수 없다');
    expect(missingBaseSha.status).toBe(2);
    await withFakeBins({ kubectl: { stdout: '{"items":[]}' } }, async (fakeBins) => {
      const { ELANOUS_GATE_REMOTE_CHILD: _child, ...inherited } = fakeBins.env;
      const gate = spawnSync('bun', [join(repoRoot, 'bin/elanous.mjs'), '--test', 'self', 'gate', '--changed', '--base', 'HEAD', '--remote', 'msb1'], {
        cwd: scratch, encoding: 'utf8', env: { ...inherited, NODE_ENV: 'test', ELANOUS_STATE_DIR: env.ELANOUS_STATE_DIR,
          ELANOUS_POD_LEASE_DIR: slotDir(), ELANOUS_POD_POOL: 'probe-msb1@msb1:1' },
      });
      expect(gate.stderr).toContain('[gate.remote] remote unmeasured on msb1 (stage=preflight, rc=unknown) — origin-main-unresolved');
      expect(gate.status).toBe(1);
      expect(`${gate.stdout}${gate.stderr}`).not.toContain('gate: no changed files');
      expect(fakeBins.calls().filter(call => call.name === 'kubectl')).toHaveLength(1);
    });
  });

  test('spawned self gate --remote preserves the SSH failure and never starts the local gate', async () => {
    await withFakeBins({ kubectl: { stdout: '{"items":[]}' }, ssh: { stderr: 'ssh: isolated gate failure\noriginal detail: connection refused\n', exitCode: 255 } }, async (fakeBins) => {
    const scratch = slotDir();
    mkdirSync(join(scratch, '.elanous-test', 'res'), { recursive: true });
    writeFileSync(join(scratch, '.elanous-test', 'res', 'route.json'), JSON.stringify({ host: 'msb1', at: new Date().toISOString() }));
    expect(spawnSync('git', ['init', '-q'], { cwd: scratch }).status).toBe(0);
    expect(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: scratch }).status).toBe(0);
    expect(spawnSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: scratch }).status).toBe(0);
    mkdirSync(join(scratch, '.elanous-test', 'release', 'gate-host-reservations'), { recursive: true });
    writeFileSync(join(scratch, '.git', 'info', 'exclude'), 'bin/\n.elanous-test/\nlog/\n');
    const { ELANOUS_GATE_REMOTE_CHILD: _child, ...inherited } = fakeBins.env;
    const podLeaseDir = slotDir();
    const podPool = 'probe-msb1@msb1:1,probe-isolated@isolated-host:1';
    const gate = spawnSync('bun', [join(repoRoot, 'bin/elanous.mjs'), '--test', 'self', 'gate', '--changed', '--base', 'HEAD', '--remote', 'isolated-host'], {
      cwd: scratch, encoding: 'utf8', env: { ...inherited, NODE_ENV: 'test', ELANOUS_POD_LEASE_DIR: podLeaseDir, ELANOUS_POD_POOL: podPool },
    });
    expect(gate.status).toBe(1);
    expect(gate.stderr).toContain('remote unmeasured on isolated-host (stage=push, rc=128)');
    expect(gate.stderr).toContain('ssh: isolated gate failure\noriginal detail: connection refused\n');
    const localRuns = (gate.stdout.match(/\[self gate\]/g) ?? []).length;
    expect(localRuns).toBe(0);
    expect(`${gate.stdout}${gate.stderr}`).not.toContain('[tsc-gate]');
    expect(gate.stdout).toBe('');
    console.log(`isolated self gate CLI: rc=${gate.status} local=${localRuns} stdout=${JSON.stringify(gate.stdout)} stderr=${JSON.stringify(gate.stderr)}`);
    const automatic = spawnSync('bun', [join(repoRoot, 'bin/elanous.mjs'), '--test', 'self', 'gate', '--changed', '--base', 'HEAD'], {
      cwd: scratch, encoding: 'utf8', env: { ...inherited, NODE_ENV: 'test', RESOURCE_FACTS_LEDGER: placementLedger(slotDir(), 'msb1'), ELANOUS_POD_LEASE_DIR: podLeaseDir, ELANOUS_POD_POOL: podPool },
    });
    expect(automatic.status).toBe(1);
    expect(automatic.stderr).toContain('remote unmeasured on msb1 (stage=push, rc=128)');
    expect(automatic.stderr).toContain('ssh: isolated gate failure\noriginal detail: connection refused\n');
    expect(automatic.stdout).toBe('');
    const local = spawnSync('bun', [join(repoRoot, 'bin/elanous.mjs'), '--test', 'self', 'gate', '--changed', '--base', 'HEAD', '--local'], {
      cwd: scratch, encoding: 'utf8', env: { ...inherited, NODE_ENV: 'test', ELANOUS_POD_LEASE_DIR: podLeaseDir, ELANOUS_POD_POOL: podPool },
    });
    expect(local.status).toBe(0);
    expect(local.stdout).toContain('[self gate] changed=0 base=HEAD reason=no-changes');
    expect((local.stdout.match(/\[self gate\]/g) ?? []).length).toBe(1);
    expect(`${local.stdout}${local.stderr}`).not.toContain('ssh: isolated gate failure');
    // Pushes only: the unnamed route also probes candidate hosts (disk/load · ssh -G ⊕ one ssh each), host-dependent in count.
    const sshCalls = fakeBins.calls().filter((call) => call.name === 'ssh' && call.argv.some((arg) => arg.includes('git-receive-pack')));
    expect(sshCalls).toHaveLength(2);
    expect(sshCalls[0]?.argv).toContain('isolated-host');
    expect(sshCalls[1]?.argv).toContain('msb1');
    });
  });

  test('spawned self gate rejects --pr --remote before a mismatched PR head can be reported passed', async () => {
    // PR head and seat checkout intentionally differ. The fake remote would claim a third SHA passed;
    // the production CLI may read PR metadata but must reject the run before contacting SSH.
    const scratch = slotDir();
    expect(spawnSync('git', ['init', '-q'], { cwd: scratch }).status).toBe(0);
    expect(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'seat tree'], { cwd: scratch }).status).toBe(0);
    expect(spawnSync('git', ['update-ref', 'refs/remotes/origin/main', 'HEAD'], { cwd: scratch }).status).toBe(0);
    const treeHead = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: scratch, encoding: 'utf8' }).stdout.trim();
    const requestedPrHead = 'c'.repeat(40);
    const reportedRemoteHead = 'd'.repeat(40);
    expect(treeHead).not.toBe(requestedPrHead);
    expect(reportedRemoteHead).not.toBe(requestedPrHead);
    expect(treeHead).not.toBe(reportedRemoteHead);
    mkdirSync(join(scratch, '.elanous-test', 'release', 'gate-host-reservations'), { recursive: true });
    writeFileSync(join(scratch, '.git', 'info', 'exclude'), 'bin/\n.elanous-test/\nlog/\n');

    await withFakeBins({
      gh: { stdout: JSON.stringify({ baseRefOid: treeHead, headRefOid: requestedPrHead, files: [{ path: 'src/example.ts' }] }) },
      kubectl: { stdout: '{"items":[]}' },
      ssh: { stdout: `gate: passed head=${reportedRemoteHead}\n`, stderr: '__GATE_REMOTE_RC=0\n' },
    }, async (fakeBins) => {
      const { ELANOUS_GATE_REMOTE_CHILD: _child, ...inherited } = fakeBins.env;
      // Keep the normal production CLI path; NODE_ENV=test activates test-only routing seams.
      const gate = spawnSync('bun', [join(repoRoot, 'bin/elanous.mjs'), '--test', 'self', 'gate', '--changed', '--base', 'HEAD', '--pr', '123', '--remote', 'isolated-host'], {
        cwd: scratch, encoding: 'utf8', env: { ...inherited, NODE_ENV: 'development', ELANOUS_POD_LEASE_DIR: slotDir(),
          ELANOUS_POD_POOL: 'probe-msb1@msb1:1,probe-isolated@isolated-host:1' },
      });
      expect(gate.status).toBe(1);
      expect(gate.stdout).toBe('');
      expect(gate.stderr).toContain('remote unmeasured');
      expect(gate.stderr).toContain('--pr');
      expect(`${gate.stdout}${gate.stderr}`).not.toContain('gate: passed');
      expect(fakeBins.calls().filter(call => call.name === 'kubectl')).toHaveLength(1);
      expect(fakeBins.calls().filter(call => call.name === 'gh')).toHaveLength(1);
      expect(fakeBins.calls().some(call => call.name === 'ssh')).toBe(false);
    });
  });

  test('spawned self gate sends a matching PR as an exact changed base range to the remote host', async () => {
    const scratch = slotDir();
    const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    expect(realGit).toMatch(/^\//);
    expect(spawnSync('git', ['init', '-q'], { cwd: scratch }).status).toBe(0);
    const git = (args: string[]) => spawnSync('git', args, { cwd: scratch, encoding: 'utf8' });
    expect(git(['config', 'user.name', 't']).status).toBe(0);
    expect(git(['config', 'user.email', 't@example.com']).status).toBe(0);
    expect(git(['commit', '-q', '--allow-empty', '-m', 'PR fork point']).status).toBe(0);
    const forkPoint = git(['rev-parse', 'HEAD']).stdout.trim();
    expect(git(['checkout', '-q', '-b', 'pr-head']).status).toBe(0);
    mkdirSync(join(scratch, 'src'), { recursive: true });
    const featurePath = 'src/기능 file.ts';
    writeFileSync(join(scratch, featurePath), 'export const feature = true;\n');
    expect(git(['add', '--', featurePath]).status).toBe(0);
    expect(git(['commit', '-q', '-m', 'PR feature']).status).toBe(0);
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: scratch, encoding: 'utf8' }).stdout.trim();
    expect(git(['checkout', '-q', '-b', 'pr-base', forkPoint]).status).toBe(0);
    mkdirSync(join(scratch, 'src'), { recursive: true });
    writeFileSync(join(scratch, 'src', 'base-only.ts'), 'export const baseOnly = true;\n');
    expect(git(['add', 'src/base-only.ts']).status).toBe(0);
    expect(git(['commit', '-q', '-m', 'base advanced after PR fork']).status).toBe(0);
    const base = git(['rev-parse', 'HEAD']).stdout.trim();
    expect(git(['checkout', '-q', '--detach', head]).status).toBe(0);
    expect(git(['update-ref', 'refs/remotes/origin/main', base]).status).toBe(0);
    mkdirSync(join(scratch, '.elanous-test', 'release', 'gate-host-reservations'), { recursive: true });
    writeFileSync(join(scratch, '.git', 'info', 'exclude'), 'bin/\n.elanous-test/\nlog/\nfake-ssh-bin/\nssh-script.txt\n');
    const sshDir = join(scratch, 'fake-ssh-bin');
    mkdirSync(sshDir);
    const sshCapture = join(scratch, 'ssh-script.txt');
    const sshShim = join(sshDir, 'ssh');
    writeFileSync(sshShim, '#!/bin/sh\ncat > "$SSH_CAPTURE_FILE"\nprintf "[self gate] remote passed\\n"\nprintf "\\n__GATE_REMOTE_RC=0\\n" >&2\n');
    chmodSync(sshShim, 0o755);

    await withFakeBins({
      gh: { stdout: JSON.stringify({ baseRefOid: base, headRefOid: head, files: [{ path: featurePath }] }) },
      git: { whenArgsStartWith: ['push'], otherwise: realGit },
      kubectl: { stdout: '{"items":[]}' },
    }, async (fakeBins) => {
      const { ELANOUS_GATE_REMOTE_CHILD: _child, ...inherited } = fakeBins.env;
      const gate = spawnSync('bun', [join(repoRoot, 'bin/elanous.mjs'), '--test', 'self', 'gate', '--changed', '--pr', '123', '--remote', 'isolated-host'], {
        cwd: scratch, encoding: 'utf8', env: { ...inherited, PATH: `${sshDir}:${inherited.PATH}`, SSH_CAPTURE_FILE: sshCapture, NODE_ENV: 'development', ELANOUS_POD_LEASE_DIR: slotDir(),
          ELANOUS_POD_POOL: 'probe-msb1@msb1:1,probe-isolated@isolated-host:1' },
      });
      if (gate.status !== 0) throw new Error(`pinned PR gate failed: stdout=${gate.stdout} stderr=${gate.stderr}`);
      expect(gate.status).toBe(0);
      expect(gate.stdout).toContain('[self gate] remote passed');
      expect(readFileSync(sshCapture, 'utf8')).toContain(`'--changed' '--base' '${base}'`);
      expect(fakeBins.calls().filter(call => call.name === 'gh')).toHaveLength(1);
    });
  });

  test('the spawned self gate CLI reads the live release reservation and reroutes off the reserved host', async () => {
    await withFakeBins({ kubectl: { stdout: '{"items":[]}' } }, fakeBins => {
      const scratch = slotDir();
      const state = slotDir();
      const leaseRoot = slotDir();
      expect(spawnSync('git', ['init', '-q'], { cwd: scratch }).status).toBe(0);
      expect(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: scratch }).status).toBe(0);
      writeFileSync(join(scratch, '.git', 'info', 'exclude'), 'log/\n');
      const release = reserveReleaseGateHosts(state, 'graph-run-live', ['msb1']);
      try {
        const { ELANOUS_GATE_REMOTE_CHILD: _child, ...inherited } = fakeBins.env;
        const gate = spawnSync('bun', [join(repoRoot, 'bin/elanous.mjs'), '--config-dir', state, 'self', 'gate', '--changed', '--base', 'HEAD', '--remote', 'msb1'], {
          cwd: scratch, encoding: 'utf8', timeout: 60_000,
          env: { ...inherited, NODE_ENV: 'test', ELANOUS_STATE_DIR: state, ELANOUS_POD_LEASE_DIR: leaseRoot, RESOURCE_FACTS_LEDGER: placementLedger(state, 'elanainuc-wsl'),
            ELANOUS_POD_POOL: 'probe-msb1@msb1:1,probe-wsl@elanainuc-wsl:1' },
        });
        expect(gate.status).toBe(1);
        expect(gate.stderr).toContain('host-reserved: msb1 (release gate graph-run-live holds msb1)');
        expect(gate.stderr).toContain('owner=graph-run-live');
        const stamp = /reserved-at=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})/.exec(gate.stderr);
        expect(stamp).toBeTruthy();
        expect(Math.abs(Date.parse(`${stamp![1]}Z`) - Date.now())).toBeLessThan(120_000);
        expect(gate.stderr).toContain('rerouting to elanainuc-wsl');
        expect(gate.stderr).toContain('remote unmeasured on elanainuc-wsl (stage=preflight, rc=unknown) — origin-main-unresolved');
        expect(fakeBins.calls().filter(call => call.name === 'kubectl')).toHaveLength(2);
      } finally { release(); }
    });
  });

  test('self gate: --remote with --local, or an invalid host, is refused (rc 2)', () => {
    const both = run(['bin/elanous.mjs', 'self', 'gate', '--changed', '--base', 'origin/main', '--remote', 'msb1', '--local']);
    expect(both.status).toBe(2);
    expect(`${both.stdout}${both.stderr}`).toContain('cannot be combined');
    const bad = run(['bin/elanous.mjs', 'self', 'gate', '--changed', '--base', 'origin/main', '--remote', 'a b']);
    expect(bad.status).toBe(2);
    expect(`${bad.stdout}${bad.stderr}`).toContain('invalid --remote host');
  });
});

test('bounded gate-host supervisor scene is green for policy seeds', async () => {
  const policy = (parse(readFileSync(join(import.meta.dir, 'gate-remote-supervise.policy.yaml'), 'utf8')) as { test: { seeds: number[] } }).test;
  const root = mkdtempSync(join(tmpdir(), 'gate-supervise-scene-'));
  try {
    for (const seed of policy.seeds) {
      const result = await runSimWorlds({ worldId: 'gate-host', seed, engine: 'legacy', only: 'GATE-REMOTE-SUPERVISE-BOUNDED',
        expectBaseFile: null, stateRoot: root, runId: `supervisor-${seed}`, isolate: 'inline' });
      expect(result.ok, JSON.stringify(result.scenarios)).toBe(true);
      expect(result.scenarios).toHaveLength(1);
      expect(result.scenarios[0]).toMatchObject({ scenario: 'GATE-REMOTE-SUPERVISE-BOUNDED', expected: 'green', actual: 'pass', verdict: 'pass' });
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60000);

test('decodeRemoteRun treats killed exit 137 and 143 as infra instead of ran', () => {
  for (const rc of [137, 143]) {
    const out = decodeRemoteRun({ rc: 0, stdout: '', stderr: `\n__GATE_REMOTE_RC=${rc}\n` }, 'a'.repeat(40), 'msb1', 123);
    expect(out).toMatchObject({ kind: 'infra', stage: 'killed', rc });
  }
});
