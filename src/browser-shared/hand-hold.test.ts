import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handHold, handStopFile, handTurnHeaders, handTurnOf, personContinues, personSaid, saidAt, writeHandStop } from './hand-hold.js';

const roots: string[] = [];
const place = () => { const root = mkdtempSync(join(tmpdir(), 'hand-hold-')); roots.push(root); return root; };
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('the page can only make a message older than its arrival', () => {
  expect(saidAt(1000, { at: 900, sent: 900 })).toBe(900);
  expect(saidAt(1000, { at: 5000, sent: 5000 })).toBe(1000); // a clock that is ahead
  expect(saidAt(1000, { at: 5000, sent: 5600 })).toBe(400); // ahead, and it waited 600 on the page
  for (const typed of [undefined, null, {}, { at: 900 }, { at: 950, sent: 900 }, { at: '900', sent: 900 }, { at: Infinity, sent: Infinity }]) expect(saidAt(1000, typed)).toBeUndefined();
});

test('who goes on after the stop', () => {
  const root = place();
  expect(handHold(root).held).toBe(false);
  writeHandStop(root, 'tray');
  const stop = Date.now(), before = { begunAt: stop - 1000, said: true }, clock = { begunAt: stop + 1000, said: false }, person = { begunAt: stop + 1000, said: true };
  const held = () => [before, clock, person].map(turn => handHold(root, turn).held);
  expect([handHold(root).held, handHold(root, before).held, handHold(root, clock).held]).toEqual([true, true, true]);
  personSaid(root, stop - 1000);
  expect(handHold(root, clock).held).toBe(true);
  expect(handHold(root, person).held).toBe(false);
  expect(held()).toEqual([true, true, false]); // it began by itself, not after the message
  expect(handHold(root, { begunAt: stop + 1001, said: false }).held).toBe(false);
  expect(handHold(root).held).toBe(true); // no turn: only Continue
  personContinues(root);
  expect([...held(), handHold(root).held]).toEqual([false, false, false, false]);
  writeHandStop(root, 'cli');
  expect(handHold(root, { begunAt: 0, said: true }).held).toBe(true);
  writeFileSync(handStopFile(root), '{"holds":true}');
  expect(handHold(root, person).held).toBe(true);
});

test('the turn goes to the app in headers and a future time is cut to now', () => {
  expect(handTurnOf(handTurnHeaders({ begunAt: 5, said: true }))).toEqual({ begunAt: 5, said: true });
  expect(handTurnOf({})).toBeUndefined();
  expect(handTurnOf({ 'x-elanous-turn-begun': '99999999999999' })!.begunAt).toBeLessThanOrEqual(Date.now());
});
