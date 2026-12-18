// DOCTOR-CONTRACT-DESKTOP-TRIGGER — test universe: the REAL desktop first-run kit path (FirstRunSetup · Windows native resume)
// with a recorded CLI. A Windows installation updated from 0.4.18 keeps its marker `since`, so the ≤ 0.4.18 rule
// («doctor complete = record === since») never ran doctor again and the Elanous-owned PowerShell 7 never arrived. The record is now
// `<since> <doctor contract rev>`: a since-only record runs `elanous doctor --upgrade --json` once (never the whole plan), a failed
// upgrade leaves the app opening and no record, the same since ⊕ rev makes zero doctor calls. Nothing is written outside
// ctx.universeRoot. No shadow mode.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import windowsPolicy from '../../../../graphs/policies/desktop-win-native-fallback.yaml';
import { doctorContractRev, loadDoctorContract } from '../../../cli/doctor-contract.js';
import {
  FirstRunSetup, firstRunPolicy, nativeDoctorContractRev, type RunResult, type SetupDeps,
} from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

const SINCE = '2026-12-10T01:00:00.000Z';
type Answer = (args: readonly string[]) => Promise<RunResult>;

const fullPlanOk: Answer = async () => ({ code: 0, stdout: '{"results":{"items":[],"exitCode":0}}' });

/** One Windows machine: app 0.4.19 opening an installation whose native marker was written by 0.4.18 (`since` survives updates). */
function machine(root: string) {
  mkdirSync(root, { recursive: true });
  const markerPath = join(root, 'native.json');
  const record = markerPath + windowsPolicy.windows.doctor_state_suffix;
  return {
    root, record,
    read: () => { try { return readFileSync(record, 'utf8'); } catch { return null; } },
    /** One app start (resume onto a responding native daemon). Returns the CLI calls and whether the app opened. */
    async start(upgrade: Answer, plan: Answer = fullPlanOk) {
      const calls: string[] = [];
      const opened: string[] = [];
      const deps: SetupDeps = {
        policy: firstRunPolicy(), platform: 'win32', uid: 0, flow: 'wsl',
        detect: async () => ({ state: 'not-installed', bin: null, kitMode: 'elevate' }),
        resolveBin: () => 'native', isRegistered: () => true,
        health: async () => ({ up: true, baseUrl: 'native', setupMode: false }),
        httpGet: async () => ({ status: 500, location: null, body: new Uint8Array() }),
        saveInstaller: () => 'unused',
        run: async () => ({ code: 1, stdout: '' }),
        runKit: async () => { throw new Error('unexpected kit'); },
        runCli: async args => {
          calls.push(args.join(' '));
          return args[0] === 'doctor' && args[1] === '--upgrade' ? upgrade(args) : args[0] === 'doctor' ? plan(args) : { code: 0, stdout: '{"found":[]}' };
        },
        spawnSignIn: () => { throw new Error('unexpected sign-in'); },
        openInPane: () => {}, readConsent: () => null, writeConsent: () => {}, sleep: async () => {},
        openApp: u => { opened.push(u); },
      };
      const setup = new FirstRunSetup(deps);
      try {
        await setup.start({ install: async () => { throw new Error('unexpected install'); } }, 'en', 'resume', {
          ask: async () => ({ response: 1 }),
          native: {
            resolveBin: () => 'native', retire: async () => true, markerPath,
            marker: () => ({ mode: 'native' as const, since: SINCE, codes: [] }),
            wake: async () => ({ up: true as const, baseUrl: 'native', setupMode: false }),
            setHandover: () => {},
          },
        });
        return { calls: calls.filter(c => c.startsWith('doctor')), opened, log: setup.logText() };
      } finally { setup.dispose(); }
    },
  };
}

