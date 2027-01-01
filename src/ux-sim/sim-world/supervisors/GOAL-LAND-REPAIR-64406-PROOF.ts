import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGuestsHoursCommands } from '../../../cli/guests-hours-cli.js';
import { guestsStatus } from '../../../device-door/guest-day.js';
import { simWorldScenarios as guestDayScenarios } from './GUEST-DAY-BY-THE-CLOCK-ENTRY.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64406-PROOF',
  title: 'Guest hours entry has no case collision and status reports unscheduled closing time',
  async run(ctx) {
    const emptyRoot = join(ctx.universeRoot, 'goal-land-repair-64406-empty');
    mkdirSync(emptyRoot, { recursive: true });
    const status = guestsStatus(emptyRoot, new Date(2026, 11, 30, 17, 0, 0, 0).getTime());
    if (status !== 'Guests are not here.') {
      return simWorldFailure(`Expected non-guest status message; observed ${status}`);
    }

    const cmd = new Command();
    registerGuestsHoursCommands(cmd);
    const guests = cmd.commands.find((c) => c.name() === 'guests');
    assert.ok(guests, 'Expected guests command to be registered');
    assert.ok(typeof (guests as unknown as { _actionHandler?: unknown })._actionHandler === 'function', 'Expected guests default status action to be registered even without injected deps');

    const result = await guestDayScenarios[0]!.run(ctx);
    if (!result.ok) return result;
    ctx.recorder.event('guest-day.proof.checked', { statusChecked: true, sceneId: 'GUEST-DAY-BY-THE-CLOCK' });
    return { ok: true };
  },
}];
