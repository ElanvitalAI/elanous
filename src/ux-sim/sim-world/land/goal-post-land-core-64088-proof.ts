import { Command } from 'commander';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerWinOfficeCommands } from '../../../cli/win-office-cli.js';
import { officeFixture } from '../supervisors/win-virtual-office-clones.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-64088-PROOF',
  title: 'Legacy office journals keep unknown provenance',
  async run(ctx) {
    const f = officeFixture(join(ctx.universeRoot, 'office'), 'happy');
    const invoke = async (action: string, fixture = f) => {
      const p = new Command().exitOverride();
      registerWinOfficeCommands(p, async () => fixture.d);
      await p.parseAsync(['win', 'office', action, '--carrier', 'sim-carrier', ...(action === 'up' ? ['--n', '3'] : [])], { from: 'user' });
    };
    await invoke('up');
    const initial = JSON.parse(readFileSync(f.journal, 'utf8'));
    const g = officeFixture(join(ctx.universeRoot, 'matching-office'), 'happy');
    await invoke('up', g);
    await invoke('add', g);
    const matching = JSON.parse(readFileSync(g.journal, 'utf8'));
    const legacy = JSON.parse(readFileSync(f.journal, 'utf8'));
    delete legacy.baseProvenance;
    writeFileSync(f.journal, JSON.stringify(legacy));
    try { await invoke('add'); } catch (error) { return simWorldFailure('legacy add succeeds', String(error)); }
    const after = JSON.parse(readFileSync(f.journal, 'utf8'));
    if (after.members.filter((m: { phase: string }) => m.phase === 'prepared').length !== 4 || after.baseProvenance !== undefined)
      return simWorldFailure('legacy add yields four prepared members and unknown provenance', JSON.stringify(after));
    after.baseProvenance = { name: 'old', id: 'different-snapshot', date: 'unknown', windowsBuild: 'unknown' };
    writeFileSync(f.journal, JSON.stringify(after));
    let refusal = '';
    try { await invoke('add'); } catch (error) { refusal = String(error); }
    if (initial.readyCount !== 3 || initial.members.filter((m: { phase: string }) => m.phase === 'prepared').length !== 3 || initial.baseProvenance?.id !== 'sim-snapshot-id' ||
        matching.readyCount !== 4 || matching.members.filter((m: { phase: string }) => m.phase === 'prepared').length !== 4 || matching.baseProvenance?.id !== 'sim-snapshot-id' ||
        !refusal.includes('Office snapshot differs from existing members') || JSON.parse(readFileSync(f.journal, 'utf8')).members.length !== 4)
      return simWorldFailure('normal up prepares three, matching add prepares four, and mismatched snapshot is refused without changing members', JSON.stringify({ initial, matching, refusal }));
    ctx.recorder.event('office.legacy-add', { ready: 4, provenance: 'unknown', mismatchRefused: true });
    return { ok: true };
  },
}];
