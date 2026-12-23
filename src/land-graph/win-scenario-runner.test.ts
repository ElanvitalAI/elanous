import { blockedReplay, captureReplay, framePath } from '../ux-sim/sim-world/desktop/rtcu-auto-capture-docs-video.js';
import { expect, spyOn, test } from 'bun:test';
import { Command } from 'commander';
import { registerWinReceiptCommands } from '../cli/land-graph-cli.js';

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse } from 'yaml';
import * as facts from '../kit/resource-facts/index.js';
import { winPolicy } from './win-real-machine.js';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { deployBody, runScenario, sshPsArgv, validateScenario, parseStep, scenarioConfig, deploySettings, selfKillName } from './win-scenario-runner.js';
import { sshTransport, type SshExecBoundary } from './win-scenario-ssh.js';
import { leaseSshPath, writeLeaseSshAlias } from '../kit/win-ps/lease-ssh.js';
import { replay } from '../ux-sim/sim-world/desktop/rtcu-real-machine-spike.js';

test('win-receipt dry-run forwards the build, capture policy and both skip reasons', async () => {
  const land = new Command('land');
  const output: string[] = [];
  registerWinReceiptCommands(land, { root: tmpdir(), repo: import.meta.dir }, line => output.push(line));
  await land.parseAsync(['win-receipt', 'scenario', '46961', '--dry-run', '--scenario', 'first-run-no-wsl',
    '--head', '6ea71a26e72a283bab72dc160bafc4a1ac8fdae3', '--capture', '--installer', 'elanous',
    '--skip', 'doctor=not-in-release', '--skip', 'atelier=not-in-release'], { from: 'user' });
  expect(JSON.parse(output.join(''))).toMatchObject({
    result: 'dry-run', capture: { fps: 2 },
    installer: 'C:/land-shared/installers/6ea71a26e72a283bab72dc160bafc4a1ac8fdae3/Elanous-setup.exe',
    skipped: [{ id: 'doctor', reason: 'not-in-release' }, { id: 'atelier', reason: 'not-in-release' }],
  });
});

const fixture = () => parse(readFileSync(join(import.meta.dir,
  '../../graphs/policies/win-scenarios/first-run-no-wsl.yaml'), 'utf8'));
const sha256 = '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e';
const good = ['install','first-window','no-wsl','doctor','atelier'].map(id =>
  JSON.stringify({ id, result: 'pass', ms: 17, sha256, rc: 0, uia: { type: 'Window', name: 'private-label' }, last_line: 'private-label',
    ...(id === 'install' ? { install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 15 } } : {}) }));

test('schema rejects unknown actions, duplicate ids, unapproved changes and missing checks', () => {
  for (const change of [{ action: 'shell' }, { approved: false }, { approved: undefined },
    { irreversible: false }, { timeout_sec: 'unknown' }, { id: 'doctor' }]) {
    const doc = fixture();
    Object.assign(doc.steps[0], change);
    expect(() => validateScenario(doc)).toThrow();
  }
  const doc = fixture();
  delete doc.steps[2].expect;
  expect(() => validateScenario(doc)).toThrow();
});

test('window checks default to new windows and require a boolean opt-out', () => {
  const doc = fixture();
  expect(doc.steps.at(-1).new_only).toBe(true);
  expect(validateScenario(doc)[1].new_only).toBe(true);
  doc.steps[1].new_only = false;
  expect(validateScenario(doc)[1].new_only).toBe(false);
  doc.steps[1].new_only = 'false';
  expect(() => validateScenario(doc)).toThrow();
});

test('dry-run validates and plans without host or ssh', async () => {
  const args = replay(tmpdir(), 11, []);
  const plan = await runScenario({ ...args, dryRun: true, hosts: [], transport() { throw Error('ssh'); } });
  expect(plan.steps?.map(s => s.action)).toEqual(['launch','wait_window','expect','run_cli','expect']);
  await expect(runScenario({ ...args, dryRun: true, scenario: '../outside' })).rejects.toThrow();
});

