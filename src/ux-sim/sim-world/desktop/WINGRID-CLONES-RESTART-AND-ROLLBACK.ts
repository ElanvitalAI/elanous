import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officeFixture, officeRestartProof } from '../supervisors/win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'WINGRID-CLONES-RESTART-AND-ROLLBACK';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Five linked clones wait side by side and one bad member is isolated',
  async run(ctx) {
    async function exercise(dir: string, bad: number[]) {
      const f = officeFixture(dir, 'happy');
      f.d.freeGb = () => 5 * f.d.policy.per_vm_gb;
      const waiting = new Set<string>(), snapshots = new Set<string>();
      let maxWaiting = 0;
      const original = f.d.run;
      f.d.run = (args, timeout) => {
        // Every published journal must be valid even at carrier operation boundaries.
        if (args[0] !== 'snapshot-list' && args[0] !== 'list' && args[0] !== 'clone' && args[0] !== 'exec')
          JSON.parse(readFileSync(f.journal, 'utf8'));
        const result = original(args, timeout);
        if (args[0] === 'snapshot' && result.status === 0) snapshots.add(args[1]!);
        return result;
      };
      f.d.prepare = async uuid => {
        const name = [...f.ids].find(([, value]) => value === uuid)?.[0] ?? '';
        waiting.add(uuid); maxWaiting = Math.max(maxWaiting, waiting.size);
        await new Promise(resolve => setTimeout(resolve, 10));
        waiting.delete(uuid);
        if (bad.some(i => name.endsWith(`-${i}`) || name.endsWith(`-${i}-retry`))) throw Error('Windows did not answer');
      };
      const invoke = async (action: string) => {
        const p = new Command().exitOverride();
        registerWinOfficeCommands(p, async () => f.d);
        await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '5'] : [])], { from: 'user' });
      };
      let error = '';
      try { await invoke('up'); } catch (e) { error = String(e); }
      const j = JSON.parse(readFileSync(f.journal, 'utf8')) as { readyCount: number; setupError?: string; members: { name: string; uuid?: string; phase: string }[] };
      return { f, j, error, maxWaiting, snapshots, invoke };
    }
    const a = await exercise(join(ctx.universeRoot, 'one-bad'), [4]);
    const prepared = a.j.members.filter(m => m.phase === 'prepared');
    const live = [...a.f.vms.keys()].filter(n => n !== 'sim-base' && n !== 'sim-unrelated');
    if (a.error || a.maxWaiting < 2 || a.j.readyCount !== 4 || prepared.length !== 4 || live.length !== 4 ||
        !a.j.setupError?.includes('Windows did not answer') || prepared.some(m => !m.uuid || !a.snapshots.has(m.uuid) || !live.includes(m.name)) ||
        a.f.calls.filter(c => c[0] === 'delete').length !== 2)
      return simWorldFailure(JSON.stringify({ error: a.error, waiting: a.maxWaiting, journal: a.j, live, snapshots: [...a.snapshots] }), 'Expected overlapping waits and four live snapshotted members after exactly two bad clones were removed');
    ctx.recorder.event('win-office.concurrent', { ready: a.j.readyCount, maxWaiting: a.maxWaiting, reason: a.j.setupError });
    await a.invoke('down');
    const b = await exercise(join(ctx.universeRoot, 'below-minimum'), [1, 2, 3]);
    if (!b.error || b.j.members.some(m => m.phase !== 'retired') || b.f.vms.size !== 2)
      return simWorldFailure(JSON.stringify({ error: b.error, journal: b.j, vms: [...b.f.vms] }), 'Expected below-minimum setup to fail and roll back every clone');
    const restart = await officeRestartProof(join(ctx.universeRoot, 'restart'));
    if (!restart) return simWorldFailure(JSON.stringify({ restart }), 'Expected interrupted CLI journals to remain readable and down to recover safely');
    ctx.recorder.event('win-office.rollback', { error: b.error, restart });
    return { ok: true };
  },
}];
