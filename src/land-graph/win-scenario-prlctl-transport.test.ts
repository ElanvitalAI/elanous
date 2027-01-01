import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fakePrl, fakeCarrierWith } from '../ux-sim/sim-world/desktop/win-scenario-prlctl-transport.js';
import { adaptiveMemoryHost } from '../ux-sim/sim-world/desktop/adaptive-memory-host.js';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';
import { guest, prlctlTransport, prlRun, prlTarget, prlUnstick, vmProbe, withSnapshot, type PrlRun } from './win-scenario-prlctl-transport.js';

const t = { host: 'local', vm: 'test-vm', snapshot: '{snap-1}' };
const carrier = fakeCarrierWith(() => ({ status: 0, stdout: 'System-wide memory free percentage: 85%\n' }));
const tmp = () => mkdtempSync(join(tmpdir(), 'prl-'));

test('adaptive memory policy follows the runtime root and refuses a missing policy', () => {
  const root = tmp();
  const policies = join(root, 'graphs', 'policies');
  const modulePath = join(import.meta.dir, 'win-scenario-prlctl-transport.ts');
  const fakePath = join(import.meta.dir, '../ux-sim/sim-world/desktop/win-scenario-prlctl-transport.ts');
  const program = `
    import { vmProbe } from ${JSON.stringify(modulePath)};
    import { fakePrl, fakeCarrierWith } from ${JSON.stringify(fakePath)};
    const fake = fakePrl({ snapshotState: 'stopped' });
    const carrier = fakeCarrierWith(() => ({ status: 0, stdout: 'System-wide memory free percentage: 85%' }));
    const result = await vmProbe({ host: 'local', vm: 'test-vm', snapshot: '{snap-1}' }, ${JSON.stringify(root)}, fake.run, 1000, { carrier });
    console.log(JSON.stringify({ result: result.result, set: fake.calls.filter(c => c[0] === 'set') }));
  `;
  const run = () => spawnSync(process.execPath, ['-e', program], { cwd: root, env: { ...process.env, ELANOUS_RUNTIME_ROOT: root }, encoding: 'utf8', timeout: 30000 });
  try {
    mkdirSync(policies, { recursive: true });
    cpSync(join(import.meta.dir, '../../graphs/policies'), policies, { recursive: true });
    writeFileSync(join(policies, 'prl-adaptive-memory.yaml'), 'tiers:\n  - { free: 40, memoryMb: 4096, cpus: 2 }\nsuspend_free_percent: 30\n');
    const valid = run();
    if (valid.status !== 0) console.error(valid.stderr);
    expect(valid.status).toBe(0);
    expect(JSON.parse(valid.stdout)).toEqual({ result: 'pass', set: [['set', 'test-vm', '--memsize', '4096', '--cpus', '2']] });
    rmSync(join(policies, 'prl-adaptive-memory.yaml'));
    const missing = run();
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain('prl-adaptive-memory.yaml');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real carrier watcher does not suspend while measured memory and swap are safe', async () => {
  const root = tmp(); const host = adaptiveMemoryHost(root); const machine = fakePrl();
  try {
    const result = await withSnapshot(t, machine.run, async () => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2300);
    }, undefined, undefined, host.sh);
    expect(host.calls()).toBe('');
    expect('error' in result && result.error).toBe(false);
    expect(result.restore.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 15000);

test('real carrier watcher suspends on low free memory OR rising swap even when JS is blocked', async () => {
  for (const event of ['free', 'swap'] as const) {
    const root = tmp();
    const host = adaptiveMemoryHost(root);
    const guest = fakePrl();
    try {
      const result = await withSnapshot(t, guest.run, async () => {
        if (event === 'free') host.free('29'); else host.swap('3.00');
        const until = Date.now() + 6000;
        while (!host.calls().includes('suspend test-vm') && Date.now() < until)
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        return 'guest finished';
      }, undefined, undefined, host.sh);
      expect(host.calls()).toContain('suspend test-vm');
      expect('error' in result && result.error).toBe('host-memory-pressure');
      expect(result.restore.ok).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 30000);

test('carrier-wide lock rejects a competing process until snapshot restoration finishes', async () => {
  const root = tmp();
  const lock = join(root, 'host-lock');
  const shell = (cmd: string) => {
    if (cmd === 'memory_pressure -Q') return { status: 0, stdout: 'System-wide memory free percentage: 85%\n' };
    if (cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_START')) return { status: 0, stdout: 'ready' };
    if (cmd.startsWith('# ELANOUS_ADAPTIVE_WATCH_')) return { status: 0, stdout: 'ok' };
    const r = spawnSync('sh', ['-c', cmd.replaceAll('/tmp/elanous-prl-adaptive-memory.lock', lock)], { encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout ?? '' };
  };
  let resume!: () => void;
  let entered!: () => void;
  const ready = new Promise<void>(r => { entered = r; });
  const gate = new Promise<void>(r => { resume = r; });
  const first = fakePrl();
  const second = fakePrl();
  try {
    const inFlight = withSnapshot(t, first.run, async () => { entered(); await gate; return 1; }, undefined, undefined, shell);
    await ready;
    const competing = await withSnapshot({ ...t, vm: 'other-vm' }, second.run, async () => 2, undefined, undefined, shell);
    expect('error' in competing && competing.error).toBe('host-lock-unavailable');
    expect(second.calls).toEqual([]);
    expect(spawnSync('mkdir', [lock]).status).not.toBe(0);
    resume();
    const done = await inFlight;
    expect(done.restore.ok).toBe(true);
    const again = await withSnapshot(t, second.run, async () => 2, undefined, undefined, shell);
    expect('value' in again && again.value).toBe(2);
  } finally { resume?.(); rmSync(root, { recursive: true, force: true }); }
});

test('registered guest script flake scene runs on both engines', async () => {
  const root = tmp();
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: 'GOAL-PRL-GUEST-SCRIPT-FLAKE-PROOF', stateRoot: root, runId: 'guest-script-flake', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
    expect(result.ok).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 180000);

test('target is explicit and validated — no ledger fallback', () => {
  expect(() => prlTarget({ prlHost: 'h', prlVm: 'v' })).toThrow();
  expect(() => prlTarget({ prlHost: 'h;rm', prlVm: 'v', prlSnapshot: 's' })).toThrow();
  expect(() => prlTarget({ prlHost: 'h', prlVm: "v'x", prlSnapshot: 's' })).toThrow();
  expect(prlTarget({ prlHost: 'h', prlVm: 'Windows 11', prlSnapshot: '{ab-12}' })).toEqual({ host: 'h', vm: 'Windows 11', snapshot: '{ab-12}' });
});

test('script readiness honors the per-call timeout before running guest code', () => {
  const calls: Array<{ body: string; timeout: number }> = [];
  const run: PrlRun = (args, timeout) => { calls.push({ body: args.at(-1) ?? '', timeout }); return { status: 0, stdout: '' }; };
  guest(run, 'test-vm', 5000).script('probe.ps1', 250);
  expect(calls.map(call => call.timeout)).toEqual([250, 250]);
  expect(calls[0].body).toBe('exit 0');
});

test('guest put/get round-trips bytes in small ASCII chunks', () => {
  const f = fakePrl();
  f.run(['resume', 'x'], 1);
  const g = guest(f.run, 'x', 1000, '00000000-0000-4000-8000-000000000001');
  const bytes = Buffer.from('한글 ✓ '.repeat(400));
  g.put('a.bin', bytes, 100);
  expect(g.get('a.bin').equals(bytes)).toBe(true);
  expect(f.calls.every(c => c.join(' ').length < 1500)).toBe(true);
  expect(f.calls.filter(c => c[0] === 'exec').every(c => c[2] === '--current-user')).toBe(true);
});

test('guest put preserves an empty file and rejects invalid chunk sizes', () => {
  const f = fakePrl();
  f.run(['resume', 'x'], 1);
  const g = guest(f.run, 'x', 1000);
  g.put('empty.bin', Buffer.alloc(0));
  expect(g.get('empty.bin')).toEqual(Buffer.alloc(0));
  expect(f.calls.some(c => c.at(-1)?.includes('Get-Content -Raw'))).toBe(false);
  for (const chunk of [0, -1, NaN, Infinity, 0.5]) expect(() => g.put('x', Buffer.from('x'), chunk)).toThrow('guest chunk size');
});

test('guest get rejects malformed or noncanonical base64 instead of silently decoding it', () => {
  for (const answer of ['unknown', 'broken!', 'YQ', 'YQ==\nextra', 'YR==']) {
    const run: PrlRun = () => ({ status: 0, stdout: answer });
    expect(() => guest(run, 'x', 1000).get('x.bin')).toThrow('guest get: invalid base64');
  }
  for (const [answer, expected] of [['', ''], ['YQ==\r\n', 'a'], ['YWJj', 'abc']]) {
    const run: PrlRun = () => ({ status: 0, stdout: answer! });
    expect(guest(run, 'x', 1000).get('x.bin').toString()).toBe(expected);
  }
  for (const response of [{ status: 1, stdout: '' }, { status: null, stdout: '', timedOut: true }]) {
    const run: PrlRun = () => response;
    expect(() => guest(run, 'x', 1000).get('x.bin')).toThrow();
  }
});

test('probe passes, writes evidence and restores to suspended', async () => {
  const dir = tmp(); const f = fakePrl();
  try {
    const r = await vmProbe(t, dir, f.run, undefined, { carrier });
    expect(r.result).toBe('pass');
    expect('value' in r && r.value?.build).toBe(26300);
    expect(r.restore).toMatchObject({ ok: true, state: 'suspended', switched: true });
    expect(f.calls.filter(c => c[0] === 'snapshot-switch').length).toBe(2);
    expect(f.calls[0]).toEqual(['list', '-a', '-j']);
    expect(f.calls[1]).toEqual(['snapshot-switch', 'test-vm', '--id', '{snap-1}']);
    expect(readFileSync(join(dir, 'probe.png'), 'utf8')).toBe('png');
    expect(JSON.parse(readFileSync(join(dir, 'probe-run.json'), 'utf8')).result).toBe('pass');
  } finally { rmSync(dir, { recursive: true }); }
});

for (const fail of ['script', 'timeout'] as const)
  test(`probe ${fail} still restores the snapshot and says fail`, async () => {
    const dir = tmp(); const f = fakePrl({ fail });
    try {
      const r = await vmProbe(t, dir, f.run, undefined, { carrier });
      expect(r.result).toBe('fail');
      expect('error' in r && r.error).toContain(fail === 'timeout' ? 'timeout' : 'guest script');
      expect(r.restore.ok).toBe(true);
      expect(f.state()).toBe('suspended');
      expect(f.calls.at(-2)?.[0]).toBe('snapshot-switch');
    } finally { rmSync(dir, { recursive: true }); }
  });

test('snapshot switch failure refuses to run anything in the guest', async () => {
  const f = fakePrl({ fail: 'switch' });
  let ran = false;
  const r = await withSnapshot(t, f.run, async () => { ran = true; }, undefined, undefined, carrier);
  expect(ran).toBe(false);
  expect(r).toMatchObject({ error: 'snapshot-switch', restore: { ok: false } });
  expect(f.calls.some(c => c[0] === 'exec' || c[0] === 'resume')).toBe(false);
});

test('a snapshot that lands running is suspended before ok', async () => {
  const f = fakePrl({ resumeTo: 'running' });
  const run: typeof f.run = (a, ms) => { const r = f.run(a, ms); if (a[0] === 'snapshot-switch' && f.calls.length > 2) f.run(['resume', 'x'], ms); return r; };
  const r = await withSnapshot(t, run, async () => 1, undefined, undefined, carrier);
  expect(r.restore).toMatchObject({ ok: true, state: 'suspended' });
  expect(f.calls.some(c => c[0] === 'suspend')).toBe(true);
});

test('sim scene: UIA scenario over the VM transport writes a receipt and restores', async () => {
  const { simWorldScenarios } = await import('../ux-sim/sim-world/desktop/win-scenario-prlctl-transport.js');
  const root = tmp();
  try {
    const events: unknown[] = [];
    const r = await simWorldScenarios[0].run({ universeRoot: root, recorder: { event: (k: string, v: unknown) => events.push([k, v]) } } as never);
    expect(r).toEqual({ ok: true });
    expect(events.length).toBe(4);
  } finally { rmSync(root, { recursive: true }); }
});

test('guest that answers late is polled until ready, then gives up honestly', async () => {
  const f = fakePrl();
  f.run(['resume', 'x'], 1);
  let n = 0;
  const late: typeof f.run = (a, ms) => a[0] === 'exec' && a.at(-1) === 'exit 0' && n++ < 2 ? { status: 1, stdout: '', stderr: 'Unable to open new session' } : f.run(a, ms);
  await guest(late, 'x', 1000).ready(1000, 1);
  expect(n).toBe(3);
  const never: typeof f.run = (a, ms) => a[0] === 'exec' ? { status: 1, stdout: '', stderr: 'Unable to open new session' } : f.run(a, ms);
  await expect(guest(never, 'x', 1000).ready(5, 1)).rejects.toThrow('guest not ready');
  const emptyFail: typeof f.run = (a, ms) => a[0] === 'exec' && a.at(-1) === 'exit 0' ? { status: 1, stdout: '' } : f.run(a, ms);
  await expect(guest(emptyFail, 'x', 1000).ready(1000, 1)).rejects.toThrow('guest readiness');
});

test('both prlctl branches read large stdout (base64 frames over 1 MiB) and quote VM names with spaces', () => {
  const seen: { cmd: string; args: string[]; maxBuffer?: number }[] = [];
  const big = 'A'.repeat(3 << 20);
  const spawn = ((cmd: string, args: string[], opt: { maxBuffer?: number }) => {
    seen.push({ cmd, args, maxBuffer: opt.maxBuffer });
    return (opt.maxBuffer ?? 1 << 20) < big.length ? { status: null, stdout: '', error: Object.assign(Error('ENOBUFS'), { code: 'ENOBUFS' }) }
      : { status: 0, stdout: big };
  }) as never;
  for (const host of ['local', 'mac-a']) {
    const r = prlRun(host, spawn)(['exec', 'Windows 11', '--current-user', 'powershell', '-Command', "Get-Item 'x'"], 1000);
    expect(r).toEqual({ status: 0, stdout: big, stderr: "" });
  }
  expect(seen[0]).toMatchObject({ cmd: 'prlctl', args: ['exec', 'Windows 11', '--current-user', 'powershell', '-Command', "Get-Item 'x'"] });
  expect(seen[1].cmd).toBe('ssh');
  expect(seen[1].args.at(-1)).toBe("'prlctl' 'exec' 'Windows 11' '--current-user' 'powershell' '-Command' 'Get-Item '\\''x'\\'''");
});

test('names cannot be read as options; scripts must be plain .ps1 names', () => {
  expect(() => prlTarget({ prlHost: 'h', prlVm: '--help', prlSnapshot: 's' })).toThrow();
  expect(() => prlTarget({ prlHost: '-oProxy', prlVm: 'v', prlSnapshot: 's' })).toThrow();
  expect(() => prlTarget({ prlHost: 'h', prlVm: 'v', prlSnapshot: '-x' })).toThrow();
  const f = fakePrl();
  expect(() => guest(f.run, 'x', 1000).script("a'; Remove-Item x; '.ps1")).toThrow('guest name');
  expect(() => guest(f.run, 'x', 1000).script('a.exe')).toThrow('guest name');
});

test('status failure reads as unknown, so restore is never ok', async () => {
  const f = fakePrl();
  const run: typeof f.run = (a, ms) => a[0] === 'status' ? { status: 1, stdout: '' } : f.run(a, ms);
  const r = await withSnapshot(t, run, async () => 1, undefined, undefined, carrier);
  expect(r.restore).toMatchObject({ ok: false, state: 'unknown' });
});

test('a failed status whose error text ends in «suspended» is still unknown (exit code first)', async () => {
  const f = fakePrl();
  const run: typeof f.run = (a, ms) => a[0] === 'status' ? { status: 255, stdout: 'Failed to get VM config: VM is suspended' } : f.run(a, ms);
  const r = await withSnapshot(t, run, async () => 1, undefined, undefined, carrier);
  expect(r.restore).toMatchObject({ ok: false, state: 'unknown' });
});

test('probe without a screen frame is fail, not pass', async () => {
  const dir = tmp(); const f = fakePrl();
  const run: typeof f.run = (a, ms) => {
    const r = f.run(a, ms);
    // The guest answers probe.json with frame=false: rewrite the base64 JSON chunk the fake returns.
    if (a[0] === 'exec' && /probe\.json/.test(a.join(' ')) && r.stdout) {
      try {
        const facts = JSON.parse(Buffer.from(r.stdout.trim(), 'base64').toString('utf8'));
        facts.frame = false;
        return { ...r, stdout: Buffer.from(JSON.stringify(facts)).toString('base64') };
      } catch { return r; }
    }
    return r;
  };
  try {
    const r = await vmProbe(t, dir, run, undefined, { carrier });
    expect(r.restore.ok).toBe(true);
    expect(r.result).toBe('fail');
  } finally { rmSync(dir, { recursive: true }); }
});

// PRL-STUCK-RECOVER: a VM stuck «restoring» is unstuck by its exact prl_vm_app PID (never by name) and switched again.
test('stuck VM: exact-PID unstick then switch again · several candidates = no kill', async () => {
  const f = fakePrl();
  let stuck = true; const kills: string[] = [];
  const run: typeof f.run = (a, ms) => {
    if (a[0] === 'snapshot-switch' && stuck) return { status: 1, stdout: '' };
    if (a[0] === 'status' && stuck) return { status: 0, stdout: 'VM test-vm exist restoring' };
    return f.run(a, ms);
  };
  const r = await withSnapshot(t, run, async () => 1, vm => { kills.push(vm); stuck = false; return { killed: 4242, why: 'kill -9 4242' }; }, undefined, carrier);
  expect(kills).toEqual(['test-vm', ]);
  expect(r.restore).toMatchObject({ ok: true, state: 'suspended', unstuck: 'kill -9 4242' });
  const spawn = ((cmd: string, args: string[]) => {
    const line = args.join(' ');
    if (cmd === 'ssh' && line.includes("'list'")) return { status: 0, stdout: 'ID: {ec434df1-0000-4000-8000-000000000001}\nName: test-vm\nHome: /vms/test-vm.pvm/\n', stderr: '' };
    if (line.endsWith('ps -axo pid=,command=')) return { status: 0, stdout: ' 77 /A/prl_vm_app --openvm /vms/test-vm.pvm\n 78 /A/prl_vm_app --openvm /vms/test-vm.pvm/x\n', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  }) as unknown as typeof import('node:child_process').spawnSync;
  expect(prlUnstick('h', spawn)('test-vm')).toMatchObject({ killed: null, why: '2 prl_vm_app candidates for ec434df1-0000-4000-8000-000000000001' });
});

test('stop asks the guest only when the run did not come back, and believes only a clean answer', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'prl-stop-'));
  try {
    for (const [runner, left, want] of [['back', 'any', true], ['timeout', 'gone', true], ['timeout', 'running', false], ['timeout', 'no-answer', false]] as const) {
      let looked = 0;
      const run: PrlRun = args => {
        const body = args.at(-1) ?? '';
        if (body.includes('Win32_Process')) { looked++; return { status: left === 'gone' ? 0 : left === 'running' ? 1 : null, stdout: '' }; }
        if (body.includes('runner.log')) return runner === 'back' ? { status: 0, stdout: '' } : { status: null, stdout: '', timedOut: true };
        return { status: 1, stdout: '' };
      };
      const t = prlctlTransport({ run, vm: 'vm', dir, timeoutMs: 1000, python: 'py', config: () => ({}) });
      try { for await (const _ of t.run()) { /* no rows */ } } catch { /* the timeout */ }
      expect([runner, left, await t.stop()]).toEqual([runner, left, want]);
      expect(looked).toBe(runner === 'back' ? 0 : 1);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('vm probe defers when measured carrier free memory is below 40% or unreadable', async () => {
  const dir = tmp();
  try {
    for (const [stdout, status, allowed] of [
      ['System-wide memory free percentage: 35%', 0, false],
      ['System-wide memory free percentage: 39.9%', 0, false],
      ['System-wide memory free percentage: 40%', 0, true],
      ['System-wide memory free percentage: 50%', 0, true],
      ['System-wide memory free percentage: 85%', 0, true],
      ['System-wide memory free percentage: 101%', 0, false],
      ['', 0, false],
      ['System-wide memory free percentage: 85%', null, false],
    ] as const) {
      const f = fakePrl(stdout.includes('40%') || stdout.includes('50%') ? { memoryMb: 8192, cpus: 4 } : {});
      const result = await vmProbe(t, dir, f.run, 1000, { carrier: fakeCarrierWith(() => ({ status, stdout })) });
      expect(f.calls.some(c => c[0] === 'resume' || c[0] === 'start')).toBe(allowed);
      expect(result.result).toBe(allowed ? 'pass' : 'fail');
      if (!allowed) expect('error' in result && result.error).toBe('host-memory-unavailable');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('stopped probe uses measured memory tiers, never configures suspended, and refuses a changed reading', async () => {
  const dir = tmp();
  try {
    for (const [percent, expected] of [[85, ['16384', '6']], [60, ['16384', '6']], [50, ['8192', '4']], [40, ['8192', '4']]] as const) {
      const f = fakePrl({ snapshotState: 'stopped' });
      const result = await vmProbe(t, dir, f.run, 1000, { carrier: fakeCarrierWith(() => ({ status: 0, stdout: `System-wide memory free percentage: ${percent}%` })) });
      expect(result.result).toBe('pass');
      expect(f.calls.filter(c => c[0] === 'set')).toEqual([['set', 'test-vm', '--memsize', expected[0], '--cpus', expected[1]]]);
      expect(f.calls.findIndex(c => c[0] === 'set')).toBeLessThan(f.calls.findIndex(c => c[0] === 'start'));
    }
    const suspended = fakePrl();
    await vmProbe(t, dir, suspended.run, 1000, { carrier });
    expect(suspended.calls.some(c => c[0] === 'set')).toBe(false);
    const oversized = fakePrl({ memoryMb: 16384 });
    const tooBig = await vmProbe(t, dir, oversized.run, 1000, { carrier: fakeCarrierWith(() => ({ status: 0, stdout: 'System-wide memory free percentage: 50%' })) });
    expect('error' in tooBig && tooBig.error).toBe('suspended-memory-unavailable');
    expect(oversized.calls.some(c => c[0] === 'set' || c[0] === 'resume')).toBe(false);
    for (const wrong of [{ memoryMb: 8192, cpus: 4 }, { memoryMb: 16384, cpus: 4 }]) {
      const saved = fakePrl(wrong);
      const deferred = await vmProbe(t, dir, saved.run, 1000, { carrier });
      expect('error' in deferred && deferred.error).toBe('suspended-memory-unavailable');
      expect(saved.calls.some(c => c[0] === 'set' || c[0] === 'resume')).toBe(false);
    }
    for (const [output, error] of [['[{"status":"suspended"},{"status":"running"}]', 'host-vm-busy'], ['[]', 'host-vm-unknown'], ['broken', 'host-vm-unknown'], ['[{"status":"unknown"}]', 'host-vm-unknown']] as const) {
      const f = fakePrl();
      const census: PrlRun = (args, ms) => args[0] === 'list' && args.includes('-a') ? { status: 0, stdout: output } : f.run(args, ms);
      const blocked = await vmProbe(t, dir, census, 1000, { carrier });
      expect('error' in blocked && blocked.error).toBe(error);
      expect(f.calls.some(c => c[0] === 'set' || c[0] === 'resume' || c[0] === 'start')).toBe(false);
    }
    const noInfo = fakePrl();
    const unreadableInfo: PrlRun = (args, ms) => args[0] === 'list' && args.includes('-i') ? { status: null, stdout: '' } : noInfo.run(args, ms);
    const absent = await vmProbe(t, dir, unreadableInfo, 1000, { carrier });
    expect('error' in absent && absent.error).toBe('suspended-memory-unavailable');
    expect(noInfo.calls.some(c => c[0] === 'resume')).toBe(false);
    const changed = fakePrl({ snapshotState: 'stopped' }); let reads = 0;
    const result = await vmProbe(t, dir, changed.run, 1000, { carrier: fakeCarrierWith(() => ({ status: 0, stdout: `System-wide memory free percentage: ${reads++ ? 35 : 85}%` })) });
    expect('error' in result && result.error).toBe('host-memory-changed');
    expect(changed.calls.some(c => c[0] === 'start')).toBe(false);
    const unstable = fakePrl({ snapshotState: 'stopped' }); let statuses = 0;
    const startsRunning: PrlRun = (args, ms) => args[0] === 'status' && ++statuses === 2 ? { status: 0, stdout: 'VM x exist running' } : unstable.run(args, ms);
    const raced = await vmProbe(t, dir, startsRunning, 1000, { carrier });
    expect('error' in raced && raced.error).toBe('vm-not-stopped');
    expect(unstable.calls.some(c => c[0] === 'set' || c[0] === 'start')).toBe(false);
    const unknown = fakePrl();
    const unreadable: PrlRun = (args, ms) => args[0] === 'status' ? { status: null, stdout: '' } : unknown.run(args, ms);
    const uncertain = await vmProbe(t, dir, unreadable, 1000, { carrier });
    expect('error' in uncertain && uncertain.error).toBe('snapshot-state');
    expect(unknown.calls.some(c => c[0] === 'set' || c[0] === 'start' || c[0] === 'resume')).toBe(false);
    const failed = fakePrl({ snapshotState: 'stopped' });
    const setFails: PrlRun = (args, ms) => args[0] === 'set' ? { status: 1, stdout: '' } : failed.run(args, ms);
    const refused = await vmProbe(t, dir, setFails, 1000, { carrier });
    expect('error' in refused && refused.error).toBe('vm-configure');
    expect(failed.calls.some(c => c[0] === 'start')).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