test('automatic arm64 selection deploys 206s and accepts the 137s install from one host lookup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-'));
  const install = JSON.parse(good[0]);
  install.ms = install.install.ms = 137_000;
  const { hosts, transport, ...args } = replay(root, 11, [JSON.stringify(install), ...good.slice(1)]);
  const world = facts.resolveFacts({ actors: [], ledger: null, policy: null });
  const lookup = spyOn(facts, 'resourceFacts').mockReturnValue({
    ...world, hosts: hosts.map(h => ({ ...h, priority: 1, ncpu: null, note: null, source: 'ledger',
      tags: [...h.tags, h.hq ? 'arch:x86_64' : 'arch:arm64'] })),
  });
  try {
    let ceiling: number | undefined;
    const outcome = await runScenario({ ...args, transport(alias, dir) {
      const replayTransport = transport(alias, dir);
      return { ...replayTransport, async deploy(steps, settings) {
        ceiling = steps.find(s => s.id === 'install')?.timeout_sec;
        await replayTransport.deploy(steps, settings);
      } };
    } });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(ceiling).toBe(206);
    expect(outcome.result).toBe('pass');
  } finally {
    lookup.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Parallels install ceiling requires one unambiguous VM and carrier match', async () => {
  const args = replay(tmpdir(), 11, []);
  const carrier = args.hosts[1];
  const arm = { ...carrier, tags: ['prl-vm:guest', 'arch:arm64'] };
  const ceiling = async (hosts: typeof arm[]) => {
    const plan = await runScenario({ ...args, dryRun: true, hosts, target: 'prl:guest@' + carrier.host });
    return plan.steps?.find(s => s.id === 'install')?.timeout_sec;
  };
  expect(await ceiling([{ ...arm, tags: ['prl-vm:other', 'arch:arm64'] }])).toBe(120);
  expect(await ceiling([{ ...arm, host: args.hosts[0].host }])).toBe(120);
  expect(await ceiling([arm, arm])).toBe(120);
  expect(await ceiling([{ ...arm, tags: [...arm.tags, 'prl-vm:other'] }])).toBe(120);
  expect(await ceiling([arm, { ...arm, host: args.hosts[0].host }])).toBe(206);
});

