// LAND-CAPACITY-AUTOSCALE ②: the merge-race retry (src/land-graph/merge-race.ts). Literal expectations (OPS-RULES 11) — the land
// command texts are the 12-02 land-run receipts' own lines (#41609 · #41951), not built from the product's constants.
import { describe, expect, test } from 'bun:test';
import { classifyLandExit } from './land-graph.js';
import { isMergeRace, preflightMain, retryMergeRace, type MergeRaceIo } from './merge-race.js';

const M0 = '2b6c639e0493d83e8cc0c374151a90eb73285653';
const M1 = '917838c80143aaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HEAD = '18bdc01abe1beca4c76cecef1211d5e5c29cbe4f';
const RACE = [
  'OK stale-base-revert: none (merge-base 917838c80143)',
  `RATCHET_PREFLIGHT result=passed main=${M0} head=${HEAD} integ=0a36b63d0c7f59fd8bd94142333ea28ae6b4c1b3 exitCode=0 host=msb1`,
  `TSC_PREFLIGHT result=passed main=${M0} head=${HEAD} integ=b18e9a841e6d53785ff88d666356dd44b1f8a7a3 new_errors=0 head_rc=2 baseCache=miss host=msb1 secs=213`,
  '✓ isolation-gate(merge result c4b4d474e2) PASS',
  'STOP merge rc=1',
  '',
  'GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)',
  '[gh] pr merge FAILED rc=1',
].join('\n');
const PR = { number: 41951, head: HEAD, files: ['src/land-graph/a.ts', 'src/land-graph/a.test.ts'] };
const POL = { retries: 3, gapSec: 10, lockWaitSec: 600 };

function io(o: Partial<{ merges: Array<{ ok: boolean; text: string }>; main: string | null; changed: string[] | null; hold: string | null; lock: boolean; merged: boolean }> = {}) {
  const log: string[] = [];
  let held = false;
  const merges = [...(o.merges ?? [{ ok: true, text: 'merged' }])];
  const x: MergeRaceIo = {
    lock: () => { if (o.lock === false) return null; if (held) throw new Error('lock taken twice'); held = true; log.push('lock'); return () => { held = false; log.push('unlock'); }; },
    sleep: async (ms) => { log.push(`sleep ${ms}`); },
    mainNow: () => (o.main === undefined ? M1 : o.main),
    changedFiles: (a, b) => { log.push(`diff ${a.slice(0, 6)}..${b.slice(0, 6)}`); return o.changed === undefined ? ['src/other.ts'] : o.changed; },
    hold: () => o.hold ?? null,
    merged: () => !!o.merged,
    merge: () => { log.push('merge'); return merges.shift() ?? { ok: false, text: 'GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)' }; },
  };
  return { x, log, held: () => held };
}

