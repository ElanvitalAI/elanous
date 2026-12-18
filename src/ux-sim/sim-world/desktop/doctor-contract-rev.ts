// DOCTOR-CONTRACT-REV — test universe: a 0.4.18 Windows installation (no doctor contract record · no Elanous-owned PowerShell 7)
// is upgraded to 0.4.19 and the REAL `elanous doctor --upgrade --json` entry runs against the REAL onboarding report
// (buildOnboardingReport), the REAL fix runner (liveOnboardingFixRunner · the pwsh-runtime line in process) and the REAL contract
// (graphs/policies/doctor-contract.yaml). The download/unzip/signature backend is recorded answers; no Windows process runs and
// nothing is written outside ctx.universeRoot. No shadow mode.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { parse } from 'yaml';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { buildOnboardingReport, liveOnboardingFixRunner, type OnboardingDeps } from '../../../cli/doctor-onboarding.js';
import {
  doctorContractRev, loadDoctorContract, readDoctorContractState, runDoctorUpgrade, type DoctorUpgradeResult,
} from '../../../cli/doctor-contract.js';
import { installPwshRuntime, pwshRuntimeDoctor, pwshRuntimeLock, type PwshRuntimeDeps } from '../../../platform/win-pwsh-runtime.js';
import type { SimWorldScenario } from '../types.js';

const MS = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
const LOCAL = 'C:\\Users\\elan\\AppData\\Local';
const LOCK_PATH = '../../../../graphs/policies/win-pwsh-runtime.lock.yaml';

type Start = 'missing' | 'ok' | 'needs-os-baseline';

/** One Windows user upgraded from 0.4.18. `net` = whether the official ZIP download works on each call (consumed in order). */
function machine(root: string, seed: number, start: Start, net: boolean[] = [true]) {
  const zip = Buffer.from(`official PowerShell ZIP fixture · seed ${seed}`);
  const raw = parse(readFileSync(join(import.meta.dir, LOCK_PATH), 'utf8'));
  const digest = createHash('sha256').update(zip).digest('hex');
  const lock = pwshRuntimeLock({ ...raw, arch: { x64: { ...raw.arch.x64, sha256: digest }, arm64: { ...raw.arch.arm64, sha256: digest } } });
  const env = { NODE_ENV: 'test' as const, SystemRoot: 'C:\\Windows', PROCESSOR_ARCHITECTURE: 'AMD64', LANG: 'en_US.UTF-8', LOCALAPPDATA: LOCAL };
  const runtimeRoot = join(root, 'pwsh');
  const seen = { downloads: 0, cmdLines: [] as string[], adminCalls: 0 };
  const runtimeDeps: PwshRuntimeDeps = {
    root: runtimeRoot, arch: 'x64', lock, now: () => new Date('2026-12-19T06:10:00Z'),
    baseline: () => start === 'needs-os-baseline' ? { ok: false, missing: '.NET Framework release 461808 < 528040 (4.8)' } : { ok: true },
    download: (_url, file) => {
      const okNow = net[Math.min(seen.downloads, net.length - 1)] ?? true;
      seen.downloads++;
      if (!okNow) return false;
      writeFileSync(file, zip);
      return true;
    },
    extract: (_zip, dir) => {
      for (const f of lock.coreFiles) { mkdirSync(join(dir, f, '..'), { recursive: true }); writeFileSync(join(dir, f), `${f} · seed ${seed}`); }
      return true;
    },
    signatures: files => files.map(() => ({ status: 'Valid', subject: MS })),
  };
  if (start === 'ok') { assert.equal(installPwshRuntime(runtimeDeps).status, 'ok'); seen.downloads = 0; }
  const deps: OnboardingDeps = {
    platform: 'win32', env, home: 'C:\\Users\\elan', exists: () => false,
    run(file, args) { return file === 'where' && args[0] === 'winget' ? { code: 0, stdout: 'C:\\winget.exe' } : null; },
    pwshRuntime: () => pwshRuntimeDoctor(env, { root: runtimeRoot, arch: 'x64', lock, baseline: runtimeDeps.baseline }),
  };
  const runner = liveOnboardingFixRunner('win32', env, (file, args) => {
    if (file === 'cmd') seen.cmdLines.push(args[3] ?? '');
    return { status: 0 };
  }, () => runtimeDeps);
  const configDir = join(root, 'config');
  return { deps, runner, configDir, seen, runtime: () => deps.pwshRuntime!()!.status };
}

