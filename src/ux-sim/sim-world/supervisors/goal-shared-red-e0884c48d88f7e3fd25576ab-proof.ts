import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officeFixture } from './win-virtual-office-clones.js';
import type { SimWorldScenario } from '../types.js';

const concurrentAdds: SimWorldScenario = {
  id: 'GOAL-SHARED-RED-E0884C48D88F7E3FD25576AB-PROOF',
  title: 'Concurrent office adds retain both members',
  async run(ctx) {
    const f = officeFixture(join(ctx.universeRoot, 'office'), 'happy');
    const invoke = async (action: string) => {
      const p = new Command().exitOverride();
      registerWinOfficeCommands(p, async () => f.d);
      await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
    };
    await invoke('up');
    const before = JSON.parse(readFileSync(f.journal, 'utf8'));
    const protectedIds: string[] = before.members.flatMap((m: { name: string; uuid: string }) => [m.name, m.uuid]);
    f.calls.length = 0;
    let entered!: () => void, release!: () => void;
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const prepare = f.d.prepare;
    f.d.prepare = async name => { entered(); await gate; await prepare(name); };
    const first = invoke('add');
    await ready;
    const second = invoke('add');
    const results = Promise.allSettled([first, second]);
    await Bun.sleep(150);
    release();
    const settled = await results;
    const after = JSON.parse(readFileSync(f.journal, 'utf8'));
    const ok = settled.filter(r => r.status === 'fulfilled').length === 2 && after.readyCount === 5 &&
      after.members.filter((m: { phase: string }) => m.phase === 'prepared').length === 5 &&
      f.calls.every(args => !args.some(arg => protectedIds.includes(arg))) &&
      f.vms.get('sim-unrelated') === 'unrelated';
    ctx.recorder.event('concurrent-adds', { statuses: settled.map(r => r.status), readyCount: after.readyCount, protectedCalls: f.calls.filter(args => args.some(arg => protectedIds.includes(arg))).length, unrelated: f.vms.get('sim-unrelated') });
    return ok ? { ok: true } : { ok: false, reason: 'concurrent-adds', diff: `expected two successful adds and five ready members; got ${settled.map(r => r.status).join(',')} and ${after.readyCount}` };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  concurrentAdds,
  { ...concurrentAdds, id: 'GOAL-LAND-REPAIR-64124-PROOF' },
];
