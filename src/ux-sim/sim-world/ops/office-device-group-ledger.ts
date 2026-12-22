// OFFICE-DEVICE-GROUP-LEDGER — Office device-group ledger: 1 group, 4 devices, sub-captain/member roles, tag query CLI --json
import { Command } from 'commander';
import { join } from 'node:path';
import { registerOfficeCommands } from '../../../resource-ledger/office-cli.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import type { WorldActorEvent } from '../../../resource-ledger/world-ledger-events.js';
import type { WorldActor } from '../../../resource-ledger/world-types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'OFFICE-DEVICE-GROUP-LEDGER',
    title: 'Office device-group ledger: 1 group, 4 devices, sub-captain/member roles, tag query CLI --json',
    async run(ctx) {
      const path = join(ctx.universeRoot, 'resource-ledger', 'events.jsonl');
      let output = '';
      const cli = new Command().exitOverride();
      registerOfficeCommands(cli, () => path, text => { output = text; });
      const run = async (...args: string[]) => {
        output = '';
        await cli.parseAsync(['office', ...args, '--json'], { from: 'user' });
        return JSON.parse(output);
      };

      await run('group', 'add', 'sim-group', '--by', 'sim-owner', '--tag', 'sim-zone-a');
      for (let i = 0; i < 4; i++) {
        await run(
          'add',
          `sim-dev-${i}`,
          '--group',
          'sim-group',
          '--role',
          i === 0 ? 'sub-captain' : 'member',
          '--by',
          'sim-owner',
          '--tag',
          'sim-zone-a',
        );
      }
      await run('tag', 'sim-dev-3', '--by', 'sim-owner', '--tag', 'sim-zone-b');

      const all: WorldActor[] = await run('list');
      const members: WorldActor[] = await run('list', '--group', 'sim-group');
      const zoneA: WorldActor[] = await run('list', '--tag', 'sim-zone-a');
      const zoneB: WorldActor[] = await run('list', '--tag', 'sim-zone-b');

      const groups = all.filter(a => a.kind === 'office-group');
      const subCaptains = members.filter(a => a.meta.role === 'sub-captain');
      const regularMembers = members.filter(a => a.meta.role === 'member');
      if (
        groups.length !== 1 ||
        groups[0]?.id !== 'sim-group' ||
        members.length !== 4 ||
        subCaptains.length !== 1 ||
        subCaptains[0]?.id !== 'sim-dev-0' ||
        regularMembers.length !== 3 ||
        zoneA.length !== 4 ||
        zoneA.some(a => a.id === 'sim-dev-3') ||
        zoneB.length !== 1 ||
        zoneB[0]?.id !== 'sim-dev-3'
      ) {
        return simWorldFailure(JSON.stringify({ all, members, zoneA, zoneB }), 'Group/device/role/tag query mismatch');
      }

      const beforeDup = readResourceLedger(path).length;
      let dupRefused = false;
      try {
        await run('add', 'sim-dev-0', '--group', 'sim-group', '--role', 'member', '--by', 'sim-owner');
      } catch (err) {
        dupRefused = err instanceof Error && err.message === 'Duplicate device or group id';
      }
      const afterDup = readResourceLedger(path).length;
      if (!dupRefused || beforeDup !== afterDup) {
        return simWorldFailure(JSON.stringify({ dupRefused, beforeDup, afterDup }), 'Duplicate device id was not refused atomically');
      }

      recordWorldEvents([{
        event: 'world-actor',
        at: new Date().toISOString(),
        by: 'sim-owner',
        actor: { id: 'sim-group', kind: 'office-group', mode: 'owner', declaredState: 'off' },
      }], path);
      const repair = await run('repair', '--by', 'sim-owner');
      const devicesAfterRepair: WorldActor[] = (await run('list')).filter((a: WorldActor) => a.kind === 'office-device');
      const repairAgain = await run('repair', '--by', 'sim-owner');
      if (
        repair.applied !== 4 ||
        devicesAfterRepair.length !== 4 ||
        repairAgain.applied !== 0 ||
        devicesAfterRepair.some(a =>
          a.meta.groupId !== null ||
          a.meta.previousGroup !== 'sim-group' ||
          a.meta.repair !== 'needs-group' ||
          a.meta.role !== 'member'
        ) ||
        repair.rows.some((r: WorldActorEvent) => r.actor.meta?.repairReason !== 'group-removed')
      ) {
        return simWorldFailure(JSON.stringify({ repair, devicesAfterRepair, repairAgain }), 'Orphan device repair mismatch');
      }

      ctx.recorder.event('office.ledger', {
        groups: groups.length,
        devices: members.length,
        subCaptains: subCaptains.length,
        members: regularMembers.length,
        zoneA: zoneA.length,
        zoneB: zoneB.length,
        dupRefused,
        repaired: repair.applied,
      });
      ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 11 });
      return { ok: true };
    },
  },
];
