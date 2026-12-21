import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { winStore } from '../../../land-graph/win-real-machine.js';
import {
  archFromTags, installCeilingSec, installLedgerCovers, parseStep, runScenario,
} from '../../../land-graph/win-scenario-runner.js';
import type { SimWorldScenario } from '../types.js';

const MEASURED_MS = 137_000;
const head = 'c'.repeat(40);
const sha = '9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e';
const probe = { rc: 0, dir: true, key: true, fresh: true, busy: false, ms: MEASURED_MS };

function host(name: string, tags: string[]) {
  return {
    host: name, tags, roles: [], hq: false, paid: false, paidApproved: false,
    health: 'healthy' as const, registryHealth: 'ready' as const,
  };
}

async function plan(hosts: ReturnType<typeof host>[]) {
  const root = mkdtempSync(join(tmpdir(), 'win-install-timeout-'));
  return runScenario({
    root, store: winStore(root, () => 'd'.repeat(40)), pr: 48530, head,
    scenario: 'first-run-no-wsl', dryRun: true, hosts,
    transport() { throw new Error('ssh'); },
  });
}

function installStep(steps: { id: string; timeout_sec: number; action: string }[] | undefined) {
  const step = steps?.find(s => s.id === 'install');
  assert.ok(step, 'install step');
  return step;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-INSTALL-TIMEOUT-ARM64-EMU-PROOF',
  title: 'arm64 x64-emulation install uses the measured ledger ceiling',
  async run() {
    const arm = installStep((await plan([host('win-arm', ['os:windows', 'role:win-test', 'arch:arm64'])])).steps);
    const ceiling = installCeilingSec('arm64');
    assert.equal(arm.timeout_sec, ceiling);
    assert.ok(ceiling * 1000 > MEASURED_MS, 'ledger ceiling must sit strictly above the 137s sample');
    const line = JSON.stringify({
      id: 'install', result: 'pass', ms: MEASURED_MS, sha256: sha, install: probe,
    });
    assert.equal(parseStep(line, arm as never).result, 'pass');

    const native = installStep((await plan([host('win-x64', ['os:windows', 'role:win-test', 'arch:x86_64'])])).steps);
    assert.equal(native.timeout_sec, 120);
    assert.equal(parseStep(line, native as never).result, 'timeout');

    assert.equal(archFromTags(undefined), undefined);
    assert.equal(archFromTags([]), undefined);
    assert.equal(archFromTags(['arch:arm64', 'arch:x86_64']), undefined);
    const empty = installStep((await plan([])).steps);
    assert.equal(empty.timeout_sec, 120);
    const both = installStep((await plan([host('win-both', ['os:windows', 'role:win-test', 'arch:arm64', 'arch:x86_64'])])).steps);
    assert.equal(both.timeout_sec, 120);
    assert.equal(parseStep(line, both as never).result, 'timeout');

    const raced = installStep((await plan([
      host('win-x64', ['os:windows', 'role:win-test', 'arch:x86_64']),
      host('win-arm', ['os:windows', 'role:win-test', 'arch:arm64']),
    ])).steps);
    assert.equal(raced.timeout_sec, 120, 'a sibling arm64 host must not raise the chosen x64 ceiling');

    assert.equal(installLedgerCovers(120, { measured_sec: 137, x86_64: 120, arm64: 120 }), false);
    assert.equal(installLedgerCovers(120, { measured_sec: 137, x86_64: 120, arm64: 206 }), true);

    const mutated = { ...arm, timeout_sec: 120 };
    assert.equal(parseStep(line, mutated as never).result, 'timeout');
    if (arm.timeout_sec === 120) {
      return { ok: false, diff: 'arm64 install ceiling stayed at the flat 120s ledger', reason: 'arch-ledger-ignored' };
    }
    return { ok: true };
  },
}];
