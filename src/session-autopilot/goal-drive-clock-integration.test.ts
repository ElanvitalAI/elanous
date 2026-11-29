import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAutopilot } from './autopilot.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const now = Date.parse('2026-11-25T09:10:00+09:00');
function pilot(seat: string) {
  const dir = mkdtempSync(join(tmpdir(), 'goal-clock-')); dirs.push(dir);
  const p = createAutopilot({ file: join(dir, 'state.json'), now: () => now, seat });
  p.set({ on: true, goal: 'test' }, 'slash');
  return p;
}
test('OP idle wake uses next KST :13/:43', () => {
  expect(pilot('OP').turnEnded({ selfInitiated: false, failed: false }).arm?.delayMs).toBe(3 * 60_000);
});
test('other seats retain existing cadence', () => {
  expect(pilot('TC').turnEnded({ selfInitiated: false, failed: false }).arm?.delayMs).toBe(30 * 60_000);
});
test('hold, existing wake and open-work precedence are preserved', () => {
  const p = pilot('OP');
  expect(p.turnEnded({ selfInitiated: false, failed: false, scheduledWakeAt: now + 60_000 }).arm).toBeNull();
  expect(p.turnEnded({ selfInitiated: false, failed: false, openWork: true }).arm?.delayMs).toBe(5 * 60_000);
  p.set({ on: true, hold: true }, 'tool');
  expect(p.turnEnded({ selfInitiated: false, failed: false }).arm).toBeNull();
});
