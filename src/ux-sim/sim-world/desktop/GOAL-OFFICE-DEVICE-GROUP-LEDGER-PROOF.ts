import { Command } from 'commander';
import { join } from 'node:path';
import { registerOfficeCommands } from '../../../resource-ledger/office-cli.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { WorldActorEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { WorldActor } from '../../../resource-ledger/world-types.js';

const base = 'GOAL-OFFICE-DEVICE-GROUP-LEDGER-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = ['happy', 'duplicate', 'orphan'].map(edge => ({
  id: edge === 'happy' ? base : `${base}-${edge.toUpperCase()}`,
  title: `Office enrolment through the real ledger CLI: ${edge}`,
  async run(ctx) {
    const path = join(ctx.universeRoot, 'resource-ledger', 'events.jsonl');
    let output = '';
    const cli = new Command().exitOverride();
    registerOfficeCommands(cli, () => path, text => { output = text; });
    const run = async (...args: string[]) => {
      await cli.parseAsync(['office', ...args, '--json'], { from: 'user' });
      return JSON.parse(output);
    };
    await run('group', 'add', 'fixture-group', '--by', 'fixture-owner', '--tag', 'fixture-zone');
    for (let i = 0; i < 4; i++) await run('add', `fixture-device-${i}`, '--group', 'fixture-group',
      '--role', i === 0 ? 'sub-captain' : 'member', '--by', 'fixture-owner', '--tag', 'fixture-zone');
    if (edge === 'happy') {
      await run('tag', 'fixture-device-3', '--by', 'fixture-owner', '--tag', 'fixture-annex');
      const all: WorldActor[] = await run('list');
      const tagged: WorldActor[] = await run('list', '--tag', 'fixture-zone');
      const members: WorldActor[] = await run('list', '--group', 'fixture-group');
      ctx.recorder.event('office.roster', { all, tagged, members });
      if (all.filter(a => a.kind === 'office-group').length !== 1 || members.length !== 4 || tagged.length !== 4
        || members.filter(a => a.meta.role === 'sub-captain').length !== 1
        || members.filter(a => a.meta.role === 'member').length !== 3
        || tagged.some(a => a.id === 'fixture-device-3')) return simWorldFailure(JSON.stringify({ all, tagged, members }), 'Roster or tag query differs');
    } else if (edge === 'duplicate') {
      const before = readResourceLedger(path).length;
      let refused = false;
      try { await run('add', 'fixture-device-0', '--group', 'fixture-group', '--role', 'member', '--by', 'fixture-owner'); }
      catch (e) { refused = e instanceof Error && e.message === 'Duplicate device or group id'; }
      const after = readResourceLedger(path).length;
      ctx.recorder.event('office.duplicate', { refused, before, after });
      if (!refused || before !== after) return simWorldFailure(JSON.stringify({ refused, before, after }), 'Duplicate enrolment was not refused atomically');
    } else {
      // Synthetic out-of-band group removal at the real world-ledger door.
      recordWorldEvents([{ event: 'world-actor', at: new Date().toISOString(), by: 'fixture-owner',
        actor: { id: 'fixture-group', kind: 'office-group', mode: 'owner', declaredState: 'off' } }], path);
      const repair = await run('repair', '--by', 'fixture-owner');
      const devices: WorldActor[] = (await run('list')).filter((a: WorldActor) => a.kind === 'office-device');
      const again = await run('repair', '--by', 'fixture-owner');
      ctx.recorder.event('office.repair', { repair, devices, again });
      if (repair.applied !== 4 || devices.length !== 4 || again.applied !== 0
        || devices.some(a => a.meta.groupId !== null || a.meta.previousGroup !== 'fixture-group'
          || a.meta.repair !== 'needs-group' || a.meta.role !== 'member')
        || repair.rows.some((r: WorldActorEvent) => r.actor.meta?.repairReason !== 'group-removed'))
        return simWorldFailure(JSON.stringify({ repair, devices, again }), 'Orphans lack durable repair and handoff rows');
    }
    return { ok: true };
  },
}));
