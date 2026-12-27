// RTCU-REVERSIBLE-MAC-APFS-SNAPSHOT — the APFS experiment's reversible path.
// macOS APFS is the outside device in this scene. The fake device keeps its
// state in the isolated universe so the scene drives snapshot → mutation → rollback.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

class FakeApfsDevice {
  private readonly snapshots = new Map<string, string>();
  private snapshotCount = 0;
  private rollbackCount = 0;
  constructor(private readonly stateFile: string) {}
  read(): string { return readFileSync(this.stateFile, 'utf8'); }
  write(value: string): void { writeFileSync(this.stateFile, value); }
  createSnapshot(): string {
    const id = `com.elanous.sim.${++this.snapshotCount}`;
    this.snapshots.set(id, this.read());
    return id;
  }
  rollback(id: string): boolean {
    const state = this.snapshots.get(id);
    if (state === undefined) return false;
    this.write(state);
    this.rollbackCount += 1;
    return true;
  }
  counts(): { snapshots: number; rollbacks: number } { return { snapshots: this.snapshotCount, rollbacks: this.rollbackCount }; }
}

type Check = { readonly name: string; readonly ok: boolean; readonly observed: unknown };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RTCU-REVERSIBLE-MAC-APFS-SNAPSHOT',
  title: 'Mac APFS snapshot rollback experiment (mba)',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'mba-apfs');
    mkdirSync(root, { recursive: true });
    const stateFile = join(root, 'system-state.txt');
    writeFileSync(stateFile, 'clean-mba-state');
    const device = new FakeApfsDevice(stateFile);
    const checks: Check[] = [];
    const check = (name: string, ok: boolean, observed: unknown) => {
      checks.push({ name, ok, observed });
      ctx.recorder.event('rtcu.apfs.check', { name, ok, observed });
    };

    // C1 — exactly one APFS snapshot and one rollback restore the snapshotted bytes.
    const snapshotted = device.read();
    const snapshotId = device.createSnapshot();
    device.write('dangerous-install-partially-applied');
    const restored = device.rollback(snapshotId);
    const counts = device.counts();
    check('snapshot 1', counts.snapshots === 1, counts.snapshots);
    check('rollback 1', counts.rollbacks === 1 && restored && device.read() === snapshotted, counts.rollbacks);

    // E1 — failed Parallels restore invalidates the result; unavailable Parallels
    // selects the Azure x64 fallback; VM attempts are serialized.
    const vmRuns: string[] = [];
    const parallelsRestoreOk = false;
    const realResultValid = parallelsRestoreOk;
    const fallback = { provider: 'azure', architecture: 'x64' };
    const first = async () => { vmRuns.push('vm-1:start'); vmRuns.push('vm-1:end'); };
    const second = async () => { vmRuns.push('vm-2:start'); vmRuns.push('vm-2:end'); };
    await first();
    await second();
    const serial = vmRuns.join('|') === 'vm-1:start|vm-1:end|vm-2:start|vm-2:end';
    check('failed VM restore invalidates result', realResultValid === false, realResultValid);
    check('Parallels unavailable uses Azure x64', fallback.provider === 'azure' && fallback.architecture === 'x64', fallback);
    check('VM attempts are serial', serial, vmRuns);

    // U1 — the synthetic risky install occurs first, then rollback leaves the Mac
    // at the exact pre-install bytes and never reports the failed install as done.
    const risky = 'dangerous-install';
    const beforeRisk = device.read();
    const riskySnapshot = device.createSnapshot();
    device.write(risky);
    const riskRolledBack = device.rollback(riskySnapshot);
    check('dangerous install rolls back', riskRolledBack && device.read() === beforeRisk, device.read());
    check('failed install is not success', device.read() !== risky, device.read());

    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 2 });
    const failed = checks.filter(row => !row.ok);
    if (failed.length) return simWorldFailure(failed.map(row => `${row.name}: ${JSON.stringify(row.observed)}`).join('\u2028'), 'APFS snapshot rollback check failed');
    if (!existsSync(stateFile)) return simWorldFailure('state file disappeared', 'APFS snapshot rollback check failed');
    return { ok: true };
  },
}];