const upgraded = (rev: string): Answer => async () => ({ code: 0, stdout: JSON.stringify({ platform: 'win32', contractRev: rev, pending: ['pwsh-runtime'], outcomes: [{ id: 'pwsh-runtime', result: 'passed', via: 'repaired' }], complete: true }) });
const RAW = 'RAW-DOCTOR-OUTPUT-must-not-reach-the-log';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCTOR-CONTRACT-DESKTOP-TRIGGER',
  title: 'an app updated from 0.4.18 runs doctor --upgrade once at start (record = since ⊕ contract rev) · retried after a failure · zero calls once current',
  async run(ctx) {
    const rev = nativeDoctorContractRev();
    assert.equal(rev, doctorContractRev(loadDoctorContract(), 'win32'), 'the desktop reads the same contract rev as the CLI');
    assert.match(rev, /^[0-9a-f]{12}$/);

    // (a) app 0.4.19 · CLI 0.4.18 → its bundled CLI · the 0.4.18 record holds `since` alone → doctor --upgrade once, not the whole plan.
    const a = machine(join(ctx.universeRoot, 'updated-0418'));
    writeFileSync(a.record, SINCE);
    const first = await a.start(upgraded(rev));
    assert.deepEqual(first.calls, ['doctor --upgrade --json'], 'a since-only record runs the contract upgrade once (no full plan)');
    assert.equal(a.read(), `${SINCE} ${rev}`, 'a complete upgrade records since ⊕ contract rev');
    assert.equal(first.opened.length, 1, 'the app opens');
    ctx.recorder.event('doctor.desktop.upgrade', { record: 'since-only', calls: first.calls.length, recorded: 'since rev' });

    // (b) the next start with the same since ⊕ rev: zero doctor calls.
    const again = await a.start(async () => assert.fail('no doctor call expected'), async () => assert.fail('no doctor call expected'));
    assert.deepEqual(again.calls, [], 'same since ⊕ same contract rev → zero doctor calls');
    assert.equal(again.opened.length, 1);
    ctx.recorder.event('doctor.desktop.current', { calls: 0 });

    // (c) the upgrade fails (timeout · non-zero with unreadable output · complete=false): the app opens, nothing is recorded,
    //     raw output never reaches the log, the next start calls again — and a later success records.
    const c = machine(join(ctx.universeRoot, 'upgrade-fails'));
    writeFileSync(c.record, SINCE);
    const failures: Answer[] = [
      async () => { throw new Error(`timed out ${RAW}`); },
      async () => ({ code: 1, stdout: RAW }),
      async () => ({ code: 0, stdout: JSON.stringify({ platform: 'win32', contractRev: rev, pending: ['pwsh-runtime'], outcomes: [{ id: 'pwsh-runtime', result: 'failed', status: 'download-failed', detail: RAW }], complete: false }) }),
    ];
    for (const fail of failures) {
      const r = await c.start(fail);
      assert.deepEqual(r.calls, ['doctor --upgrade --json'], 'each start after a failure calls the upgrade again');
      assert.equal(r.opened.length, 1, 'a failed upgrade never stops the app from opening');
      assert.equal(c.read(), SINCE, 'a failed upgrade writes no record');
      assert.ok(!r.log.some(l => l.includes(RAW)), 'raw doctor output never reaches the log');
      assert.ok(r.log.some(l => /doctor contract upgrade/.test(l)), 'one log line names the failed upgrade');
    }
    const healed = await c.start(upgraded(rev));
    assert.deepEqual(healed.calls, ['doctor --upgrade --json']);
    assert.equal(c.read(), `${SINCE} ${rev}`);
    ctx.recorder.event('doctor.desktop.retry', { failures: failures.length, recorded: 'after success only' });

    // (c2) a new installation (no record): the whole plan, then the upgrade; a partial plan records nothing even if the upgrade is complete.
    const n = machine(join(ctx.universeRoot, 'new-install'));
    const partial = await n.start(upgraded(rev), async () => ({ code: 0, stdout: JSON.stringify({ results: { items: [{ id: 'git', result: 'failed' }], exitCode: 1 } }) }));
    assert.deepEqual(partial.calls, ['doctor --fix --yes --json', 'doctor --upgrade --json']);
    assert.equal(n.read(), null, 'a partial plan writes no record');
    const whole = await n.start(upgraded(rev));
    assert.deepEqual(whole.calls, ['doctor --fix --yes --json', 'doctor --upgrade --json']);
    assert.equal(n.read(), `${SINCE} ${rev}`);
    ctx.recorder.event('doctor.desktop.new-install', { calls: whole.calls.length });

    // (c3) the contract moves (next PowerShell patch): a record of an older rev runs the upgrade again, not the plan.
    const m = machine(join(ctx.universeRoot, 'rev-moved'));
    writeFileSync(m.record, `${SINCE} 000000000000`);
    const moved = await m.start(upgraded(rev));
    assert.deepEqual(moved.calls, ['doctor --upgrade --json'], 'an older contract rev → upgrade only');
    assert.equal(m.read(), `${SINCE} ${rev}`);
    ctx.recorder.event('doctor.desktop.rev-moved', { calls: moved.calls.length });

    // (d) the detector: the ≤ 0.4.18 rule (complete = record === since) would have skipped doctor on machine (a) entirely.
    const oldRuleSkips = (recorded: string, since: string) => recorded === since;
    assert.equal(oldRuleSkips(SINCE, SINCE), true, 'old rule: since survives the update → doctor skipped (the bug)');
    assert.notEqual(`${SINCE} ${rev}`, SINCE, 'the new record differs from a since-only record');
    ctx.recorder.event('doctor.desktop.detector', { oldRule: 'skips', newRule: 'upgrade' });
    return { ok: true };
  },
}];
