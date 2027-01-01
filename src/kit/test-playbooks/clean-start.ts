// A clone is switched only after the test-machine reservation and the carrier's VM lock.
import type { TestMachine } from '../test-machines/index.js';
import { runnerPolicy } from '../../land-graph/win-receipt-runner-policy.js';
import { baseSnapshot, carrierSh, prlRun, prlTarget, prlVmLock, restorePrlSnapshot, type CarrierSh, type PrlRun } from '../../land-graph/win-scenario-prlctl-transport.js';

export type CleanIo = { run: PrlRun; sh: CarrierSh };
export type CleanSession = { snapshot: string; seconds: number; finish: () => void };

/** No snapshot creation and no choice of VM: all identifiers come from the reserved row. */
export function cleanStart(machine: TestMachine, io?: CleanIo): CleanSession | null {
  if (machine.kind !== 'windows' || !machine.entry.prlctl || !machine.snapshot?.trim()) return null;
  const target = prlTarget({ prlHost: machine.carrier === 'here' ? 'local' : machine.carrier, prlVm: machine.entry.prlctl, prlSnapshot: machine.snapshot });
  const run0 = io?.run ?? prlRun(target.host), sh = io?.sh ?? carrierSh(target.host);
  // Some transport implementations return status 0 together with a timeout: this is not success.
  const run: PrlRun = (args, ms) => { const r = run0(args, ms); return r.timedOut ? { ...r, status: null } : r; };
  const policy = runnerPolicy().prl;
  const lock = prlVmLock(target, { run, sh, dir: policy.lock_dir, ttlSec: policy.lock_ttl_sec });
  if ('reason' in lock) throw Error(`not-measured: ${lock.reason}`);
  let snapshotId: string | undefined;
  let handedOff = false;
  try {
    const base = baseSnapshot(run, target.vm, target.snapshot);
    if ('reason' in base) throw Error(`not-measured: ${base.reason}`);
    snapshotId = base.id;
    const started = Date.now();
    const restored = restorePrlSnapshot({ ...target, snapshot: snapshotId }, run);
    if (!restored.ok) throw Error(`not-measured: snapshot restore failed (${restored.state})`);
    const resume = run([restored.state === 'stopped' ? 'start' : 'resume', target.vm], 120_000);
    if (resume.status !== 0) throw Error('not-measured: snapshot resume failed');
    const command = "$ErrorActionPreference='Stop'; $p=Join-Path $env:TEMP 'elanous-playbook-last-run.marker'; if (Test-Path -LiteralPath $p) { 'present' } else { 'absent' }";
    const checked = run(['exec', target.vm, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], 30_000);
    if (checked.status !== 0 || checked.stdout.trim() !== 'absent') throw Error('not-measured: previous-run mark was not confirmed absent');
    const mark = run(['exec', target.vm, '--current-user', 'powershell', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', "$ErrorActionPreference='Stop'; Set-Content -LiteralPath (Join-Path $env:TEMP 'elanous-playbook-last-run.marker') -Value 'run'"], 30_000);
    if (mark.status !== 0) throw Error('not-measured: could not write run mark');
    const seconds = (Date.now() - started) / 1000;
    handedOff = true;
    return { snapshot: target.snapshot, seconds, finish() {
      const back = restorePrlSnapshot({ ...target, snapshot: snapshotId! }, run);
      if (!back.ok) throw Error(`snapshot cleanup failed (${back.state}); VM lock retained`);
      lock.unlock();
    } };
  } finally {
    if (!handedOff) {
      if (!snapshotId || restorePrlSnapshot({ ...target, snapshot: snapshotId }, run).ok) lock.unlock();
      else throw Error('not-measured: snapshot cleanup failed; VM lock retained');
    }
  }
}
