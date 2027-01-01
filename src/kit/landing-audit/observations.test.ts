import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { actedPrsSince, candidateRows, loadAuditPolicy, refusalRows } from './index.js';
import { ENDED_ELSEWHERE } from '../../land-graph/train/ended-prs.js';
import { mainLandRates, oldHoldActs } from './observations.js';
const policy = loadAuditPolicy();
const now = Date.parse('2026-12-22T01:00:00Z');
const at = '2026-12-22T00:30:00Z';
test('main history splits mixed lanes, deduplicates commits and preserves unmeasured attribution', () => {
  const row = (sha: string, body: string, date = at, subject = 'repair (#1)') => `\x1e${sha}\x1f${date}\x1f${subject}\x1f${body}\n`;
  const data = row('train', 'Land-Path: train') + row('train', 'Land-Path: train') + row('hand', 'Land-Path: direct')
    + row('old', 'Land-Path: direct', '2026-12-21T00:00:00Z') + row('unknown', '') + row('ambiguous', 'Land-Path: train\nLand-Path: direct')
    + row('maintenance', '', at, 'maintenance');
  expect(mainLandRates(now, policy, { git: () => data })).toEqual({ total: 4, train: 1, hand: 1, unknown: 2 });
  expect(mainLandRates(now, policy, { git: () => '' })).toEqual({ total: 0, train: 0, hand: 0, unknown: 0 });
  expect(mainLandRates(now, policy, { git: () => 'broken' })).toBeNull();
});
test('main history includes the start of the hour and excludes its end', () => {
  const row = (sha: string, date: string) => `\x1e${sha}\x1f${date}\x1frepair (#1)\x1fLand-Path: train\n`;
  const history = row('before', '2026-12-21T23:59:59Z') + row('start', '2026-12-22T00:00:00Z')
    + row('end', '2026-12-22T01:00:00Z');
  expect(mainLandRates(now, policy, { git: () => history })).toEqual({ total: 1, train: 1, hand: 0, unknown: 0 });
});
test('land attribution uses the relocated runtime policy', () => {
  const root = mkdtempSync(join(tmpdir(), 'landing-attribution-'));
  const previous = process.env.ELANOUS_RUNTIME_ROOT;
  try {
    mkdirSync(join(root, 'graphs', 'policies'), { recursive: true });
    writeFileSync(join(root, 'graphs', 'policies', 'land-attribution.yaml'), 'paths:\n  train: custom-train\n  direct: custom-direct\n');
    process.env.ELANOUS_RUNTIME_ROOT = root;
    const history = `\x1eabc\x1f${at}\x1frepair (#1)\x1fLand-Path: custom-train\n`;
    expect(mainLandRates(now, policy, { git: () => history })).toEqual({ total: 1, train: 1, hand: 0, unknown: 0 });
    writeFileSync(join(root, 'graphs', 'policies', 'land-attribution.yaml'), 'paths:\n  train: other-train\n  direct: custom-train\n');
    expect(mainLandRates(now, policy, { git: () => history })).toEqual({ total: 1, train: 0, hand: 1, unknown: 0 });
    expect(mainLandRates(now, policy, { git: () => null })).toBeNull();
    rmSync(join(root, 'graphs', 'policies', 'land-attribution.yaml'));
    expect(() => mainLandRates(now, policy, { git: () => history })).toThrow();
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_RUNTIME_ROOT;
    else process.env.ELANOUS_RUNTIME_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('hold decisions and ended-elsewhere drops do not count as consumed acts', () => {
  const rows = [
    { at, event: 'decision', action: 'hold', pr: 1 },
    { at, event: 'train.unpark-drop', why: ENDED_ELSEWHERE, pr: 2 },
    { at, event: 'train.landed', pr: 3 },
  ];
  expect([...actedPrsSince(rows, [], now - 3_600_000)]).toEqual([3]);
});

test('skip rules come from policy; review refusals remain ranked candidates', () => {
  const ledger = [
    { event: 'decision', at, pr: 1, action: 'skip', cls: 'custom-hold', why: 'policy-only reason' },
    { event: 'decision', at, pr: 2, action: 'refuse', cls: 'review-must-fix', why: 'held: review fail' },
  ];
  const rows = refusalRows([], ledger, now - 3_600_000, now);
  expect(candidateRows(rows, [], ledger, policy).rows.length).toBe(2);
  const custom = { ...policy, skipped: [{ id: 'hold' as const, cls: ['custom-hold'], text: [] }] };
  const result = candidateRows(rows, [], ledger, custom);
  expect(result.excluded).toEqual({ hold: 1 });
  expect(result.rows.map(r => r.cls)).toEqual(['review-must-fix']);
});

// 2026-12-30: 785 holds stood, 778 of them older than an hour, 644 set by one seat. One message per hold would have flooded it.
test('a setter of many old holds gets one message a day, with the count and its oldest few', () => {
  const root = mkdtempSync(join(tmpdir(), 'old-holds-'));
  try {
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    const holds: Record<string, { by: string; at: string; reason: string }> = {};
    for (let pr = 1; pr <= 600; pr++) holds[pr] = { by: 'MANY', at: new Date(now - (policy.hold_age_min! + pr) * 60_000).toISOString(), reason: 'r' };
    holds[900] = { by: 'ONE', at: new Date(now - (policy.hold_age_min! + 1) * 60_000).toISOString(), reason: 'r' };
    holds[901] = { by: 'FRESH', at: new Date(now - 60_000).toISOString(), reason: 'r' };
    writeFileSync(join(root, 'land-graph', 'holds.json'), JSON.stringify(holds));
    const acts = oldHoldActs(root, now, policy, []);
    expect(acts.map(a => [a.owner, a.pr])).toEqual([['MANY', 600], ['ONE', 900]]);
    const body = acts[0]!.argv.at(-1)!;
    expect(body).toContain('600 of your holds');
    expect(body).toContain('#600 #599 #598 #597 #596');
    expect(body).not.toContain('#595');
    // told today: not again today; tomorrow once more
    const told = [{ acts: acts.map(a => ({ ...a, rc: 0 })) }] as never;
    expect(oldHoldActs(root, now + 60_000, policy, told)).toEqual([]);
    expect(oldHoldActs(root, now + 24 * 3_600_000, policy, told).map(a => a.owner)).toEqual(['MANY', 'ONE', 'FRESH']); // a day later the fresh hold is old too
  } finally { rmSync(root, { recursive: true, force: true }); }
});