describe('LAND-CAPACITY-AUTOSCALE ② merge race', () => {
  test('recognises GitHub\'s base-moved race on rc 7 only (not a real conflict · not another rc)', () => {
    expect(isMergeRace(7, RACE)).toBe(true);
    expect(isMergeRace(7, 'STOP merge rc=1\nPull request is not mergeable: the merge commit cannot be cleanly created.')).toBe(false);
    expect(isMergeRace(6, RACE)).toBe(false);
    expect(preflightMain(RACE)).toBe(M0);
    expect(preflightMain('STOP merge rc=1\nGraphQL: Base branch was modified.')).toBe(null);
  });

  test('a lost race on disjoint files → one serialised merge-only retry → rc 0 in the same job', async () => {
    const w = io();
    const r = await retryMergeRace({ rc: 7, text: RACE }, PR, POL, w.x);
    expect(r.rc).toBe(0);
    expect(r.attempts).toBe(1);
    expect(w.log).toEqual(['lock', 'sleep 10000', 'diff 2b6c63..917838', 'merge', 'unlock']);
    expect(r.text).toContain('OK MERGE_RACE merged on try 1');
    expect(classifyLandExit(r.rc, r.text)).toBe(null);
    expect(w.held()).toBe(false);
  });

  test('the race again → the next try waits longer (k × gap) · spent → rc 7 (the tick re-runs, as before)', async () => {
    const lost = { ok: false, text: 'GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)' };
    const w = io({ merges: [lost, lost, lost] });
    const r = await retryMergeRace({ rc: 7, text: RACE }, PR, POL, w.x);
    expect(r.rc).toBe(7);
    expect(r.attempts).toBe(3);
    expect(w.log.filter(l => l.startsWith('sleep'))).toEqual(['sleep 10000', 'sleep 20000', 'sleep 30000']);
    expect(r.text).toContain('STOP merge rc=1 · MERGE_RACE 3 merge retries spent');
    expect(classifyLandExit(r.rc, r.text)).toBe('merge-conflict');
  });

  test('main moved on the PR\'s own file → no retry (rc 7 · the tick re-runs the land on the new main)', async () => {
    const w = io({ changed: ['src/other.ts', 'src/land-graph/a.ts'] });
    const r = await retryMergeRace({ rc: 7, text: RACE }, PR, POL, w.x);
    expect(r.rc).toBe(7);
    expect(w.log).not.toContain('merge');
    expect(r.text).toContain("main moved on this PR's own files since the preflight (src/land-graph/a.ts)");
  });

  test('a veto that arrived during the land stops the retry with the land command\'s held line', async () => {
    const w = io({ hold: 'security-veto by JUD: secret-leak' });
    const r = await retryMergeRace({ rc: 7, text: RACE }, PR, POL, w.x);
    expect(r.rc).toBe(10);
    expect(w.log).not.toContain('merge');
    expect(classifyLandExit(r.rc, r.text)).toBe('held');
  });

  test('cannot prove what moved → no retry: no preflight main · unknown files · fetch failed · lock busy · off', async () => {
    const noMain = await retryMergeRace({ rc: 7, text: 'STOP merge rc=1\nGraphQL: Base branch was modified.' }, PR, POL, io().x);
    expect([noMain.rc, noMain.text.includes('no preflight main')]).toEqual([7, true]);
    const noFiles = await retryMergeRace({ rc: 7, text: RACE }, { ...PR, files: [] }, POL, io().x);
    expect([noFiles.rc, noFiles.text.includes('file list is unknown')]).toEqual([7, true]);
    const noFetch = io({ main: null });
    const f = await retryMergeRace({ rc: 7, text: RACE }, PR, POL, noFetch.x);
    expect([f.rc, noFetch.log.includes('merge')]).toEqual([7, false]);
    const busy = await retryMergeRace({ rc: 7, text: RACE }, PR, POL, io({ lock: false }).x);
    expect([busy.rc, busy.text.includes('merge lock busy 600s')]).toEqual([7, true]);
    const off = await retryMergeRace({ rc: 7, text: RACE }, PR, null, io().x);
    expect(off).toEqual({ rc: 7, text: RACE, attempts: 0 });
  });

  test('another failure is never retried (rc 0 · ratchet rc 6 untouched) · a merge that already went through → rc 0', async () => {
    expect(await retryMergeRace({ rc: 0, text: 'merged' }, PR, POL, io().x)).toEqual({ rc: 0, text: 'merged', attempts: 0 });
    expect((await retryMergeRace({ rc: 6, text: 'STOP preflight rc=1' }, PR, POL, io().x)).attempts).toBe(0);
    const w = io({ merged: true });
    const r = await retryMergeRace({ rc: 7, text: RACE }, PR, POL, w.x);
    expect([r.rc, w.log.includes('merge')]).toEqual([0, false]);
  });

  test('a retry that answers a real conflict stops at once (rc 7 · not retried again)', async () => {
    const w = io({ merges: [{ ok: false, text: 'Pull request is not mergeable: the merge commit cannot be cleanly created.' }] });
    const r = await retryMergeRace({ rc: 7, text: RACE }, PR, POL, w.x);
    expect([r.rc, r.attempts, w.log.filter(l => l === 'merge').length]).toEqual([7, 1, 1]);
  });
});
