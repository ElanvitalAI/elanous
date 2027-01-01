// WIN-TEST-HOST-PARALLELS-REGISTER (P0 0.4.19 · 대표 12-18 «Windows 실기 기본 = Parallels · Azure 비용 절약»).
// 관측 = 가짜 prlctl 이 받은 명령 순서 · 원장 영수(arch) · runner 일지.
// 판단 근거 = 원장 호스트 태그(role:win-test ⊕ prl-vm ⊕ prl-snapshot ⊕ arch) · 정책 runner.prl — 호스트·VM 리터럴은 장면 안 가짜 값뿐.
// 수복과 인계 = 되돌림 실패·기준 스냅샷 없음 → 영수 없음 ⊕ OP 인계 · 바쁜 VM → vm-busy 대기(시도 횟수 안 씀).
import { strict as assert } from 'node:assert';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { loadReceiptIdentityPolicy, ownIdentity } from '../../../kit/receipt-identity/index.js';
import { appendLedger, type PrInfo } from '../../../land-graph/land-graph.js';
import { winStore } from '../../../land-graph/win-real-machine.js';
import { matchesRunnerBaseline, runMerged, runOnce, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { prlVmLock, prlVmLockScript, type CarrierSh } from '../../../land-graph/win-scenario-prlctl-transport.js';
import type { SimWorldScenario } from '../types.js';
import { fakeCarrierWith } from '../desktop/win-scenario-prlctl-transport.js';

const CARRIER = 'carrier-sim';
const VM = 'Windows 11 sim';   // ⑤ a name with spaces reaches prlctl as one quoted argument
const VM_UUID = '{AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE}';
const BASE = 'eln-base-sim';
const BASE_ID = '{11111111-1111-1111-1111-111111111111}';
const USER_SNAPSHOTS = ['{22222222-2222-2222-2222-222222222222}', '{33333333-3333-3333-3333-333333333333}',
  '{44444444-4444-4444-4444-444444444444}', '{55555555-5555-5555-5555-555555555555}'];

export async function exerciseParallels(root: string, carrierReady = false) {
  const repo = join(root, 'repository');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' }).trim();
  const put = (file: string, value: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    // ps1-encoding: not-ps1 seed Git repository fixture
    writeFileSync(join(repo, file), value);
  };
  git('init', '-q');
  put('src/ux-sim/simkit/run.ts', 'export {}');
  git('add', '.'); git('commit', '-qm', 'base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const file = 'src/platform/win-device.ts';
  put(file, 'export const device = true;');
  put('src/platform/win-device.test.ts', 'test');
  git('add', '.'); git('commit', '-qm', 'native');
  const head = git('rev-parse', 'HEAD');
  const mainSha = git('rev-parse', 'origin/main');
  const store = winStore(root, h => { const id = ownIdentity(gitAt(repo), h, loadReceiptIdentityPolicy()); return id.ok ? id.patchId : null; });
  let clock = Date.parse('2026-12-18T06:00:00Z');
  const open: PrInfo[] = [];
  const hold = (number: number, extra: Partial<PrInfo> = {}) => {
    const pr: PrInfo = { number, head, files: [file], title: 'native', author: 'OP', base: 'main', draft: false, state: 'OPEN', ...extra };
    open.unshift(pr);
    appendLedger(root, { pr: number, head, at: new Date(clock++).toISOString(), mode: 'live', event: 'decision',
      action: 'hold', why: 'win-real-machine-missing' });
    return pr;
  };
  const p = runnerPolicy();

  // ── fakes: the carrier's shared folder (scp/ssh) and prlctl (state machine + op log) ──
  const share = new Map<string, string>();
  const ops: string[] = [];
  const sshLog: string[] = [];
  let state = 'suspended';
  let stoppedBase = false, readiness = 0;
  let baseListed = true;
  let suspendBreaks = false;
  let busyDuringRun: boolean | null = null;
  let testFails = false;
  let homeShared = false;   // the carrier's home visible in the guest (Parallels «Share Mac: Home»)
  // The carrier-side lock script runs for real in a private HOME (the carrier's ssh login home in the sim).
  const carrierHome = join(root, 'carrier-home');
  mkdirSync(carrierHome, { recursive: true });
  let carrierPath = process.env.PATH ?? '';   // swapped for a PATH whose `find` fails (r1f · errors are never hidden)
  const carrier: CarrierSh = cmd => {
    const r = spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env: { NODE_ENV: 'test' as const, PATH: carrierPath, HOME: carrierHome } });
    return { status: r.status, stdout: r.stdout ?? '' };
  };
  const adaptiveCarrier = fakeCarrierWith(() => ({ status: 0, stdout: 'System-wide memory free percentage: 85%' }));
  const lockOpts = () => ({ run: prl(CARRIER), sh: carrier, dir: p.prl.lock_dir, ttlSec: p.prl.lock_ttl_sec });
  const remote = (cmd: 'ssh' | 'scp', argv: string[]) => {
    if (cmd === 'scp') {
      assert(argv.at(-1)!.startsWith(CARRIER + ':' + p.prl.host_share + '/'), 'files go to the carrier share only');
      for (const f of argv.slice(2, -1)) share.set(basename(f), readFileSync(f, 'utf8'));
    } else {
      assert.equal(argv[2], CARRIER);
      if (argv.length === 4) {
        const command = argv[3]!;
        return command.startsWith('# ELANOUS_ADAPTIVE_') || command.includes('memory_pressure')
          ? adaptiveCarrier(command) : carrier(command);
      }
      sshLog.push(argv.slice(3).join(' '));
      assert(['mkdir', 'rm'].includes(argv[3]!), 'ssh to a carrier is only the share folder');
    }
    return { status: 0, stdout: '' };
  };
  function prl(name: string) { return (args: string[]) => {
    assert.equal(name, CARRIER);
    const verb = args[0];
    if (verb === 'list' && args.includes('-a') && args.includes('-j'))
      return { status: 0, stdout: JSON.stringify([{ status: state }]) };
    if (verb === 'list' && args.includes('-i') && args.includes('-j'))
      return { status: 0, stdout: JSON.stringify([{ Hardware: { memory: { size: '16384Mb' }, cpu: { cpus: 6 } } }]) };
    if (verb === 'set') return { status: state === 'stopped' ? 0 : 1, stdout: '' };
    const vm = verb === 'list' ? args[2] : args[1];   // list -i <vm>
    assert(vm === VM || vm === VM_UUID);
    if (verb === 'list') return { status: 0, stdout: `ID: ${VM_UUID}\nName: ${VM}\n` };
    assert(!['snapshot', 'snapshot-delete', 'delete', 'clone'].includes(verb!), 'never creates or deletes a snapshot');
    if (verb === 'snapshot-list') {
      const list: Record<string, { name: string }> = Object.fromEntries(USER_SNAPSHOTS.map((id, i) => [id, { name: 'user ' + i }]));
      if (baseListed) list[BASE_ID] = { name: BASE };
      return { status: 0, stdout: JSON.stringify(list) };
    }
    if (verb === 'status') return { status: 0, stdout: `VM ${VM} exist ${state}` };
    if (verb === 'snapshot-switch') {
      assert.equal(args[3], BASE_ID, 'only the base snapshot is ever switched to');
      ops.push('switch'); state = stoppedBase ? 'stopped' : 'running'; return { status: 0, stdout: '' };
    }
    if (verb === 'suspend') { ops.push('suspend'); if (!suspendBreaks) state = 'suspended'; return { status: 0, stdout: '' }; }
    if (verb === 'start') { ops.push('start'); state = 'running'; return { status: 0, stdout: '' }; }
    if (verb === 'resume' && state === 'stopped') return { status: 1, stdout: 'Cannot resume stopped VM' };
    if (verb === 'resume') { ops.push('resume'); state = 'running'; return { status: 0, stdout: '' }; }
    if (verb === 'exec') {
      assert.equal(state, 'running', 'guest commands only run between resume and the closing revert');
      if (args.at(-1) === 'exit 0' && stoppedBase && readiness++ === 0) return { status: 1, stdout: 'Unable to open new session' };
      if (args.includes('-Command')) return { status: 0, stdout: '' };   // guest ready
      assert(args.includes(p.prl.pwsh) && args.at(-2) === '-File');
      const path = args.at(-1)!;
      assert(path.startsWith(p.prl.guest_share + '\\'));
      const body = share.get(path.split('\\').at(-1)!)!;
      assert(body !== undefined, 'step file crossed the share first');
      assert(!/secret|password|token/i.test(body), 'no secret enters the guest');
      if (body.includes('.runner-sha')) {
        ops.push('exec:probe');
        assert(p.prl.deny_guest_paths.every(g => body.includes(`Test-Path -LiteralPath '${g}'`)), 'probe checks the home share first');
        return { status: 0, stdout: homeShared ? 'home_share' : '' };
      }
      if (body.includes('Copy-Item')) { ops.push('exec:copy'); return { status: 0, stdout: '' }; }
      if (body.includes('run.ps1')) {
        ops.push('exec:test');
        const second = prlVmLock({ vm: VM_UUID }, lockOpts());   // a second supervisor names the VM by UUID — same key
        busyDuringRun = 'reason' in second && second.reason === 'vm-busy';   // a second supervisor (scenario/fanout) asks now
        if (testFails) return { status: 0, stdout: JSON.stringify({ byFile: { 'src/platform/win-device.test.ts': 2 }, pass: 1, fail: 1, green: 0, red: 0,
          failures: ['["test","src/platform/win-device.test.ts","grp","guest state"]'] }) };
        return { status: 0, stdout: JSON.stringify({ byFile: { 'src/platform/win-device.test.ts': 2 }, pass: 2, fail: 0, green: 0, red: 0 }) };
      }
      ops.push('exec:other'); return { status: 0, stdout: '' };
    }
    return { status: 1, stdout: '' };
  }; }
  const hosts = [{ host: CARRIER, tags: ['os:macos', 'arch:arm64', 'role:win-test', `${p.prl.vm_tag}:${VM}`, `${p.prl.snapshot_tag}:${BASE}`],
    roles: [], hq: false, paid: false, paidApproved: false, health: 'healthy' as const }];
  const args = { root, repo, store, open: () => open, now: () => clock, hosts: () => hosts, remote, prl };
  const reset = () => { ops.length = 0; sshLog.length = 0; share.clear(); };

  // E2 · x64-sensitive row: never runs on the arm64 VM nor on a host of unknown arch — waits for a confirmed x86_64 host
  // (no attempt, no hand-off: the next tick asks again).
  hold(201, { labels: p.prl.x64_sensitive.labels.slice(0, 1) });
  const unknownArch = { ...hosts[0]!, host: 'win-unknown-arch', tags: ['os:windows', 'role:win-test'] };
  const x64 = await runOnce({ ...args, pr: 201, hosts: () => [...hosts, unknownArch] });
  assert.equal(x64.reason, 'x64-wait');
  assert.deepEqual(ops, []);
  assert.equal(store.show(201).length, 0);
  assert(!existsSync(runnerJournal(root)) || !readFileSync(runnerJournal(root), 'utf8').includes('"pr":201'));

  // Missing base snapshot: refused, never created · OP hand-off.
  hold(202);
  baseListed = false;
  const missing = await runOnce({ ...args, pr: 202 });
  assert.equal(missing.reason, 'prl-base-snapshot-missing');
  assert('handoff' in missing && missing.handoff);
  assert.deepEqual(ops, []);
  baseListed = true;

  // C2 · the VM is busy (another supervisor holds it): wait, no attempt spent, snapshots untouched.
  const pass = hold(203);
  const other = prlVmLock({ vm: VM }, lockOpts());
  assert('unlock' in other);
  const busy = await runOnce({ ...args, pr: 203 });
  other.unlock();
  assert.equal(busy.reason, 'vm-busy');
  assert.deepEqual(ops, []);
  assert(!readFileSync(runnerJournal(root), 'utf8').includes('"pr":203'));

  // C1 · revert → resume → tests → revert → suspended · receipt carries arch arm64 · concurrent request waits.
  reset();
  const ok = await runOnce({ ...args, pr: 203 });
  assert.equal(ok.reason, 'pass', JSON.stringify(ok));
  assert.deepEqual(ops, ['switch', 'suspend', 'resume', 'exec:probe', 'exec:copy', 'exec:test', 'switch', 'suspend']);
  assert.equal(state, 'suspended');
  assert.equal(busyDuringRun, true);
  assert.equal(store.decide(pass), 'receipt-pass');
  assert.equal((store.show(203)[0] as { arch?: string } | undefined)?.arch, 'arm64');
  assert(sshLog.some(l => l.startsWith('mkdir')) && sshLog.at(-1)!.startsWith('rm -rf -- ' + p.prl.host_share + '/'), 'carrier share cleaned');
  assert(![...share].some(([name, body]) => name.startsWith('step-') && body.includes('Remove-Item')), 'no guest cleanup after the revert');
  assert(share.has('main.tar') && share.has('source.tar') && share.has('run.ps1'));
  assert(readFileSync(runnerJournal(root), 'utf8').includes('"arch":"arm64"'));
  const unlocked = prlVmLock({ vm: VM }, lockOpts());
  assert('unlock' in unlocked, 'lock released after the run'); unlocked.unlock();
  // the x64 row 201 still waits; it never blocked 202/203 behind it
  assert.equal(store.show(201).length, 0);

  // OP 12-18 · only the dedicated share: a guest that sees the carrier's home is refused (no copy · no test · VM reverted).
  assert(!p.prl.deny_guest_paths.some(g => p.prl.guest_share.toLowerCase().startsWith(g.toLowerCase() + '\\')), 'dedicated share is not under Home');
  reset();
  hold(205);
  homeShared = true;
  const exposed = await runOnce({ ...args, pr: 205 });
  homeShared = false;
  assert.equal(exposed.reason, 'host-not-prepared:home_share');
  assert.deepEqual(ops, ['switch', 'suspend', 'resume', 'exec:probe', 'switch', 'suspend']);
  assert.equal(store.show(205).length, 0);

  // C2 · two separate processes race for the carrier lock at the same moment: exactly one wins (mkdir is the only atomic step).
  const raceId = VM_UUID.slice(1, -1).toLowerCase();
  const race = await Promise.all(['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'].map(tok =>
    new Promise<string>((done, fail) => {
      const c = spawn('sh', ['-c', prlVmLockScript(p.prl.lock_dir, raceId, tok, p.prl.lock_ttl_sec)], { env: { NODE_ENV: 'test' as const, PATH: process.env.PATH, HOME: carrierHome } });
      let out = ''; c.stdout.on('data', d => { out += d; }); c.on('error', fail); c.on('close', () => done(out.trim()));
    })));
  assert.deepEqual([...race].sort(), ['busy', 'got']);
  // a stale lock is reported, never reclaimed (fail-closed): the runner journals prl-lock-stale and leaves the VM alone
  reset();
  hold(206);
  const staleDir = join(carrierHome, p.prl.lock_dir, raceId);
  utimesSync(staleDir, new Date(Date.now() - 3 * p.prl.lock_ttl_sec * 1000), new Date(Date.now() - 3 * p.prl.lock_ttl_sec * 1000));
  const stale = await runOnce({ ...args, pr: 206 });
  assert.equal(stale.reason, 'prl-lock-stale');
  assert.deepEqual(ops, []);
  assert(existsSync(staleDir));
  rmSync(staleDir, { recursive: true });   // OP's hand step

  // r1f ① · a lock whose age cannot be read (the carrier's `find` fails) is «unreadable»: a journaled failure now, never a silent wait.
  const fakeBin = join(root, 'fake-bin');
  mkdirSync(fakeBin, { recursive: true });
  // ps1-encoding: not-ps1 fixture POSIX find executable
  writeFileSync(join(fakeBin, 'find'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const held = prlVmLock({ vm: VM }, lockOpts());
  assert('unlock' in held);
  reset();
  hold(207);
  carrierPath = fakeBin + ':' + (process.env.PATH ?? '');
  const unreadable = await runOnce({ ...args, pr: 207 });
  carrierPath = process.env.PATH ?? '';
  held.unlock();
  assert.equal(unreadable.reason, 'prl-lock-unreadable');
  assert.deepEqual(ops, []);
  assert(readFileSync(runnerJournal(root), 'utf8').includes('"pr":207,'), 'journaled (attempt counted → OP hand-off), not a silent wait');

  // r1f ② · a RED on the Parallels guest is a single measurement: no merge-base run on the same guest, no pair, never a baseline carry.
  reset();
  hold(208);
  testFails = true;
  const red = await runOnce({ ...args, pr: 208 });
  testFails = false;
  assert.equal(red.reason, 'fail');
  assert.equal(ops.filter(o => o === 'exec:test').length, 1, 'the merge-base is never measured on the un-reverted guest');
  assert(!('pair' in red) || !(red as { pair?: unknown }).pair);
  assert.equal((red as { machine?: string }).machine, 'prl');
  assert.equal(matchesRunnerBaseline(root, 208, head, git('rev-parse', 'origin/main')), false);

  // E1 · the VM does not reach suspended: no PASS receipt · OP hand-off with the state.
  reset();
  hold(204);
  suspendBreaks = true;
  const broken = await runOnce({ ...args, pr: 204 });
  assert.equal(broken.reason, 'prl-restore');
  assert('handoff' in broken && broken.handoff);
  assert.equal(store.show(204).length, 0);
  assert(existsSync(runnerJournal(root)));
  suspendBreaks = false;
  if (carrierReady) {
    stoppedBase = true; state = 'suspended'; hosts[0]!.hq = true; reset();
    const merged = { ...pass, number: 209, state: 'MERGED' as const };
    const measured = await runMerged(args, [merged]);
    assert.equal(measured[0]!.reason, 'pass');
    assert.equal(readiness, 1 + p.prl.ready_settle, 'readiness settles before scripts');
    assert.deepEqual(ops, ['switch', 'start', 'exec:probe', 'exec:copy', 'exec:test', 'switch']);
    assert.equal(state, 'stopped');
    assert.equal(store.decide(merged), 'receipt-pass');
    testFails = true;
    assert.equal((await runMerged(args, [merged]))[0]!.reason, 'fail');
    assert.equal(store.decide(merged), 'receipt-fail', 'post-land recheck replaces old PASS');
    await assert.rejects(() => runMerged(args, [pass]), /merged/);
  }
  return { x64: x64.reason, missing: missing.reason, busy: busy.reason, pass: ok.reason, exposed: exposed.reason, stale: stale.reason,
    unreadable: unreadable.reason, red: red.reason, restore: broken.reason };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WIN-TEST-HOST-PARALLELS-REGISTER',
  title: 'Windows receipt runner uses a ledger Parallels VM carrier: revert → test → revert → suspend · one run per VM',
  async run(ctx) {
    ctx.recorder.event('land.win-receipt-prl', await exerciseParallels(ctx.universeRoot));
    return { ok: true };
  },
}];