test('ordered and verified evidence binds a private step log to the existing receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-'));
  try {
    const args = replay(root, 11, good);
    const write = spyOn(args.store, 'write');
    const outcome = await runScenario(args);
    expect(outcome.result).toBe('pass');
    expect(write).toHaveBeenCalledWith({ pr: 11, head: 'a'.repeat(40), host: 'host-a', result: 'pass',
      summary: '5 pass · 0 fail', log: expect.stringContaining('steps.json') });
    const input = write.mock.calls[0][0];
    if (!('log' in input)) throw Error('log');
    const log = readFileSync(input.log!, 'utf8');
    expect(log).toContain('atelier pass 9dff50df08c6 17ms');
    expect(log).toContain('"uia":{"name":"<user>","type":"Window"}');
    expect(log + JSON.stringify(outcome)).not.toContain('private-label');
    expect(args.store.show(11)[0]).toMatchObject({ rows: '5 pass · 0 fail', logSha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    write.mockRestore();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('first failure, timeout, malformed, reordered, incomplete and tampered evidence fail closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-'));
  try {
    const cases: [string[], string, string?][] = [
      [[good[0],good[1],JSON.stringify({ id: 'no-wsl', ms: 31, result: 'fail', sha256 }),good[3]], 'fail'],
      [['{"id":"install","result":"timeout","ms":120000}'], 'timeout'],
      [[JSON.stringify({ id: 'install', ms: 120001, result: 'pass', sha256, install: { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 120000 } })], 'timeout'],
      [[...good.slice(0, -1), JSON.stringify({ id: 'atelier', ms: 31, result: 'fail', reason: 'stale-window' })], 'stale-window'],
      [['{'], 'invalid-evidence'], [[good[1]], 'invalid-evidence'], [good.slice(0,-1), 'invalid-evidence'],
      [[...good, '{}'], 'invalid-evidence'], [good, 'frame', 'corrupt'],
      [good.map(line => line.includes('doctor') ? line.replace('"rc":0','"rc":1') : line), 'invalid-evidence'],
    ];
    for (const [i, [lines, reason, frame]] of cases.entries()) {
      const args = replay(root, i + 1, lines, frame);
      const outcome = await runScenario(args);
      expect(outcome).toMatchObject({ result: 'fail', reason });
      expect(args.store.show(i + 1)[0].result).toBe('fail');
      if (reason === 'fail') {
        expect(outcome.lastFrame).toEndWith('no-wsl.png');
        expect(outcome.receipt).toMatchObject({ rows: '2 pass · 1 fail' });
      }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('secure desktop stops the run without a receipt', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-'));
  try {
    const args = replay(root, 11, [good[0], '{"id":"first-window","result":"needs-human","ms":7,"reason":"uac"}']);
    expect(await runScenario(args)).toEqual({ result: 'needs-human', reason: 'uac' });
    expect(args.store.show(11)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// WIN-SCENARIO-RUNNER-PS51: the ssh transport speaks Windows PowerShell 5.1 — no pwsh, no $IsWindows (undefined in 5.1 → always exit 1).
test('ssh transport argv: PowerShell 5.1 · Stop · Windows guard by $env:OS', () => {
  const argv = sshPsArgv('win-host', deployBody('C:/Temp/land-win/x'));
  expect(argv.slice(0, 3)).toEqual(['-o', 'BatchMode=yes', 'win-host']);
  expect(argv.join(' ')).not.toContain('pwsh');
  const script = Buffer.from(argv.at(-1)!, 'base64').toString('utf16le');
  expect(script).toContain("$ErrorActionPreference='Stop';if ($env:OS -ne 'Windows_NT') { exit 1 }");
  expect(script).not.toContain('$IsWindows');
});

// POSIX only: the fake `ssh` is a /bin/sh script on a ':'-joined PATH (Windows would need a .cmd shim that spawn() does not resolve).
// The argv shape itself is covered on every OS by the sshPsArgv test above (rtcu9 Azure Win11 x64: this case was the only red).
test.skipIf(process.platform === 'win32')('WIN-LEASE-SSH-ALIAS: a leased host with a managed alias gets -F <lease-ssh config> on ssh', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-'));
  const env = { PATH: process.env.PATH, ELANOUS_SEAT_STATE: process.env.ELANOUS_SEAT_STATE };
  try {
    process.env.ELANOUS_SEAT_STATE = join(root, 'seat-state');
    const config = leaseSshPath();
    writeLeaseSshAlias({ host: 'host-a', ip: '20.1.2.3', user: 'runner', identityFile: '~/.ssh/id_test' }, config);
    const bin = join(root, 'bin'); const argv = join(root, 'argv');
    mkdirSync(bin);
    writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${argv}'\nexit 1\n`, { mode: 0o755 });
    process.env.PATH = bin + ':' + env.PATH;
    const { transport: _, hosts, ...args } = replay(root, 12, []);
    expect(await runScenario({ ...args, hosts: [hosts[1]!] })).toMatchObject({
      result: 'needs-human', reason: 'no reachable Windows test host',
    });
    expect(readFileSync(argv, 'utf8').split('\n').slice(0, 2)).toEqual(['-F', config]);
  } finally {
    process.env.PATH = env.PATH;
    if (env.ELANOUS_SEAT_STATE === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = env.ELANOUS_SEAT_STATE;
    rmSync(root, { recursive: true, force: true });
  }
});

// WIN-INSTALL-PROBE-WAIT (rtcu8): the launch step passes only on the waited rc 0 ⊕ install folder ⊕ Uninstall entry.
test('install evidence: waited rc, folder and Uninstall key are parsed and all three are required to pass', () => {
  const [launch, window] = validateScenario(fixture());
  const probe = { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: 26000 };
  const line = (o: object) => JSON.stringify({ id: 'install', result: 'pass', ms: 27000, sha256, ...o });
  expect(parseStep(line({ install: probe }), launch)).toMatchObject({ result: 'pass', install: probe });
  for (const install of [undefined, { ...probe, rc: 1 }, { ...probe, dir: false }, { ...probe, key: false },
    { ...probe, fresh: false }, { ...probe, busy: true }, { ...probe, fresh: undefined }, { ...probe, rc: 'x' }])
    expect(() => parseStep(line({ install }), launch)).toThrow('invalid evidence');
  for (const [reason, install] of [['install-rc', { ...probe, rc: 2 }], ['install-rc', { ...probe, rc: null }],
    ['install-dir', { ...probe, dir: false }], ['install-key', { ...probe, key: false }],
    ['install-stale', { ...probe, fresh: false }], ['install-busy', { ...probe, busy: true }]] as const) {
    const row = parseStep(JSON.stringify({ id: 'install', result: 'fail', ms: 27000, reason, install }), launch);
    expect(row).toMatchObject({ result: 'fail', reason, install });
  }
  const other = JSON.stringify({ id: 'first-window', result: 'pass', ms: 9, sha256, install: probe });
  expect(() => parseStep(other, window)).toThrow('invalid evidence');
  // Plain reads: bun's toMatchObject with asymmetric matchers writes into the received (cached policy) object.
  const { args, dir, exe, uninstall_display_re } = scenarioConfig([], 'a'.repeat(40)).install;
  expect([Array.isArray(args), dir.includes('Programs'), exe.endsWith('.exe'), typeof uninstall_display_re]).toEqual([true, true, true, 'string']);
});

test('a failed install probe becomes the run reason', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scenario-'));
  try {
    const lines = [JSON.stringify({ id: 'install', result: 'fail', ms: 21000, reason: 'install-key',
      install: { rc: 0, dir: true, key: false, fresh: false, busy: false, ms: 20000 } })];
    expect(await runScenario(replay(root, 12, lines))).toMatchObject({ result: 'fail', reason: 'install-key' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('staged installer name never equals the product exe (NSIS taskkill /IM <exe> kills the installer itself · rtcu9 Azure x64 rc 1)', () => {
  expect(selfKillName('C:/land-shared/installers/abc/Atelier.exe', 'Atelier.exe')).toBe(true);
  expect(selfKillName('C:\\land-shared\\installers\\abc\\elanous.EXE', 'Elanous.exe')).toBe(true);
  expect(selfKillName('C:/land-shared/installers/abc/Atelier-setup.exe', 'Atelier.exe')).toBe(false);
  // the shipped policy obeys it (scenarioConfig reads the policy through the same check)
  for (const key of ['atelier', 'elanous']) {
    const cfg = scenarioConfig([], 'a'.repeat(40), deploySettings('a'.repeat(40), key));
    expect(selfKillName(cfg.installer, cfg.install.exe)).toBe(false);
    expect(cfg.installer.endsWith(key === 'atelier' ? '/Atelier-setup.exe' : '/Elanous-setup.exe')).toBe(true);
    expect(cfg.install.exe).toBe(key === 'atelier' ? 'Atelier.exe' : 'Elanous.exe');
  }
});

test('installer and repeated skips are validated before deployment', async () => {
  const args = { ...replay(tmpdir(), 11, []), dryRun: true };
  expect((await runScenario(args)).installer).toEndWith('/Atelier-setup.exe');
  const plan = await runScenario({ ...args, installer: 'elanous', skip: ['doctor=not-in-release','atelier=not-in-release'] });
  expect(plan.installer).toEndWith('/Elanous-setup.exe');
  expect(plan.steps?.slice(-2).map(s => s.skip)).toEqual(['not-in-release','not-in-release']);
  for (const option of [{ installer: 'other' }, { skip: ['unknown=not-in-release'] }, { skip: ['atelier=other'] }])
    await expect(runScenario({ ...args, ...option })).rejects.toThrow();
});

test('skip never writes a receipt, even if the remote claims pass', async () => {
  const root = mkdtempSync(join(tmpdir(), 'partial-'));
  try {
    const args = replay(root, 11, [...good.slice(0,-1), '{"id":"atelier","ms":0,"result":"skip","reason":"not-in-release"}']);
    const write = spyOn(args.store, 'write');
    const skip = ['atelier=not-in-release'];
    expect(await runScenario({ ...args, skip })).toMatchObject({ result: 'partial', skipped: [{ id: 'atelier', reason: 'not-in-release' }] });
    expect(write).not.toHaveBeenCalled();
    const forged = replay(root, 12, good);
    expect((await runScenario({ ...forged, skip })).reason).toBe('invalid-evidence');
    expect(forged.store.show(12)).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an opt-out result window cannot certify a run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'opt-out-'));
  try {
    const args = replay(root, 11, [...good.slice(0,-1), JSON.stringify({ id: 'atelier', ms: 17, result: 'pass', sha256, new_only: false })]);
    const result = await runScenario(args);
    expect(result).toMatchObject({ result: 'fail', reason: 'opt-out-window' });
    expect(result.summary?.at(-1)).toContain('new_only=false');
    expect(args.store.show(11)[0].result).toBe('fail');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('timeline serializes caption, milliseconds, masks and inclusive frame range', async () => {
  const root = mkdtempSync(join(tmpdir(), 'timeline-'));
  try {
    const { input, dir } = captureReplay(root);
    await runScenario(input);
    const timeline = JSON.parse(readFileSync(join(dir(), 'timeline.json'), 'utf8'));
    expect(timeline.steps[1]).toEqual({ id: 'first-window', caption: 'win_scenario.caption.first-window',
      start_ms: 500, end_ms: 1000, result: 'pass', frames: [2, 2], masks: [{ kind: 'password', rect: [10,20,110,120] }] });
    expect(timeline.steps[4]).toEqual({ id: 'atelier', caption: 'win_scenario.caption.atelier',
      start_ms: 2000, end_ms: 2000, result: 'skip', reason: 'not-in-release', frames: null, masks: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a truncated timeout retains the flushed prefix across a step without a tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'truncated-'));
  try {
    const result = await runScenario(blockedReplay(root, true));
    expect(result).toMatchObject({ reason: 'timeout', recording: 'recording-truncated' });
    const dir = dirname(join(root, winPolicy().receipt_dir, result.log!));
    expect(JSON.parse(readFileSync(join(dir, 'timeline.json'), 'utf8'))).toMatchObject({
      complete: false, reason: 'recording-truncated',
    });
    expect(readFileSync(join(dir, 'frames/00003.png'), 'utf8')).toBe('frame');
    expect(framePath(result.lastFrame)).toEndWith('/no-wsl.png');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('first-step timeout keeps the verified last frame and only known snapshot sources', async () => {
  for (const source of ['window', 'foreground', 'screen', 'unknown', 'none']) {
    const root = mkdtempSync(join(tmpdir(), 'snapshot-'));
    try {
      const result = await runScenario(blockedReplay(root, false, source));
      expect(result.reason).toBe('timeout');
      if (source === 'none') expect(result.lastFrame).toBeUndefined();
      else expect(framePath(result.lastFrame)).toEndWith('/install.png');
      const dir = dirname(join(root, winPolicy().receipt_dir, result.log!));
      const timeline = JSON.parse(readFileSync(join(dir, 'timeline.json'), 'utf8'));
      expect(timeline.complete).toBe(false);
      if (source === 'unknown') expect(timeline.steps).toEqual([]);
      else if (source === 'none') expect(timeline.steps[0]).toMatchObject({ snapshot_source: 'none', snapshot_reason: 'uia-frozen', snapshot_ms: 2000 });
      else expect(timeline.steps[0].snapshot_source).toBe(source);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('does not return stale lastFrame on collectTimeline fetch failure and accepts distinct snapshot reasons', async () => {
  for (const mode of ['timeline-fetch', 'frame-fetch'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'stale-fetch-'));
    try {
      const args = replay(root, 13, [good[0], JSON.stringify({ id: 'first-window', result: 'timeout', ms: 2000 })]);
      const result = await runScenario({
        ...args,
        capture: true,
        transport(alias, dir) {
          const ssh = args.transport(alias, dir);
          return {
            ...ssh,
            async fetch(files) {
              if (files.includes('timeline.json')) {
                if (mode === 'timeline-fetch') throw Error('timeline fetch failed');
                writeFileSync(join(dir, 'timeline.json'), JSON.stringify({
                  complete: false,
                  steps: [
                    { id: 'install', start_ms: 0, end_ms: 17, frames: [1, 1], masks: [] },
                    { id: 'first-window', start_ms: 17, end_ms: 2017, frames: null, masks: [], snapshot_source: 'none', snapshot_reason: 'uia-frozen', snapshot_ms: 2017 },
                  ],
                }));
              } else if (mode === 'frame-fetch' && files.some(f => f.startsWith('frames/'))) {
                throw Error('frame fetch failed');
              } else {
                await ssh.fetch(files);
              }
            },
          };
        },
      });
      expect(result.result).toBe('fail');
      expect(result.reason).toBe('timeout');
      expect(result.lastFrame).toBeUndefined();
    } finally { rmSync(root, { recursive: true, force: true }); }
  }

  for (const reason of ['dpi-unavailable', 'scale-mismatch', 'save-failed', 'save-timeout', 'capture-failed', 'capture-timeout'] as const) {
    const root = mkdtempSync(join(tmpdir(), 'snapshot-reason-'));
    try {
      const args = replay(root, 14, [good[0], JSON.stringify({ id: 'first-window', result: 'timeout', ms: 2000 })]);
      const result = await runScenario({
        ...args,
        capture: true,
        transport(alias, dir) {
          const ssh = args.transport(alias, dir);
          return {
            ...ssh,
            async fetch(files) {
              if (files.includes('timeline.json')) {
                writeFileSync(join(dir, 'timeline.json'), JSON.stringify({
                  complete: false,
                  steps: [
                    { id: 'install', start_ms: 0, end_ms: 17, frames: [1, 1], masks: [] },
                    { id: 'first-window', start_ms: 17, end_ms: 2017, frames: null, masks: [], snapshot_source: 'none', snapshot_reason: reason, snapshot_ms: 2017 },
                  ],
                }));
              } else {
                await ssh.fetch(files);
              }
            },
          };
        },
      });
      expect(result).toMatchObject({ result: 'fail', reason: 'timeout', recording: reason });
      expect(result.lastFrame).toBeUndefined();
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

const SSH_CONFIG = { python: 'C:/Python/python.exe', poll_ms: 10, evidence_labels: [], cli: 'elanous' };
test('transport.run disconnect releases lock only when stop confirms remote termination', async () => {
  const root = mkdtempSync(join(tmpdir(), 'disconnect-stop-'));
  try {
    const base = replay(root, 20, good);
    let stopConfirmed = true;
    const makeInput = (pr: number) => ({
      ...base,
      pr,
      transport(alias: string, dir: string) {
        const inner = base.transport(alias, dir);
        return {
          ...inner,
          async *run() {
            if (pr === 20 || pr === 22) throw Object.assign(Error('ssh timeout'), { code: 'ETIMEDOUT' });
            yield* inner.run();
          },
          async stop() {
            if (!stopConfirmed) throw Error('ssh still down');
            return true;
          },
        };
      },
    });
    const first = await runScenario(makeInput(20));
    expect(first).toMatchObject({ result: 'fail', reason: 'timeout' });
    const second = await runScenario(makeInput(21));
    expect(second).toMatchObject({ result: 'pass' });

    stopConfirmed = false;
    await expect(runScenario(makeInput(22))).rejects.toThrow('remote task termination uncertain');
    expect(base.store.show(22)).toEqual([]);
    await expect(runScenario(makeInput(23))).rejects.toThrow('already held');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('sshTransport early exit kills ssh child and requires stop confirmation before releasing lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ssh-early-exit-'));
  try {
    const base = replay(root, 30, good);
    let killedSignal: string | undefined;
    let stopStatus = 1;
    const exec: SshExecBoundary = {
      spawn() {
        const child = new EventEmitter() as ReturnType<NonNullable<SshExecBoundary['spawn']>>;
        const stdout = new PassThrough();
        Object.assign(child, {
          stdout,
          exitCode: null as number | null,
          signalCode: null as string | null,
          kill(sig?: string) {
            killedSignal = sig ?? 'SIGTERM';
            (child as { signalCode: string }).signalCode = killedSignal;
            stdout.end();
            child.emit('close', null);
            return true;
          },
        });
        queueMicrotask(() => {
          stdout.write(JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 5 }) + '\n');
        });
        return child;
      },
      spawnSync(_cmd, args) {
        const last = args.at(-1) ?? '';
        const body = Buffer.from(last, 'base64').toString('utf16le');
        if (body.includes('Get-ScheduledTask')) {
          return { status: stopStatus } as ReturnType<NonNullable<SshExecBoundary['spawnSync']>>;
        }
        return { status: 0 } as ReturnType<NonNullable<SshExecBoundary['spawnSync']>>;
      },
    };
    await expect(runScenario({
      ...base,
      pr: 30,
      transport: (alias, dir) => sshTransport(alias, dir, SSH_CONFIG, exec),
    })).rejects.toThrow('remote task termination uncertain');
    expect(killedSignal).toBeDefined();
    await expect(runScenario({
      ...base,
      pr: 31,
      transport: (alias, dir) => sshTransport(alias, dir, SSH_CONFIG, exec),
    })).rejects.toThrow('already held');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an ssh that will not end keeps the host locked, however often it is asked', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ssh-stuck-'));
  try {
    const exec: SshExecBoundary = {
      spawn() {
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), exitCode: null, signalCode: null, kill: () => true });
        queueMicrotask(() => { child.stdout.write(JSON.stringify({ id: 'install', result: 'needs-human', reason: 'uac', ms: 5 }) + '\n'); });
        return child as unknown as ReturnType<NonNullable<SshExecBoundary['spawn']>>;
      },
      // The host itself would say «stopped»: only the local ssh is stuck.
      spawnSync: () => ({ status: 0 }) as ReturnType<NonNullable<SshExecBoundary['spawnSync']>>,
    };
    const made: Array<ReturnType<typeof sshTransport>> = [];
    await expect(runScenario({ ...replay(root, 40, good), transport: (alias, dir) => (made[0] = sshTransport(alias, dir, SSH_CONFIG, exec)) }))
      .rejects.toThrow('remote task termination uncertain');
    expect(await made[0]!.stop()).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 20_000);

test('when no host could take the scenario, the run ends with a failure row and receipt, and starts nothing', async () => {
  for (const [code, reason] of [['ECONNREFUSED', 'deploy'], ['ETIMEDOUT', 'timeout']]) {
    const root = mkdtempSync(join(tmpdir(), 'no-host-'));
    try {
      const args = replay(root, 41, good);
      let started = 0;
      const result = await runScenario({ ...args, transport: (host, dir) => ({ ...args.transport!(host, dir),
        async deploy() { throw Object.assign(Error('not reached'), { code }); },
        async *run() { started++; },
      }) });
      expect([result.result, result.reason, started]).toEqual(['fail', reason!, 0]);
      expect(result.receipt).toBeDefined();
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});
