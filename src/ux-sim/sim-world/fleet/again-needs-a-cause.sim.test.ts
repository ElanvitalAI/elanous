import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { againVerdict, countedStarts } from '../../../kit/fleet-conductor/start-limit.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldScenarios } from './again-needs-a-cause.js';

test('a goal that ran three times today waits for its cause', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'again-'));
  try { expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event() {} } } as never)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('a line that names nothing, or is older than the last start, is not a cause', () => {
  const p = loadFleetConductorPolicy().placement.again, now = Date.parse('2026-12-24T12:00:00Z');
  const b = (h: number) => ({ at: new Date(now - h * 3_600_000).toISOString(), outcomes: [{ goal: 'G', class: 'no-change' as const, cause: 'no-change', reason: '', wallMin: null, peakRssMb: null, body: 'subagent' as const }] });
  const s = countedStarts({ a: b(5), b: b(4), c: b(3) }, p, now).get('G');
  const say = (h: number, cause: string) => againVerdict({ doctored: [{ at: new Date(now - h * 3_600_000).toISOString(), cause }] }, s, p);
  expect([say(1, 'unnamed'), say(1, ' '), say(4, 'no-change'), say(1, 'no-change')]).toEqual(['cause', 'cause', 'cause', 'go']);
  expect(say(1, 'host-lost')).toBe('cause');   // a lost server says nothing about the goal
  // Out of time twice and no room for the cut yet: it stays on its way, and is counted again once that start ended.
  const slow = { rows: s!.rows, outOfTime: 2 }, sent = (h: number) => againVerdict({ splitTried: new Date(now - h * 3_600_000).toISOString() }, slow, p);
  expect([againVerdict({}, slow, p), sent(1), sent(4), againVerdict({}, slow, p, true)]).toEqual(['cut', 'go', 'cause', 'cause']);
});
