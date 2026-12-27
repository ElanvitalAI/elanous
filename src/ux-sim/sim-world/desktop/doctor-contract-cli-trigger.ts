// DOCTOR-CONTRACT-CLI-TRIGGER — test universe: a CLI-only Windows installation (no desktop setup kit) is upgraded; the REAL doors
// decide whether to start `elanous doctor --upgrade --json`, and the REAL CLI entry takes the shared lock. #47812 r1 must ②: the doors
// are reached through the REAL entrypoints — the daemon start `runNexus` (focused boot test src/nexus/doctor-contract-kick-boot.test.ts,
// run as a child by row 1a) and the update entry `runUpdateForInstallation` (checkout and release routes · row 3) — observed at the
// spawn boundary. Spawns are recorded, never real; nothing is written outside ctx.universeRoot (the boot test uses its own temp dir).
// No shadow mode.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import {
  DOCTOR_UPGRADE_ARGS, DoctorContractLockUnavailable, doctorContractLockEndpoint, findFlock, flockRefusal, kickDoctorUpgrade, libcCandidates,
  osOpenLibc, pipeRefusal, takeDoctorContractLock, type FlockLib, type LockRefusal, type OpenLibc, type PipeListen,
} from '../../../cli/doctor-contract-kick.js';
import { doctorContractRev, loadDoctorContract, readDoctorContractState, writeDoctorContractState, type DoctorContract } from '../../../cli/doctor-contract.js';
import { parse } from 'yaml';
import { runUpdateForInstallation, type DoctorUpgradeHook } from '../../../cli/self-update.js';
import type { OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import type { SimWorldScenario } from '../types.js';

const contract = loadDoctorContract();
const upToDate = () => {
  const items = Object.fromEntries(contract.items.filter(i => i.platforms.includes('win32'))
    .map(i => [i.id, { rev: i.rev, status: 'ok' as const, at: '2026-12-19T06:00:00Z', via: 'repaired' as const }]));
  return { contractRev: doctorContractRev(contract, 'win32'), items, attempts: {}, shown: {} };
};

function door(root: string) {
  const configDir = join(root, 'config');
  mkdirSync(configDir, { recursive: true });
  const spawned: (readonly string[])[] = [];
  return { configDir, spawned, deps: (fail = false) => ({ configDir, platform: 'win32' as const, live: true,
    spawnDetached: async (args: readonly string[]) => { if (fail) throw new Error('ENOENT: sim'); spawned.push(args); } }) };
}

const CLI = JSON.stringify(join(import.meta.dir, '../../../cli/doctor-cli.ts'));
const TAKER = `import { takeDoctorContractLock } from ${JSON.stringify(join(import.meta.dir, '../../../cli/doctor-contract-kick.ts'))};
import { registerDoctorCommand } from ${CLI};
import { Command } from ${JSON.stringify(import.meta.resolve('commander'))};
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [dir, mode, go] = process.argv.slice(2);
if (go) while (Date.now() < Number(go)) {}
if (mode === 'upgrade') {
  // the REAL «elanous doctor --upgrade --json» in its own process: pwsh-runtime missing until the repair line runs once
  const okFile = join(dir, '..', 'runtime-ok');
  const probe = { platform: 'win32', env: {}, home: 'C:\\\\Users\\\\elan', exists: () => false, run: () => null,
    pwshRuntime: () => ({ status: existsSync(okFile) ? 'ok' : 'missing', version: '7.6.11', arch: 'x64' }) };
  const run = () => { appendFileSync(join(dir, '..', 'repairs.log'), process.pid + '\\n'); const t = Date.now() + 300; while (Date.now() < t) {} writeFileSync(okFile, 'ok'); return { code: 0, output: 'ok' }; };
  const out = [];
  const program = new Command().exitOverride();
  registerDoctorCommand(program, { out: { log: async (v) => { out.push(v); } }, err: { error: (v) => { out.push(v); } }, setExitCode: () => undefined,
    onboardingDeps: probe, onboardingFixRunner: run, doctorContractDir: dir });
  await program.parseAsync(['node', 'eln', 'doctor', '--upgrade', '--json']);
  const r = JSON.parse(out.join('\\n'));
  console.log(r.busy ? 'busy' : r.outcomes?.some(o => o.via === 'repaired') ? 'repaired' : 'up-to-date');
  process.exit(0);
}
const l = await takeDoctorContractLock(dir);
console.log(l ? 'won' : 'busy');
if (mode === 'hold' && l) setInterval(() => undefined, 60_000); // 출처: #47783 — 붙잡은 채 살아 있는 자식(장면이 kill)
else { while (!existsSync(join(dir, '..', 'release'))) await new Promise(r => setTimeout(r, 20)); await l?.release(); } // 출처: #47783 — 모든 경합자가 시도를 마칠 때까지 쥐고 있기(장면이 release 파일로 놓아 줌)
`;
/** A separate process that takes the lock: `race` holds it briefly · `hold` keeps it until killed. */
function takerProcess(configDir: string, mode: 'race' | 'hold' | 'upgrade', go?: number) {
  const script = join(configDir, '..', 'taker.ts');
  writeFileSync(script, TAKER);
  const child = spawn(process.execPath, [script, configDir, mode, ...(go ? [String(go)] : [])], { stdio: ['ignore', 'pipe', 'inherit'] });
  const first = new Promise<string>((res) => { let out = ''; child.stdout!.on('data', (b: Buffer) => { out += String(b); if (out.includes('\n')) res(out.trim()); }); child.on('close', () => res(out.trim() || 'none')); });
  const closed = new Promise<void>((res) => { child.on('close', () => res()); });
  return { child, first, closed };
}

async function cliUpgrade(configDir: string, newer?: DoctorContract, args: readonly string[] = DOCTOR_UPGRADE_ARGS, flock?: () => Promise<FlockLib>,
  pipe?: { platform: NodeJS.Platform; listen: PipeListen }): Promise<{ code: number; out: string }> {
  const out: string[] = [];
  let code = 0;
  const probe = { platform: 'win32', env: {}, home: 'C:\\Users\\elan', exists: () => false, run: () => null,
    pwshRuntime: () => ({ status: 'ok', version: '7.6.11', arch: 'x64' }) } as unknown as OnboardingDeps;
  const program = new Command().exitOverride();
  registerDoctorCommand(program, { out: { log: async (v: string) => { out.push(v); } }, err: { error: (v: string) => { out.push(v); } },
    setExitCode: (c: number) => { code = c; }, onboardingDeps: probe, onboardingFixRunner: () => ({ code: 1, output: 'not expected' }),
    doctorContractDir: configDir, ...(newer ? { doctorContract: newer } : {}), ...(flock ? { doctorContractFlock: flock } : {}), ...(pipe ? { doctorContractPipe: pipe } : {}) } as never);
  await program.parseAsync(['node', 'eln', ...args]);
  return { code, out: out.join('\n') };
}


/** The REAL `elanous update` entry over a checkout install (dev route → runSelfUpdate). The fake installer writes the new version. */
async function updateViaCheckout(root: string, hook: DoctorUpgradeHook, fail = false) {
  const checkout = join(root, 'checkout');
  const installRoot = join(root, 'install');
  mkdirSync(join(checkout, 'scripts'), { recursive: true });
  mkdirSync(join(installRoot, 'versions', '0.4.18', 'node_modules', 'elanous', 'bin'), { recursive: true });
  mkdirSync(join(installRoot, 'bin'), { recursive: true });
  writeFileSync(join(installRoot, 'bin', 'elanous'), '#!/bin/sh\n');
  writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'elanous', version: '0.4.19' }));
  writeFileSync(join(checkout, 'scripts', 'install.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const git = (...a: string[]) => execFileSync('git', a, { cwd: checkout, encoding: 'utf8' });
  git('init', '-q'); git('config', 'user.email', 'sim@example.test'); git('config', 'user.name', 'Sim'); git('add', '.'); git('commit', '-q', '-m', 'init');
  const sha = git('rev-parse', 'HEAD').trim();
  symlinkSync('versions/0.4.18', join(installRoot, 'current'));
  writeFileSync(join(installRoot, 'install.json'), JSON.stringify({ version: '0.4.18', commit: '0'.repeat(40), versionDir: 'versions/0.4.18', channel: 'dev' }));
  const next = `0.4.19-dev.${sha.slice(0, 12)}`;
  const run = () => {
    if (fail) return { status: 1, stderr: 'sim install failure', stdout: '' };
    mkdirSync(join(installRoot, 'versions', next, 'node_modules', 'elanous', 'bin'), { recursive: true });
    writeFileSync(join(installRoot, 'versions', next, 'node_modules', 'elanous', 'bin', 'elanous.mjs'), '// next\n');
    mkdirSync(join(installRoot, 'versions', next, 'node_modules', 'elanous', 'apps', 'pwa', 'out'), { recursive: true });
    writeFileSync(join(installRoot, 'versions', next, 'node_modules', 'elanous', 'apps', 'pwa', 'out', 'index.html'), '<html>next</html>');
    writeFileSync(join(installRoot, 'install.json'), JSON.stringify({ version: '0.4.19', commit: sha, versionDir: `versions/${next}`, channel: 'dev' }));
    rmSync(join(installRoot, 'current'), { force: true });
    symlinkSync(`versions/${next}`, join(installRoot, 'current'));
    return { status: 0, stderr: '', stdout: 'installed' };
  };
  const res = await runUpdateForInstallation({ from: checkout, dev: true, skipPwaBuild: true, json: true },
    { checkout: { installRoot, out: { log: () => {}, error: () => {} }, notice: () => {}, kickDocsIndex: () => {}, run, doctorUpgradeHook: hook } });
  return { res, prefix: installRoot };
}

/** The REAL `elanous update` entry over a release install (install.json source = release URL → runReleaseUpdate). */
async function updateViaRelease(root: string, hook: DoctorUpgradeHook) {
  const prefix = join(root, 'release');
  const cliRoot = join(prefix, 'versions', '0.4.18', 'node_modules', 'elanous');
  mkdirSync(cliRoot, { recursive: true });
  mkdirSync(join(prefix, 'bin'), { recursive: true });
  writeFileSync(join(prefix, 'bin', 'elanous'), '#!/bin/sh\n');
  writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.4.18', source: 'https://github.com/ElanvitalAI/elanous/releases' }));
  const res = await runUpdateForInstallation({ json: true }, { cliRoot, release: {
    packageRoot: cliRoot, verifyRestart: async () => ({ ok: false }), fetchInstaller: async () => 'echo sim installer', wait: async () => {},
    run: (command) => { if (command === 'bash') writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.4.19', source: 'https://github.com/ElanvitalAI/elanous/releases' })); return { status: 0, stderr: '' }; },
    os: 'darwin', uid: 501, out: { log: () => {}, error: () => {} }, kickDocsIndex: () => {}, doctorUpgradeHook: hook } });
  return { res, prefix };
}

const FOCUSED_BOOT_TEST = join(import.meta.dir, '../../../nexus/doctor-contract-kick-boot.test.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-CONTRACT-CLI-TRIGGER',
  title: 'a CLI-only installation carries out the doctor contract difference from the daemon start and right after elanous update (detached · once)',
  async run(ctx) {
    // 1) daemon start on a 0.4.18 installation (no record) → one detached `doctor --upgrade --json`; up to date → none.
    {
      const d = door(join(ctx.universeRoot, 'daemon'));
      const first = await kickDoctorUpgrade('daemon-start', d.deps());
      assert.equal(first.kicked, true);
      assert.ok(first.pending.includes('pwsh-runtime'));
      assert.deepEqual(d.spawned, [DOCTOR_UPGRADE_ARGS]);
      writeDoctorContractState(join(d.configDir, 'doctor-contract.state.json'), upToDate());
      const second = await kickDoctorUpgrade('daemon-start', d.deps());
      assert.equal(second.kicked, false);
      assert.equal(second.reason, 'up to date');
      assert.equal(d.spawned.length, 1, 'nothing pending = no child');
      ctx.recorder.event('doctor.contract.kick.daemon', { first: 'kicked', second: 'up to date' });
    }

    // 1a) #47812 r1 must ②a: the REAL daemon start — `runNexus` boots and its own wiring starts the child through the spawn boundary.
    //     The full Nexus boot runs as its own focused bun test (kept out of this sim process); cutting the kick in runNexus = RED here.
    {
      const r = spawnSync(process.execPath, ['test', FOCUSED_BOOT_TEST], { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } });
      const tail = `${r.stdout}${r.stderr}`;
      assert.equal(r.status, 0, `runNexus boot kicked doctor --upgrade (${tail.slice(-600)})`);
      assert.match(tail, /\b1 pass\b/);
      assert.match(tail, /\b0 fail\b/);
      ctx.recorder.event('doctor.contract.kick.runNexus', { boot: 'real runNexus', child: [...DOCTOR_UPGRADE_ARGS] });
    }

    // 2) a spawn that cannot start never throws (the daemon boot and the update keep going); a test universe without `live` never spawns.
    {
      const d = door(join(ctx.universeRoot, 'spawn-fail'));
      const r = await kickDoctorUpgrade('daemon-start', d.deps(true));
      assert.equal(r.kicked, false);
      assert.match(r.reason, /^kick failed: ENOENT/);
      const guarded = await kickDoctorUpgrade('daemon-start', { configDir: d.configDir, platform: 'win32', env: { NODE_ENV: 'test' },
        spawnDetached: async () => { throw new Error('must not spawn'); } });
      assert.equal(guarded.reason, 'test guard: no live spawn');
      ctx.recorder.event('doctor.contract.kick.safe', { spawnFail: 'no throw', testGuard: true });
    }

    // 3) after `elanous update` (#47812 r1 must ②b): the REAL update entry, checkout and release routes, observed at the spawn
    //    boundary inside the post-install hook — only a successful install starts `<prefix>/bin/elanous doctor --upgrade --json`;
    //    a failed update does not; a spawn that cannot start is swallowed (the update result is unchanged).
    {
      const seen: { route: string; command: string; args: string[] }[] = [];
      const hook = (route: string, root: string, fail = false): DoctorUpgradeHook => ({ configDir: join(root, 'config'), live: true,
        spawn: async (command, args) => { if (fail) throw new Error('ENOENT: sim'); seen.push({ route, command, args }); } });
      const base = join(ctx.universeRoot, 'update');
      const ok = await updateViaCheckout(join(base, 'checkout-ok'), hook('checkout', join(base, 'checkout-ok')));
      assert.equal(ok.res.exitCode, 0, `checkout update installed (${ok.res.reason})`);
      const bad = await updateViaCheckout(join(base, 'checkout-fail'), hook('checkout-fail', join(base, 'checkout-fail')), true);
      assert.notEqual(bad.res.exitCode, 0, 'the failed install is a failed update');
      const rel = await updateViaRelease(join(base, 'release-ok'), hook('release', join(base, 'release-ok')));
      assert.equal(rel.res.exitCode, 0, `release update installed (${rel.res.reason})`);
      const swallowed = await updateViaRelease(join(base, 'release-spawn-fail'), hook('release-spawn-fail', join(base, 'release-spawn-fail'), true));
      assert.equal(swallowed.res.exitCode, 0, 'a spawn that cannot start never fails the update');
      assert.deepEqual(seen, [
        { route: 'checkout', command: join(ok.prefix, 'bin', 'elanous'), args: [...DOCTOR_UPGRADE_ARGS] },
        { route: 'release', command: join(rel.prefix, 'bin', 'elanous'), args: [...DOCTOR_UPGRADE_ARGS] },
      ], 'one child per successful update route · none for the failed one');
      ctx.recorder.event('doctor.contract.kick.after-update', { checkout: 1, release: 1, failed: 0, spawnFail: 'swallowed' });
    }

    // 3b) r1 must ② (r1b): through the REAL update entry and its post-install hook. The installing process is the OLD release — its contract says «up to
    //     date» — while the NEW release moved the rev. The hook starts `<prefix>/bin/elanous doctor --upgrade --json` anyway, and that
    //     child (the new release's CLI entry with the new release's contract) finds pwsh-runtime pending and carries it out.
    {
      const d = door(join(ctx.universeRoot, 'old-to-new'));
      const statePath = join(d.configDir, 'doctor-contract.state.json');
      writeDoctorContractState(statePath, upToDate());
      const raw = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/win-pwsh-runtime.lock.yaml'), 'utf8'));
      const newer = loadDoctorContract(undefined, { locks: { 'graphs/policies/win-pwsh-runtime.lock.yaml': { ...raw, version: `${raw.version}-next` } } });
      const oldView = await kickDoctorUpgrade('after-update', { ...d.deps(), contract });
      assert.equal(oldView.kicked, false, 'old rule: a pre-check with the old release\'s contract hides the new rev (the bug)');
      const children: { command: string; args: string[]; result: { pending: string[]; complete: boolean } }[] = [];
      const { prefix } = await updateViaRelease(join(ctx.universeRoot, 'old-to-new-install'), {
        configDir: d.configDir, live: true,
        // the detached child = the NEW release's `elanous` entry: its own CLI with its own (newer) contract
        spawn: async (command, args) => {
          const r = await cliUpgrade(d.configDir, newer, args);
          children.push({ command, args, result: JSON.parse(r.out) });
        },
      });
      assert.equal(children.length, 1, 'the real hook started one child');
      assert.equal(children[0]!.command, join(prefix, 'bin', 'elanous'), 'the NEW release\'s entry');
      assert.deepEqual(children[0]!.args, [...DOCTOR_UPGRADE_ARGS]);
      assert.deepEqual(children[0]!.result.pending, ['pwsh-runtime'], 'the new release\'s child sees the moved rev');
      assert.equal(children[0]!.result.complete, true);
      ctx.recorder.event('doctor.contract.kick.new-release-decides', { oldView: 'up to date', child: children[0]!.result.pending });
      // A separate update reaches the real CLI child when its OS lock is unavailable.
      // The update still succeeds, but the child must not record an unprotected pass.
      {
        const lockless = door(join(ctx.universeRoot, 'update-lock-unavailable'));
        const statePath = join(lockless.configDir, 'doctor-contract.state.json');
        const ledgerPath = join(lockless.configDir, 'doctor-contract.attempts.jsonl');
        const children: { command: string; args: string[]; code: number; out: string }[] = [];
        const noLibc = async (): Promise<FlockLib> => { throw new Error('simulated libc unavailable'); };
        const { res, prefix } = await updateViaRelease(join(ctx.universeRoot, 'update-lock-unavailable-install'), {
          configDir: lockless.configDir, live: true,
          spawn: async (command, args) => {
            const child = await cliUpgrade(lockless.configDir, undefined, args, noLibc, {
              platform: 'linux', listen: () => {},
            });
            children.push({ command, args, ...child });
          },
        });
        assert.equal(res.exitCode, 0, `expected update rc 0 with an unavailable child lock; observed ${res.exitCode}`);
        assert.equal(children.length, 1, `expected one update child; observed ${children.length}`);
        assert.equal(children[0]!.command, join(prefix, 'bin', 'elanous'));
        assert.deepEqual(children[0]!.args, ['doctor', '--upgrade', '--json']);
        assert.equal(children[0]!.code, 0, `expected child rc 0; observed ${children[0]!.code}`);
        const body = JSON.parse(children[0]!.out);
        assert.equal(body.unavailable, 'lock', `expected lock unavailable; observed ${children[0]!.out}`);
        assert.equal(existsSync(statePath), false, 'expected no shared state write without the lock');
        const rows = readFileSync(ledgerPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert.deepEqual(rows.map(row => row.status), ['lock-unavailable'], 'expected one unavailable attempt');
        ctx.recorder.event('doctor.contract.update.lock-unavailable', { updateRc: res.exitCode, child: body.unavailable });
      }
    }

    // 4) two doors at once: while one child holds the lock the other ends as busy and changes nothing.
    {
      const d = door(join(ctx.universeRoot, 'lock'));
      const held = await takeDoctorContractLock(d.configDir);
      assert.ok(held);
      assert.equal(await takeDoctorContractLock(d.configDir), null, 'second taker is refused');
      const busy = await cliUpgrade(d.configDir);
      assert.equal(busy.code, 0);
      assert.deepEqual(JSON.parse(busy.out), { busy: true });
      assert.deepEqual(readDoctorContractState(join(d.configDir, 'doctor-contract.state.json')).items, {}, 'busy run wrote nothing');
      await held!.release();
      const ran = await cliUpgrade(d.configDir);
      assert.equal(JSON.parse(ran.out).complete, true, 'after release the run completes (runtime already ok)');
      ctx.recorder.event('doctor.contract.lock', { second: 'busy' });
    }

    // 4c) separate processes race for the lock — fresh, and right after a holder was killed. Exactly one wins each round.
    {
      // r1d: six separate processes run the REAL `doctor --upgrade` at once — the repair line runs exactly once.
      const u = door(join(ctx.universeRoot, 'race-upgrade'));
      const go = Date.now() + 1_500; // 출처: #47783 r1d — CLI 를 싣는 자식 6개가 모두 뜰 때까지 기다린 뒤 동시에 출발
      const runners = Array.from({ length: 6 }, () => takerProcess(u.configDir, 'upgrade', go));
      const said = await Promise.all(runners.map(t => t.first));
      await Promise.all(runners.map(t => t.closed));
      const repairs = existsSync(join(u.configDir, '..', 'repairs.log')) ? readFileSync(join(u.configDir, '..', 'repairs.log'), 'utf8').trim().split('\n') : [];
      assert.equal(repairs.length, 1, `exactly one upgrade ran the repair (${said.join(',')})`);
      assert.equal(said.filter(x => x === 'repaired').length, 1);
      const d = door(join(ctx.universeRoot, 'race'));
      const race = async (n: number) => {
        const go = Date.now() + 600; // 출처: #47783 r1 must ① — 자식 6개가 모두 뜰 때까지 기다린 뒤 동시에 출발
        rmSync(join(d.configDir, '..', 'release'), { force: true });
        const takers = Array.from({ length: n }, () => takerProcess(d.configDir, 'race', go));
        const firsts = await Promise.all(takers.map(t => t.first)); // every racer has tried while the winner still holds it
        writeFileSync(join(d.configDir, '..', 'release'), 'go');
        await Promise.all(takers.map(t => t.closed)); // every racer has released and exited before the next round
        return firsts;
      };
      const fresh = await race(6);
      assert.equal(fresh.filter(x => x === 'won').length, 1, `fresh race: one winner (${fresh.join(',')})`);
      const holder = takerProcess(d.configDir, 'hold');
      assert.equal(await holder.first, 'won');
      holder.child.kill('SIGKILL');
      await holder.closed;
      const afterCrash = await race(6);
      assert.equal(afterCrash.filter(x => x === 'won').length, 1, `after-crash race: one winner (${afterCrash.join(',')})`);
      assert.deepEqual(doctorContractLockEndpoint(u.configDir, 'darwin'), { kind: 'flock', path: join(u.configDir, 'doctor-contract.lock') }, 'POSIX: one fixed file');
      ctx.recorder.event('doctor.contract.lock.race', { processes: 6, fresh: 1, afterCrash: 1, upgradeRuns: repairs.length });
    }

    // 4b) r1 must ①③ (r1b): the lock is an OS-owned endpoint. A holder that keeps running keeps it — no age rule can expire a
    //     running upgrade; a holder that dies frees it at once — no stale lock, no takeover. A stranger on the first candidate is skipped.
    {
      const d = door(join(ctx.universeRoot, 'os-lock'));
      const holder = takerProcess(d.configDir, 'hold');
      assert.equal(await holder.first, 'won');
      assert.equal(await takeDoctorContractLock(d.configDir), null, 'a running holder keeps it (no expiry)');
      holder.child.kill('SIGKILL');
      await holder.closed;
      const after = await takeDoctorContractLock(d.configDir);
      assert.ok(after, 'the OS freed it the moment the holder died');
      await after!.release();
      const ep = doctorContractLockEndpoint(d.configDir, 'darwin');
      assert.equal(ep.kind, 'flock');
      const win = doctorContractLockEndpoint(d.configDir, 'win32');
      assert.equal(win.kind, 'pipe');
      assert.match((win as { path: string }).path, /^\\\\\.\\pipe\\elanous-doctor-contract-[0-9a-f]{16}$/);
      ctx.recorder.event('doctor.contract.lock.os', { running: 'kept', killed: 'freed', posix: 'flock one file', win32: 'one named pipe' });
    }

    // 4d) r1d/r1e: no C library can be loaded → `doctor --upgrade` ends honestly as «unavailable», rc 0, nothing passes.
    //     Without the lock it NEVER writes the shared state (a holder may be writing it) — the attempt goes to the append-only
    //     ledger. Order controlled: the holder's success is on disk first; the lock-less run must leave it byte-identical.
    {
      const d = door(join(ctx.universeRoot, 'no-libc'));
      const statePath = join(d.configDir, 'doctor-contract.state.json');
      const noLibc = async () => { throw new Error('dlopen libc.so.6: not found'); };
      // a) nothing passed yet: honest unavailable · no silent success · ledger row · tried again next time
      const r = await cliUpgrade(d.configDir, undefined, DOCTOR_UPGRADE_ARGS, noLibc);
      assert.equal(r.code, 0, 'rc 0 — the caller is never failed');
      const body = JSON.parse(r.out);
      assert.equal(body.unavailable, 'lock');
      assert.match(body.reason, /libc\.so\.6/);
      assert.equal(existsSync(statePath), false, 'no silent success: the shared state was not written');
      await cliUpgrade(d.configDir, undefined, DOCTOR_UPGRADE_ARGS, noLibc);
      const ledger = readFileSync(join(d.configDir, 'doctor-contract.attempts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
      assert.deepEqual(ledger.map(x => x.status), ['lock-unavailable', 'lock-unavailable'], 'one append-only ledger row per run');
      // b) the holder (lock taken) succeeds and writes the state; THEN a lock-less run happens — the success stays byte-identical
      const ok = await cliUpgrade(d.configDir);
      assert.equal(JSON.parse(ok.out).complete, true, 'once the lock can be had the pass runs');
      const before = readFileSync(statePath, 'utf8');
      await cliUpgrade(d.configDir, undefined, DOCTOR_UPGRADE_ARGS, noLibc);
      assert.equal(readFileSync(statePath, 'utf8'), before, 'a lock-less run never overwrites the holder\'s success');
      ctx.recorder.event('doctor.contract.lock.unavailable', { rc: 0, silentSuccess: 0, ledgerRows: 3, stateTouched: 0 });
    }

    // 4e) DOCTOR-CONTRACT-MUSL-FU: an Alpine (musl) machine has no libc.so.6 — the musl C library is found by name and the SAME
    //     one-file flock works: the pass runs once, a second taker is busy. A machine with no loadable C library at all says so
    //     honestly, naming every library it tried. (The musl library is played by this host's real C library under the musl name.)
    {
      const realFlock = (await osOpenLibc())(libcCandidates(process.platform === 'darwin' ? 'darwin' : 'linux', process.arch)[0]!);
      const tried: string[] = [];
      const alpine: OpenLibc = name => { tried.push(name); if (/musl/.test(name)) return realFlock; throw new Error(`${name}: cannot open shared object file`); };
      const musl = async () => findFlock(libcCandidates('linux', 'x64'), alpine);
      const d = door(join(ctx.universeRoot, 'alpine'));
      const held = await takeDoctorContractLock(d.configDir, 'linux', musl);
      assert.ok(held, 'musl: the lock is taken');
      assert.deepEqual(tried.slice(0, 2), ['libc.so.6', 'libc.musl-x86_64.so.1'], 'glibc first, then the musl library');
      assert.equal(await takeDoctorContractLock(d.configDir, 'linux', musl), null, 'musl: a second taker is busy');
      await held!.release();
      const ran = await cliUpgrade(d.configDir, undefined, DOCTOR_UPGRADE_ARGS, musl as never);
      assert.equal(JSON.parse(ran.out).complete, true, 'musl: the pass runs');
      const none: OpenLibc = name => { throw new Error(`${name}: not found`); };
      const bare = door(join(ctx.universeRoot, 'no-c-library'));
      const r = JSON.parse((await cliUpgrade(bare.configDir, undefined, DOCTOR_UPGRADE_ARGS, async () => findFlock(libcCandidates('linux', 'x64'), none))).out);
      assert.equal(r.unavailable, 'lock');
      for (const name of libcCandidates('linux', 'x64')) assert.ok(r.reason.includes(name), `the honest line names ${name}`);
      ctx.recorder.event('doctor.contract.lock.musl', { found: 'libc.musl-x86_64.so.1', busy: true, pass: 'complete', none: 'unavailable' });
    }

    // 4f) #47812 r1 must ①: only «held by another» is busy. POSIX flock errno EWOULDBLOCK/EAGAIN = busy (nothing written); every other
    //     failure — ENOLCK · EINVAL · EACCES · EBADF · the lock file cannot be opened — = honest unavailable · rc 0 · one append-only ledger
    //     row · the shared state byte-identical. win32: EADDRINUSE = busy · EACCES (and the rest) = unavailable. Errno numbers are this
    //     host's (darwin and Linux differ) — read through bun:ffi from the same C library findFlock picked. win32 runs the real CLI path
//     with the lock platform forced to win32 and the pipe listen boundary injected.
    {
      const E = osConstants.errno as Record<string, number>;
      const failing = (errno: number) => async (): Promise<FlockLib> => ({ flock: () => -1, errno: () => errno });
      const d = door(join(ctx.universeRoot, 'errno'));
      const statePath = join(d.configDir, 'doctor-contract.state.json');
      const ledgerPath = join(d.configDir, 'doctor-contract.attempts.jsonl');
      const rows = () => existsSync(ledgerPath) ? readFileSync(ledgerPath, 'utf8').trim().split('\n').length : 0;
      assert.equal(JSON.parse((await cliUpgrade(d.configDir)).out).complete, true, 'a holder succeeded first');
      const before = readFileSync(statePath, 'utf8');
      const seen: Record<string, string> = {};
      for (const name of ['EWOULDBLOCK', 'EAGAIN']) {
        assert.equal(await takeDoctorContractLock(d.configDir, process.platform, failing(E[name]!)), null, `${name} = busy`);
        const r = await cliUpgrade(d.configDir, undefined, DOCTOR_UPGRADE_ARGS, failing(E[name]!));
        assert.deepEqual([r.code, JSON.parse(r.out)], [0, { busy: true }], `${name}: busy · rc 0`);
        seen[name] = 'busy';
      }
      assert.equal(rows(), 0, 'busy writes no ledger row');
      for (const name of ['ENOLCK', 'EINVAL', 'EACCES', 'EBADF']) {
        await assert.rejects(takeDoctorContractLock(d.configDir, process.platform, failing(E[name]!)), DoctorContractLockUnavailable, `${name} = unavailable`);
        const n = rows();
        const r = await cliUpgrade(d.configDir, undefined, DOCTOR_UPGRADE_ARGS, failing(E[name]!));
        const body = JSON.parse(r.out);
        assert.equal(r.code, 0, `${name}: rc 0`);
        assert.equal(body.unavailable, 'lock', `${name}: unavailable, not busy`);
        assert.ok(body.reason.includes(name), `${name}: the honest line names the errno (${body.reason})`);
        assert.equal(rows(), n + 1, `${name}: one ledger row`);
        assert.equal(readFileSync(statePath, 'utf8'), before, `${name}: shared state byte-identical`);
        seen[name] = 'unavailable';
      }
      // the lock file itself cannot be opened (a directory sits at its path) — real open(2) failure, real flock library
      rmSync(join(d.configDir, 'doctor-contract.lock'), { force: true });
      mkdirSync(join(d.configDir, 'doctor-contract.lock'));
      const n = rows();
      const open = await cliUpgrade(d.configDir);
      assert.equal(open.code, 0);
      assert.equal(JSON.parse(open.out).unavailable, 'lock', 'lock-file open failure = unavailable');
      assert.match(JSON.parse(open.out).reason, /cannot be opened/);
      assert.equal(rows(), n + 1, 'lock-file open failure: one ledger row');
      assert.equal(readFileSync(statePath, 'utf8'), before, 'lock-file open failure: shared state byte-identical');
      seen.open = 'unavailable';
      // win32 through the REAL `doctor --upgrade` path (#47812 r1b): platform forced to win32, the pipe listen boundary emits the OS
      // error a real Windows listen would. EADDRINUSE = busy (no ledger row) · EACCES = unavailable · ledger +1 · state byte-identical.
      const pipeFails = (code: string) => ({ platform: 'win32' as const, listen: ((server, path) => {
        queueMicrotask(() => server.emit('error', Object.assign(new Error(`listen ${code} ${path}`), { code })));
      }) as PipeListen });
      {
        const n0 = rows();
        const inUse = await cliUpgrade(d.configDir, undefined, DOCTOR_UPGRADE_ARGS, undefined, pipeFails('EADDRINUSE'));
        assert.deepEqual([inUse.code, JSON.parse(inUse.out)], [0, { busy: true }], 'win32 EADDRINUSE: busy · rc 0');
        assert.equal(rows(), n0, 'win32 EADDRINUSE: no ledger row');
        const denied = await cliUpgrade(d.configDir, undefined, DOCTOR_UPGRADE_ARGS, undefined, pipeFails('EACCES'));
        const body = JSON.parse(denied.out);
        assert.equal(denied.code, 0, 'win32 EACCES: rc 0');
        assert.equal(body.unavailable, 'lock', 'win32 EACCES: unavailable, not busy');
        assert.match(body.reason, /EACCES/);
        assert.equal(rows(), n0 + 1, 'win32 EACCES: one ledger row');
        assert.equal(readFileSync(statePath, 'utf8'), before, 'win32 EACCES: shared state byte-identical');
        seen.win32EADDRINUSE = 'busy';
        seen.win32EACCES = 'unavailable';
      }
      // pure classification + detector: a mutant that calls every failure busy (or pipe EACCES busy) is caught by the same check
      const posixOk = (f: (errno: number) => LockRefusal) => f(E.EWOULDBLOCK!) === 'busy' && f(E.EAGAIN!) === 'busy'
        && ['ENOLCK', 'EINVAL', 'EACCES', 'EBADF'].every(x => f(E[x]!) === 'unavailable');
      const pipeOk = (f: (code: string | undefined) => LockRefusal) => f('EADDRINUSE') === 'busy'
        && ['EACCES', 'EPERM', 'ENOENT', undefined].every(x => f(x) === 'unavailable');
      assert.ok(posixOk(e => flockRefusal(e)), 'real POSIX classifier');
      assert.ok(pipeOk(pipeRefusal), 'real win32 classifier');
      assert.equal(posixOk(() => 'busy'), false, 'mutant «every flock failure is busy» → RED');
      assert.equal(pipeOk(c => (c === 'EADDRINUSE' || c === 'EACCES' ? 'busy' : 'unavailable')), false, 'mutant «pipe EACCES is busy» → RED');
      ctx.recorder.event('doctor.contract.lock.errno', { ...seen, mutants: 'RED' });
    }

    // 5) detector: a mutant taker that always succeeds lets the second door run the pass; the real taker refuses it.
    {
      const d = door(join(ctx.universeRoot, 'detector'));
      const mutantTake = async (_dir: string) => ({ release: async () => undefined });
      assert.ok((await mutantTake(d.configDir)) && (await mutantTake(d.configDir)), 'mutant: both doors proceed');
      const first = await takeDoctorContractLock(d.configDir);
      assert.ok(first && (await takeDoctorContractLock(d.configDir)) === null, 'real taker: second refused');
      await first!.release();
      ctx.recorder.event('doctor.contract.detector', { mutant: 'both run', real: 'one' });
    }
    return { ok: true };
  },
}];
