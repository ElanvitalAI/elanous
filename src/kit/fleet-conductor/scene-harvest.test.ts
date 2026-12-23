import { expect, test } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorTestDir } from './conductor-test-dir.js';
import { liveDeps, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, registerManualShipBatch, type BatchGoalRow, type ConductorPorts } from './graph-nodes.js';
import type { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { nodeShipRound } from './ship-round.js';

test('live scene PR reader uses two reads and requires a complete file list', () => {
  const head = 'a'.repeat(40);
  let count = 2;
  let calls = 0;
  let failed = false;
  const sceneGh = ((args: string[]) => {
    calls++;
    expect(args[0]).toBe('api');
    const data = args.includes('--paginate') ? [[{ filename: 'src/example.ts' }, { filename: 'src/ux-sim/sim-world/fleet/example.ts' }]] : { head: { sha: head }, changed_files: count };
    return { ok: !failed, stdout: Buffer.from(JSON.stringify(data)), stderr: Buffer.alloc(0), exitCode: failed ? 1 : 0 };
  }) as typeof runGhCliWithResult;
  const d = liveDeps({ input: { vars: {} } } as Parameters<typeof liveDeps>[0], { sceneGh });
  expect(d.ports.scenePrFiles!(7)).toEqual({ head, files: ['src/example.ts', 'src/ux-sim/sim-world/fleet/example.ts'] });
  expect(calls).toBe(2);
  count = 3;
  expect(d.ports.scenePrFiles!(7)).toBeNull();
  count = 2; failed = true;
  expect(d.ports.scenePrFiles!(7)).toBeNull();
});

test('harvest records partial for product PR without a scene, without blocking either PR', async () => {
  const dir = conductorTestDir('scene-harvest-');
  try {
    const policy = loadFleetConductorPolicy();
    const files: Record<number, string[] | null> = { 101: ['src/example.ts'], 102: ['src/example.ts', 'src/ux-sim/sim-world/fleet/example.ts'], 103: ['docs/example.md'], 104: null };
    const ports = { hosts: () => ['worker'], preemptible: () => true,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 4 } }, envelopes: [1, 2, 3, 4].map(n => ({ id: `G${n}`, state: 'done', summary: `CAPSULE_SHIP G${n} branch=fleet/scene-g${n} head=${'a'.repeat(40)}` })) }),
      shipToHq: ({ goalId }: { goalId: string }) => ({ ok: true, pr: 100 + Number(goalId.slice(1)), head: 'a'.repeat(40) }),
      scenePrFiles: (pr: number) => files[pr] === null ? null : { head: 'a'.repeat(40), files: files[pr] },
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'scene-test' };
    expect(registerManualShipBatch(d, { id: 'b', host: 'worker', env: policy.ship.env, goals: [1, 2, 3, 4].map(n => ({ id: `G${n}`, title: `G${n}` })) })).toBe(true);
    nodeHarvest(d);
    const shipped = await nodeShipRound(d);
    expect(shipped.queued.sort()).toEqual([101, 102, 103, 104]);
    const goals = readLedger(d).goals as Record<string, any>;
    expect(goals.G1.sceneReview).toMatchObject({ pr: 101, way: 'partial' });
    expect(goals.G2.sceneReview).toMatchObject({ pr: 102, way: 'complete' });
    expect(goals.G3.sceneReview).toMatchObject({ pr: 103, way: 'not-required' });
    expect(goals.G4.sceneReview).toMatchObject({ pr: 104, way: 'unknown' });
    expect(goals.G1.sceneFollowup).toBe('LAND-REPAIR-101');
    expect(goals['LAND-REPAIR-101']).toMatchObject({ status: 'verified', repairHead: 'a'.repeat(40) });
    let sent: readonly BatchGoalRow[] = [];
    const placePorts = { ...ports, preemptible: () => false, accountPin: () => ({ account: null, why: 'sim' }),
      prView: () => ({ state: 'OPEN', isDraft: false, head: 'a'.repeat(40), branch: 'fleet/scene-g1', title: 'fleet: test' }),
      launch: (_host: string, _batch: string, rows: readonly BatchGoalRow[]) => { sent = rows; return { ok: true, detail: 'launched' }; },
    } as unknown as ConductorPorts;
    expect(nodePlace({ ...d, ports: placePorts }).outcome).toBe('placed');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.pr).toBe(101);
    expect(sent[0]?.goal).toContain("add the lines that check this cell's done conditions to its scene");
    nodeHarvest(d);
    expect(readLedger(d).goals.G1?.sceneFollowup).toBe('LAND-REPAIR-101');
    const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events).toContainEqual(expect.objectContaining({ kind: 'implementation-scene', cell: 'G1', pr: 101, way: 'partial' }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a partial waits for an existing repair and is reconsidered after it finishes', () => {
  const dir = conductorTestDir('scene-collision-');
  try {
    const policy = loadFleetConductorPolicy(), head = 'c'.repeat(40);
    const ports = { hosts: () => ['worker'], preemptible: () => true,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'DIRECT', state: 'done', summary: `CHILD_RESULT DIRECT pr=201 head=${head}` }] }),
      prView: () => ({ state: 'OPEN', isDraft: false, head, branch: 'fleet/direct', title: 'fleet: direct' }),
      scenePrFiles: () => ({ head, files: ['src/example.ts'] }),
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'collision-test' };
    expect(registerManualShipBatch(d, { id: 'b', host: 'worker', env: policy.ship.env, goals: [{ id: 'DIRECT', title: 'DIRECT' }] })).toBe(true);
    const ledger = readLedger(d);
    ledger.goals['LAND-REPAIR-201'] = { ...ledger.goals.DIRECT!, id: 'LAND-REPAIR-201', kind: 'land-repair', status: 'placed', title: 'existing repair' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    nodeHarvest(d);
    expect(readLedger(d).goals.DIRECT?.sceneFollowup).toBeUndefined();
    const finished = readLedger(d);
    finished.goals['LAND-REPAIR-201']!.status = 'done';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(finished));
    nodeHarvest(d);
    const after = readLedger(d);
    expect(after.goals['LAND-REPAIR-201']?.title).toBe('existing repair');
    expect(after.goals.DIRECT?.sceneFollowup).toBe('LAND-REPAIR-201-SCENE-DIRECT');
    expect(after.goals['LAND-REPAIR-201-SCENE-DIRECT']).toMatchObject({ status: 'verified', repairHead: head });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('landed partial PR is read only in the first harvest', () => {
  const dir = conductorTestDir('scene-landed-');
  try {
    const policy = loadFleetConductorPolicy();
    let reads = 0;
    const ports = { hosts: () => [], preemptible: () => true, prView: () => { reads++; return { state: 'MERGED', head: 'a'.repeat(40) }; },
      scenePrFiles: () => { reads++; return null; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'landed-test' };
    registerManualShipBatch(d, { id: 'b', host: 'worker', env: policy.ship.env, goals: [{ id: 'DIRECT', title: 'DIRECT' }] });
    const ledger = readLedger(d);
    Object.assign(ledger.goals.DIRECT!, { status: 'done', pr: 201, sceneReview: { pr: 201, head: 'a'.repeat(40), way: 'partial' } });
    ledger.goals['LAND-REPAIR-201'] = { ...ledger.goals.DIRECT!, id: 'LAND-REPAIR-201', kind: 'land-repair', status: 'done' };
    ledger.batches.b!.state = 'harvested';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    nodeHarvest(d);
    expect(readLedger(d).goals.DIRECT?.sceneFollowup).toBe('pr-closed');
    expect(reads).toBe(1);
    reads = 0;
    nodeHarvest(d);
    expect(reads).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('followup rechecks are bounded, unread waits, and complete or docs settle', () => {
  const dir = conductorTestDir('scene-budget-');
  try {
    const policy = loadFleetConductorPolicy();
    const head = 'a'.repeat(40);
    const calls: number[] = [];
    let mode: 'unread' | 'read' = 'unread';
    const ports = { hosts: () => [], preemptible: () => true,
      prView: (pr: number) => { calls.push(pr); return mode === 'unread' ? null : { state: 'OPEN', head }; },
      scenePrFiles: (pr: number) => ({ head, files: pr % 2 ? ['src/ux-sim/sim-world/fleet/example.ts'] : ['docs/example.md'] }),
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'budget-test' };
    registerManualShipBatch(d, { id: 'b', host: 'worker', env: policy.ship.env, goals: [1, 2, 3, 4].map(n => ({ id: `G${n}`, title: `G${n}` })) });
    const ledger = readLedger(d);
    for (let n = 1; n <= 4; n++) {
      const g = ledger.goals[`G${n}`]!;
      Object.assign(g, { status: 'done', pr: n, sceneReview: { pr: n, head, way: 'partial' } });
      ledger.goals[`LAND-REPAIR-${n}`] = { ...g, id: `LAND-REPAIR-${n}`, kind: 'land-repair', status: 'done' };
    }
    ledger.batches.b!.state = 'harvested';
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    nodeHarvest(d);
    expect(calls).toEqual([1, 2, 3]);
    calls.length = 0;
    nodeHarvest(d);
    expect(calls).toEqual([4]);
    calls.length = 0;
    mode = 'read';
    nodeHarvest({ ...d, now: new Date('2026-12-23T12:29:59Z') });
    expect(calls).toEqual([]);
    nodeHarvest({ ...d, now: new Date('2026-12-23T12:30:00Z') });
    expect(calls).toEqual([1, 2, 3]);
    const after = readLedger(d);
    expect(after.goals.G1?.sceneReview?.way).toBe('complete');
    expect(after.goals.G2?.sceneReview?.way).toBe('not-required');
    calls.length = 0;
    nodeHarvest({ ...d, now: new Date('2026-12-23T12:30:00Z') });
    expect(calls).toEqual([4]);
    calls.length = 0;
    nodeHarvest({ ...d, now: new Date('2026-12-23T12:31:00Z') });
    expect(calls).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('harvest reviews an already-open PR reported directly by an implementation goal', () => {
  const dir = conductorTestDir('scene-direct-');
  try {
    const policy = loadFleetConductorPolicy();
    const head = 'b'.repeat(40);
    const ports = { hosts: () => ['worker'], preemptible: () => true,
      readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'DIRECT', state: 'done', summary: `CHILD_RESULT DIRECT pr=201 head=${head}` }] }),
      prView: () => ({ state: 'OPEN', isDraft: false, head }),
      scenePrFiles: () => ({ head, files: ['src/example.ts'] }),
    } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'direct-test' };
    expect(registerManualShipBatch(d, { id: 'b', host: 'worker', env: policy.ship.env, goals: [{ id: 'DIRECT', title: 'DIRECT' }] })).toBe(true);
    nodeHarvest(d);
    expect(readLedger(d).goals.DIRECT?.sceneReview).toMatchObject({ pr: 201, way: 'partial' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
