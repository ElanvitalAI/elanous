import { join } from 'node:path';
import { Command } from 'commander';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { openTestMachines } from '../../../kit/test-machines/index.js';
import { officeFixture } from '../supervisors/win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLAYBOOK-OFFICE-CLONES-ARE-TEST-MACHINES',
  title: 'Office clones are reservable and protected',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'office');
    const f = officeFixture(root, 'happy');
    const machines = openTestMachines({ root });
    const invoke = async (action: string) => {
      const program = new Command().exitOverride();
      registerWinOfficeCommands(program, async () => f.d);
      await program.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
    };
    await invoke('up');
    const rows = machines.list();
    if (rows.length !== 3 || rows.some(r => r.kind !== 'windows' || r.processor !== 'arm64' || r.carrier !== 'sim-carrier' || !r.entry.prlctl || r.snapshot !== f.d.policy.snapshot || !r.purposes.includes('review') || !(r as any).office))
      return simWorldFailure('expected three Windows arm64 office rows with carrier, name, snapshot and review purpose', `observed ${JSON.stringify(rows)}`);
    let repeated = '';
    try { await invoke('up'); } catch (error) { repeated = String(error); }
    if (!repeated.includes('Office already exists') || machines.list().length !== 3)
      return simWorldFailure('expected repeated up to refuse without duplicate rows', `observed ${repeated} and ${machines.list().length} rows`);
    const names = rows.map(r => r.entry.prlctl!);
    const gaps = machines.round({ 'sim-carrier': { reachable: true, vms: names } }, ['windows']);
    if (gaps.length !== 0) return simWorldFailure('expected no guardian gaps for ready clones', `observed ${JSON.stringify(gaps)}`);
    const held = [1, 2, 3].map(i => machines.acquire({ kind: 'windows', purpose: 'review', processor: 'arm64', asker: `playbook-${i}` }));
    const fourth = machines.acquire({ kind: 'windows', purpose: 'review', asker: 'playbook-4' });
    if (held.some(x => !x) || new Set(held.map(x => x?.row.id)).size !== 3 || fourth !== null)
      return simWorldFailure('expected three distinct reservations and fourth refusal', `observed ${JSON.stringify({ held, fourth })}`);
    machines.release(held[1]!.row.id, 'playbook-2');
    machines.release(held[2]!.row.id, 'playbook-3');
    f.vms.delete(held[2]!.row.entry.prlctl!); // external removal before cleanup
    await invoke('down');
    const remaining = machines.list();
    const heldName = held[0]!.row.entry.prlctl!;
    if (remaining.length !== 1 || remaining[0]!.id !== held[0]!.row.id || !f.vms.has(heldName) || names.filter(n => f.vms.has(n)).length !== 1)
      return simWorldFailure('expected only the reserved row and VM to remain after down', `observed rows ${JSON.stringify(remaining)} VMs ${JSON.stringify([...f.vms])}`);
    const journal = JSON.parse(await Bun.file(f.journal).text());
    if (!journal.members.some((m: { name: string; error?: string }) => m.name === heldName && m.error?.includes('playbook-1')))
      return simWorldFailure('expected down to name playbook-1 as holder', `observed ${JSON.stringify(journal.members)}`);
    machines.release(held[0]!.row.id, 'playbook-1');
    await invoke('down');
    if (machines.list().length !== 0 || names.some(n => f.vms.has(n))) return simWorldFailure('expected retry after release to remove the final row and VM', `observed ${JSON.stringify(machines.list())} ${JSON.stringify([...f.vms])}`);
    process.exitCode = 0;
    ctx.recorder.event('playbook.office-clones', { reserved: 3, remaining: 1, holder: 'playbook-1' });
    return { ok: true };
  },
}];
