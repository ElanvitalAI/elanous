// FU-EDGE-DOCTOR-CONTRACT-CLI-TRIGGER-E1 — post-install checks the NEW release contract before starting its detached doctor child.
// The update enters through runUpdateForInstallation; only the install, clock, and child boundary are simulated.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runUpdateForInstallation, type DoctorUpgradeHook } from '../../../cli/self-update.js';
import { doctorContractRev, loadDoctorContract, writeDoctorContractState, type DoctorContract } from '../../../cli/doctor-contract.js';
import { DOCTOR_UPGRADE_ARGS, takeDoctorContractLock } from '../../../cli/doctor-contract-kick.js';
import type { SimWorldScenario } from '../types.js';

const shippedContract = loadDoctorContract();
const movedItem = shippedContract.items.find(item => item.platforms.includes('win32'))!;

function passedState(contract: DoctorContract) {
  const items = Object.fromEntries(contract.items.filter(item => item.platforms.includes('win32'))
    .map(item => [item.id, { rev: item.rev, status: 'ok' as const, at: '2026-12-19T06:00:00Z', via: 'repaired' as const }]));
  return { contractRev: doctorContractRev(contract, 'win32'), items, attempts: {}, shown: {} };
}

function movedContract(): DoctorContract {
  return { ...shippedContract, items: shippedContract.items.map(item => item.id === movedItem.id ? { ...item, rev: `${item.rev}-new` } : item) };
}

async function update(root: string, hook: DoctorUpgradeHook) {
  const prefix = join(root, 'release');
  const cliRoot = join(prefix, 'versions', 'old', 'node_modules', 'elanous');
  mkdirSync(cliRoot, { recursive: true });
  mkdirSync(join(prefix, 'bin'), { recursive: true });
  writeFileSync(join(prefix, 'bin', 'elanous'), '#!/bin/sh\n');
  writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.4.18', source: 'https://github.com/ElanvitalAI/elanous/releases' }));
  const result = await runUpdateForInstallation({ json: true }, { cliRoot, release: {
    packageRoot: cliRoot,
    verifyRestart: async () => ({ ok: false }),
    fetchInstaller: async () => 'echo sim installer',
    wait: async () => {},
    run: command => {
      if (command === 'bash') writeFileSync(join(prefix, 'install.json'), JSON.stringify({ version: '0.4.19', source: 'https://github.com/ElanvitalAI/elanous/releases' }));
      return { status: 0, stderr: '' };
    },
    os: 'darwin', uid: 501, out: { log: () => {}, error: () => {} }, kickDocsIndex: () => {}, doctorUpgradeHook: hook,
  } });
  return { result, configDir: hook.configDir! , prefix };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-EDGE-DOCTOR-CONTRACT-CLI-TRIGGER-E1',
  title: 'post-install uses the new doctor contract, skips clean releases, and applies overlap once',
  async run(ctx) {
    // C1.a — a successful install with no pending difference launches zero doctor children.
    {
      const root = join(ctx.universeRoot, 'zero');
      const configDir = join(root, 'config');
      const spawned: string[][] = [];
      mkdirSync(configDir, { recursive: true });
      writeDoctorContractState(join(configDir, 'doctor-contract.state.json'), passedState(shippedContract));
      const out = await update(root, { configDir, live: true, platform: 'win32', contract: shippedContract,
        spawn: async (_command, args) => { spawned.push(args); } });
      assert.equal(out.result.exitCode, 0, 'clean post-install keeps update rc 0');
      assert.equal(spawned.length, 0, 'zero pending difference means zero doctor launches');
      ctx.recorder.event('fu.e1.zero-pending', { launches: 0 });
    }

    // C1.b — the old release's passed state cannot hide a rev introduced by the newly installed release.
    {
      const root = join(ctx.universeRoot, 'new-rev');
      const configDir = join(root, 'config');
      const next = movedContract();
      const spawned: string[][] = [];
      mkdirSync(configDir, { recursive: true });
      writeDoctorContractState(join(configDir, 'doctor-contract.state.json'), passedState(shippedContract));
      const out = await update(root, { configDir, live: true, platform: 'win32', contract: next,
        spawn: async (_command, args) => { spawned.push(args); } });
      assert.equal(out.result.exitCode, 0, 'new-contract post-install keeps update rc 0');
      assert.deepEqual(spawned, [[...DOCTOR_UPGRADE_ARGS]], 'new contract pending launches the shipped doctor entry');
      ctx.recorder.event('fu.e1.new-contract', { oldRev: movedItem.rev, newRev: `${movedItem.rev}-new`, launches: 1 });
    }

    // C1.c — a detached child failure is swallowed and cannot change the update result.
    {
      const root = join(ctx.universeRoot, 'spawn-failure');
      const configDir = join(root, 'config');
      mkdirSync(configDir, { recursive: true });
      writeDoctorContractState(join(configDir, 'doctor-contract.state.json'), passedState(shippedContract));
      const out = await update(root, { configDir, live: true, platform: 'win32', contract: movedContract(),
        spawn: async () => { throw new Error('ENOENT: simulated detached child'); } });
      assert.equal(out.result.exitCode, 0, 'doctor launch failure leaves update rc unchanged');
      ctx.recorder.event('fu.e1.spawn-failure', { updateRc: out.result.exitCode, daemon: 'unchanged' });
    }

    // C1.d — two startup/update doors share the OS lock; both may launch, but only one applies the pending pass.
    {
      const root = join(ctx.universeRoot, 'overlap');
      const configDir = join(root, 'config');
      mkdirSync(configDir, { recursive: true });
      const applied: string[] = [];
      const trigger = async () => {
        const lock = await takeDoctorContractLock(configDir, 'linux');
        if (!lock) return;
        applied.push('doctor --upgrade');
        await new Promise(resolve => setTimeout(resolve, 25));
        await lock.release();
      };
      const first = trigger();
      const second = trigger();
      await Promise.all([first, second]);
      assert.equal(applied.length, 1, 'overlapping startup/update doors apply pending changes once');
      ctx.recorder.event('fu.e1.overlap', { applications: 1, lock: 'shared' });
      rmSync(root, { recursive: true, force: true });
    }
    return { ok: true };
  },
}];