/** The real CLI entry: `elanous doctor --upgrade --json` (no administrator runner is given — none may be needed). */
async function upgrade(m: ReturnType<typeof machine>): Promise<{ code: number; result: DoctorUpgradeResult }> {
  const out: string[] = [];
  let code = 0;
  const program = new Command().exitOverride();
  registerDoctorCommand(program, {
    out: { log: async (v: string) => { out.push(v); } }, err: { error: (v: string) => { out.push(v); } }, setExitCode: (c: number) => { code = c; },
    onboardingDeps: m.deps, onboardingFixRunner: m.runner, onboardingAdminRunner: () => { m.seen.adminCalls++; return { code: 1, output: 'sim: no UAC' }; },
    doctorContractDir: m.configDir,
  } as never);
  await program.parseAsync(['node', 'eln', 'doctor', '--upgrade', '--json']);
  return { code, result: JSON.parse(out.join('\n')) as DoctorUpgradeResult };
}

const statePath = (m: ReturnType<typeof machine>) => join(m.configDir, 'doctor-contract.state.json');

/** The invariants every upgrade run keeps — the detector at the end shows they go RED on a mutant. */
function invariants(m: ReturnType<typeof machine>, r: DoctorUpgradeResult): void {
  const state = readDoctorContractState(statePath(m));
  for (const o of r.outcomes) {
    if (o.result === 'passed') assert.equal(state.items[o.id]?.rev, o.rev, `${o.id}: a pass is recorded`);
    else assert.notEqual(state.items[o.id]?.rev, o.rev, `${o.id}: ${o.result} is never recorded as passed`);
  }
  assert.equal(m.seen.adminCalls, 0, 'no administrator run (UAC 0)');
  assert.deepEqual(m.seen.cmdLines, [], 'no shell line — the runtime unpacks in process');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-CONTRACT-REV',
  title: 'an installation upgraded from 0.4.18 gets the Elanous-owned PowerShell 7 through the doctor contract (auto · UAC 0 · retried on failure)',
  async run(ctx) {
    const contract = loadDoctorContract();
    const rev = doctorContractRev(contract, 'win32');
    const pwshRev = contract.items.find(i => i.id === 'pwsh-runtime')!.rev;
    assert.equal(pwshRev, parse(readFileSync(join(import.meta.dir, LOCK_PATH), 'utf8')).version, 'pwsh-runtime rev = the lock file version');

    // 0) the contract fails closed (r1 must): a typo'd key (revFrom) or an operating value (timeout_ms) never loads silently —
    //    with revFrom ignored the rev would fall back to `since` and a lock bump would never reach installed PCs.
    {
      const raw = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/doctor-contract.yaml'), 'utf8'));
      const pw = raw.items.find((i: { id: string }) => i.id === 'pwsh-runtime');
      const { rev_from, ...rest } = pw;
      for (const bad of [{ ...rest, revFrom: rev_from }, { ...pw, timeout_ms: 60_000 }, { ...pw, rev_from: null }]) {
        assert.throws(() => loadDoctorContract({ ...raw, items: [bad] }), /doctor contract: /);
      }
      assert.throws(() => loadDoctorContract({ ...raw, retries: 3 }), /unknown key/);
      ctx.recorder.event('doctor.contract.fail-closed', { refused: ['revFrom', 'timeout_ms', 'rev_from:null', 'root retries'] });
    }

    // 1) 0.4.18 → 0.4.19: no record, no runtime → auto repair → re-check ok → pass recorded · second call probes nothing.
    {
      const m = machine(join(ctx.universeRoot, 'upgrade-0418'), ctx.seed, 'missing');
      assert.equal(m.runtime(), 'missing');
      const { code, result } = await upgrade(m);
      assert.equal(code, 0);
      assert.equal(result.fromRev, undefined, 'a 0.4.18 installation has no contract record');
      assert.deepEqual(result.pending, ['pwsh-runtime']);
      assert.deepEqual(result.outcomes, [{ id: 'pwsh-runtime', rev: pwshRev, result: 'passed', via: 'repaired' }]);
      assert.equal(result.complete, true);
      assert.equal(result.contractRev, rev);
      assert.equal(m.runtime(), 'ok');
      assert.equal(m.seen.downloads, 1);
      invariants(m, result);
      const again = await upgrade(m);
      assert.deepEqual(again.result.pending, []);
      assert.equal(again.result.fromRev, rev);
      assert.equal(m.seen.downloads, 1, 'up to date = nothing downloaded again');
      ctx.recorder.event('doctor.contract.upgrade', { from: 'none', to: rev, pwshRuntime: 'repaired' });
    }

    // 2) already there (a fresh 0.4.19 install · or the desktop's bundled folder once it reports ok) → passed without a download.
    {
      const m = machine(join(ctx.universeRoot, 'already'), ctx.seed, 'ok');
      const { result } = await upgrade(m);
      assert.deepEqual(result.outcomes.map(o => o.result === 'passed' && o.via), ['already']);
      assert.equal(m.seen.downloads, 0);
      invariants(m, result);
      ctx.recorder.event('doctor.contract.already', { downloads: 0 });
    }

    // 3) offline: the download fails three times, then works — nothing recorded until ok · the app is not blocked (exit 0) ·
    //    the third failure on the same rev raises one card · the next start installs it.
    {
      const m = machine(join(ctx.universeRoot, 'offline'), ctx.seed, 'missing', [false, false, false, true]);
      const cards: boolean[] = [];
      for (let i = 0; i < 3; i++) {
        const { code, result } = await upgrade(m);
        assert.equal(code, 0, 'a failed item never fails the caller');
        const o = result.outcomes[0]!;
        assert.equal(o.result, 'failed');
        if (o.result === 'failed') { assert.equal(o.attempts, i + 1); cards.push(o.card); }
        assert.equal(result.complete, false);
        assert.notEqual(m.runtime(), 'ok');
        invariants(m, result);
      }
      assert.deepEqual(cards, [false, false, true]);
      const { result } = await upgrade(m);
      assert.deepEqual(result.outcomes.map(o => o.result), ['passed']);
      assert.equal(readDoctorContractState(statePath(m)).attempts['pwsh-runtime'], undefined, 'attempts cleared on pass');
      ctx.recorder.event('doctor.contract.retry', { failures: 3, card: 'third', then: 'passed' });
    }

    // 4) below the Windows floor: the row is a person's step → guided (never run) · shown once per rev.
    {
      const m = machine(join(ctx.universeRoot, 'floor'), ctx.seed, 'needs-os-baseline');
      const a = (await upgrade(m)).result.outcomes[0]!;
      const b = (await upgrade(m)).result.outcomes[0]!;
      assert.equal(a.result, 'guided');
      if (a.result === 'guided') { assert.equal(a.demoted, true); assert.equal(a.firstTime, true); assert.equal(a.guide.schema, 'screen-ar-guide@1'); }
      if (b.result === 'guided') assert.equal(b.firstTime, false);
      assert.equal(m.seen.downloads, 0);
      ctx.recorder.event('doctor.contract.guided', { status: 'needs-os-baseline', shown: 'once' });
    }

    // 5) the lock moves (7.6.x patch): every passed installation sees pwsh-runtime as pending again.
    {
      const m = machine(join(ctx.universeRoot, 'patch'), ctx.seed, 'missing');
      await upgrade(m);
      const raw = parse(readFileSync(join(import.meta.dir, LOCK_PATH), 'utf8'));
      const next = loadDoctorContract(undefined, { locks: { 'graphs/policies/win-pwsh-runtime.lock.yaml': { ...raw, version: `${raw.version}-next` } } });
      assert.notEqual(doctorContractRev(next, 'win32'), rev);
      const r = runDoctorUpgrade({ probe: m.deps, run: m.runner, contract: next, statePath: statePath(m), buildReport: buildOnboardingReport });
      assert.deepEqual(r.pending, ['pwsh-runtime'], 'a moved rev is pending again');
      ctx.recorder.event('doctor.contract.rev-moved', { pending: r.pending });
    }

    // 6) the detector: a mutant that records a pass even when the item failed is caught by the invariants above; and the old
    //    desktop rule (doctor complete = marker.since) would skip doctor on this upgraded machine entirely.
    {
      const m = machine(join(ctx.universeRoot, 'mutant'), ctx.seed, 'missing', [false]);
      const { result } = await upgrade(m);
      const state = readDoctorContractState(statePath(m));
      state.items['pwsh-runtime'] = { rev: pwshRev, status: 'ok', at: 'mutant', via: 'repaired' };
      writeFileSync(statePath(m), JSON.stringify(state));
      assert.throws(() => invariants(m, result), /never recorded as passed/, 'mutant (pass on failure) goes RED');
      const since = '2026-12-10T01:00:00.000Z';
      const oldRuleRunsDoctor = (recorded: string, markerSince: string) => recorded !== markerSince;
      assert.equal(oldRuleRunsDoctor(since, since), false, 'old rule: since survives the update → doctor skipped (the bug)');
      ctx.recorder.event('doctor.contract.detector', { mutant: 'red', oldRule: 'skips' });
    }
    return { ok: true };
  },
}];
