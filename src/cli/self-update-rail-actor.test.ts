// RAIL-ACTOR-LEDGER — the scheduled update service installed before the rail ledger (no ELANOUS_ACTOR in its plist/unit) is not
// refused: its call shape (`self-update --restart --alert` · `--catch-up --seat <s> --restart --alert`) names the fallback actor.
// Expectations are literals (rule 11).
import { expect, test } from 'bun:test';
import { selfUpdateFallbackActor } from './self-update.js';
import { updateCommand } from './update-auto.js';

test('the scheduled unit commands carry --alert (the unattended-run flag the fallback keys on)', () => {
  expect(updateCommand().slice(-3)).toEqual(['self-update', '--restart', '--alert']);
  expect(updateCommand({ seat: 'OP' }).slice(-6)).toEqual(['self-update', '--catch-up', '--seat', 'OP', '--restart', '--alert']);
});

test('fallback actor: --alert or --auto → AUTO-UPDATE · a plain human call → none (the door still refuses an actor-less script)', () => {
  expect(selfUpdateFallbackActor({ alert: true })).toBe('AUTO-UPDATE');
  expect(selfUpdateFallbackActor({ auto: true })).toBe('AUTO-UPDATE');
  expect(selfUpdateFallbackActor({})).toBe(null);
  expect(selfUpdateFallbackActor({ alert: false, auto: false })).toBe(null);
});
