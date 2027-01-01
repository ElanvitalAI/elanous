import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readCheckpointState } from './graph-nodes.js';
import { mergeBoards, pickCandidates } from './index.js';
import { world } from '../../ux-sim/sim-world/fleet/CONDUCTOR-LENDS-A-CHUNK.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/fleet/one-job-conductor-recovery.js';

const HOUR_MS = 60 * 60_000;
const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
const sha = (n: number): string => n.toString(16).padStart(40, '0');
const oneCaptain = 1;

test('ONE-JOB-CONDUCTOR-RECOVERY scene proves roster-ordered completion across a one-hour outage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'one-job-conductor-recovery-'));
  try {
    const events: Array<{ name: string; data: unknown }> = [];
    const scenario = simWorldScenarios.find(s => s.id === 'ONE-JOB-CONDUCTOR-RECOVERY');
    expect(scenario).toBeDefined();
    const res = await scenario!.run({
      universeRoot: root,
      seed: 1,
      recorder: { event: (name: string, data: unknown) => { events.push({ name, data }); } },
    } as never);
    expect(res).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]!.name).toBe('conductor-recovery');
    expect(events[0]!.data).toMatchObject({
      picked: ['CELL-0', 'CELL-1', 'ORDINARY'],
      begun: 1,
      cpGoals: ['CELL-0', 'CELL-1'],
      over: { pieces: 2, results: 2, green: 2, captains: oneCaptain },
    });

    const expectJson = JSON.parse(
      readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/fleet/one-job-conductor-recovery.json'), 'utf8'),
    ) as { entries: Record<string, { expect: string }> };
    expect(expectJson.entries['fleet/ONE-JOB-CONDUCTOR-RECOVERY']?.expect).toBe('green');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('repeated outage ticks keep one reserved chunk and resume once after hosts return', async () => {
  const root = mkdtempSync(join(tmpdir(), 'one-job-conductor-repeat-'));
  try {
    const says = (i: number) => (i < 2 ? { settled: 'taken', head: sha(100 + i) } : null);
    const a = world(root, 'repeat', says);
    a.w.hosts = [];
    await a.loop();
    await a.loop();
    expect(a.w.begun).toEqual([]);
    const reserved = a.rows().map(r => r.batch);
    expect(reserved).toHaveLength(1);

    const resumed = world(root, 'repeat', says, { resume: true });
    resumed.w.now = a.w.now + HOUR_MS;
    expect(resumed.rows().map(r => r.batch)).toEqual(reserved);
    const [first, second] = await Promise.all([resumed.whole(), resumed.loop()]);
    expect(second.waits).toBe('another process carries the chunk');
    expect(first.over).toMatchObject({ pieces: 2, results: 2, captains: oneCaptain });
    expect(resumed.w.begun).toHaveLength(1);
    expect(resumed.w.told).toBe(`CELL-0\t끝남\t${sha(100)}\nCELL-1\t끝남\t${sha(101)}\n`);
    expect(Object.keys(readCheckpointState(resumed.d()).goals)).toEqual(['CELL-0', 'CELL-1']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);

test('unsettled work during recovery is never recorded as finished and empty roster limits return empty', async () => {
  const policy = loadFleetConductorPolicy();
  const rank = new Map<string, number>([['CELL-0', 0], ['CELL-1', 1]]);
  const zeroPicked = mergeBoards([
    pickCandidates('0.4.12', [
      { id: 'CELL-1', priority: 'P1', status: 'yellow', title: 'CELL-1 title', doneCriterion: 'CELL-1 works' },
      { id: 'CELL-0', priority: 'P1', status: 'yellow', title: 'CELL-0 title', doneCriterion: 'CELL-0 works' },
    ], new Set(), policy, 0, Date.parse('2026-12-24T01:00:00Z'), rank),
  ], policy, 0, rank);
  expect(zeroPicked).toEqual([]);

  const root = mkdtempSync(join(tmpdir(), 'one-job-conductor-partial-'));
  try {
    const partialSays = (i: number) => (i === 0 ? { settled: 'taken', head: sha(200) } : null);
    const a = world(root, 'partial', partialSays);
    a.w.hosts = [];
    await a.loop();
    expect(a.w.begun).toEqual([]);

    const resumed = world(root, 'partial', partialSays, { resume: true });
    resumed.w.now = a.w.now + HOUR_MS;
    const done = await resumed.whole();
    expect(done.over).toMatchObject({ pieces: 2, results: 1 });
    expect(resumed.w.told).toBe(`CELL-0\t끝남\t${sha(200)}\n`);
    expect(Object.keys(readCheckpointState(resumed.d()).goals)).toEqual(['CELL-0']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
