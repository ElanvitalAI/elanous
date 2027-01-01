import { expect, test } from 'bun:test';
import { writeGoal } from './index.js';
import { enqueueUndoMeasurement } from '../undo-records/measurement-goal.js';
import { goalHeading } from '../../worker/goal-heading.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { conductorTestDir } from './conductor-test-dir.js';
import { liveDeps, loadFleetConductorPolicy, nodeHarvest, nodePlace, readLedger, registerManualShipBatch, type BatchGoalRow, type ConductorPorts } from './graph-nodes.js';
import type { runGhCliWithResult } from '../../git-fs/gh-cli.js';
import { nodeShipRound } from './ship-round.js';
import { proveUndoShipment } from '../../ux-sim/sim-world/supervisors/goal-case-repair-b044d247-22348-1-proof.js';

test('undo measurement goals ship and invalid headingless goals are refused', async () => {
  const dir = conductorTestDir('undo-shipment-');
  try { await proveUndoShipment(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('shipment carries the goal heading and remains eligible for a same-head pregate', async () => {
  const dir = conductorTestDir('ship-heading-pregate-');
  try {
    const sent: { title: string; pregateEligible?: boolean }[] = [];
    const ports = { shipToHq: (input: { title: string; pregateEligible?: boolean }) => { sent.push(input); return { ok: true, pr: 101, head: 'a'.repeat(40) }; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy: loadFleetConductorPolicy(), ports, runId: 'heading-pregate' };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
      goals: { CELL: {
        id: 'CELL', version: '0.4.29', kind: 'implement', world: 'supervisors', priority: 'P1',
        title: 'Board title', done: 'works', route: 'goal', why: '', status: 'ship',
        at: d.now.toISOString(), triedHosts: [], goal: '# Authored heading', summary: 'finished',
        ship: { host: 'worker', branch: 'fleet/cell', tries: 0 },
      } }, batches: {}, pregates: {},
    }));
    await nodeShipRound(d);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe('Authored heading');
    expect(sent[0]?.pregateEligible).toBe(true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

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
    const registered = readLedger(d);
    for (let n = 1; n <= 4; n++) registered.goals[`G${n}`]!.goal = `# Goal ${n}`;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(registered));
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

test('persisted undo measurement ships with its stored title', async () => {
  const dir = conductorTestDir('undo-heading-');
  try {
    const sent: string[] = [];
    const ports = { shipToHq: ({ title }: { title: string }) => { sent.push(title); return { ok: true, pr: 101, head: 'a'.repeat(40) }; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy: loadFleetConductorPolicy(), ports, runId: 'undo-heading' };
    const unit = 'UNDO-MEASURE-0123456789abcdef01234567';
    const id = `ELAN-JUDGE-UNDO-MEASURE-${unit.toUpperCase()}`;
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: { id, external: true, version: '0.5.2', kind: 'implement', world: 'supervisors', priority: 'P0', title: unit, done: 'works', route: 'goal', why: '', status: 'ship', at: d.now.toISOString(), triedHosts: [], goal: `${unit}\nMeasure the missing undo records`, summary: 'finished', ship: { host: 'worker', branch: 'capsule/26df2812-c54', tries: 0 } } }, batches: {}, pregates: {} }));
    const result = await nodeShipRound(d);
    expect(sent).toEqual([unit]);
    expect(result.shipped[id]).toBe('#101');
    expect(result.queued).toEqual([101]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('generated and legacy sim-scene goals ship with the correct heading; unsafe fallbacks are refused', async () => {
  const dir = conductorTestDir('sim-scene-heading-');
  try {
    const policy = loadFleetConductorPolicy();
    const sent: string[] = [];
    const ports = { shipToHq: ({ title }: { title: string }) => { sent.push(title); return { ok: true, pr: 101, head: 'a'.repeat(40) }; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'sim-heading' };
    const candidate = { id: 'CELL', version: '0.5.1', priority: 'P0', title: 'Board title', done: 'works', kind: 'sim-scene' as const, world: 'supervisors' };
    const generated = writeGoal(candidate, 'brief', policy);
    expect(generated.startsWith('# Board title\n')).toBe(true);
    const goals = [
      ['GEN', generated, 'Board title'],
      ['LEGACY', 'SIM-SCENE LEGACY — old template', 'Legacy title'],
      ['AUTH', 'SIM-SCENE AUTH — old template\n\n# Authored title', 'Board title'],
      ['ARBITRARY', 'no heading', 'Board title'],
      ['INVALID', 'SIM-SCENE INVALID — old template', 'none'],
      ['WRONG', 'SIM-SCENE OTHER — old template', 'Board title'],
    ];
    const rows = Object.fromEntries(goals.map(([id, goal, title]) => [id!, { ...candidate, id, title, goal, status: 'ship', at: d.now.toISOString(), triedHosts: [], summary: 'finished', ship: { host: 'worker', branch: 'fleet/cell', tries: 0 } }]));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: rows, batches: {}, pregates: {} }));
    const result = await nodeShipRound(d);
    expect(sent).toEqual(['Board title', 'Legacy title', 'Authored title']);
    expect(result.queued).toEqual([101]);
    expect(result.shipped.ARBITRARY).toContain('Goal heading is missing');
    const second = await nodeShipRound(d);
    expect(second.shipped.INVALID).toContain('Goal heading is missing');
    expect(second.shipped.WRONG).toContain('Goal heading is missing');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('legacy undo fallback requires a matching conductor ID and complete goal text', async () => {
  const dir = conductorTestDir('undo-legacy-validation-');
  try {
    const sent: string[] = [];
    const ports = { shipToHq: ({ title }: { title: string }) => { sent.push(title); return { ok: true, pr: 101, head: 'a'.repeat(40) }; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy: loadFleetConductorPolicy(), ports, runId: 'undo-validation' };
    const base = { version: '0.5.2', priority: 'P0', kind: 'implement' as const, world: 'ops', done: 'done', route: 'goal' as const, why: '', status: 'ship' as const, at: d.now.toISOString(), triedHosts: [] as string[], summary: 'finished', ship: { host: 'worker', branch: 'fleet/undo', tries: 0 }, title: 'Legacy title' };
    const text = 'UNDO-MEASURE-0123456789abcdef01234567\nMeasure the missing undo records for board cell CELL, rows C1.';
    const wrong = 'ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-FEDCBA9876543210FEDCBA98';
    const malformed = 'ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-0123456789ABCDEF01234567';
    const goals = { [wrong]: { ...base, id: wrong, goal: text }, [malformed]: { ...base, id: malformed, goal: text + ' unexpected' } };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    const first = await nodeShipRound(d);
    const second = await nodeShipRound(d);
    expect(sent).toEqual([]);
    expect({ ...first.shipped, ...second.shipped }[wrong]).toContain('Goal heading is missing');
    expect({ ...first.shipped, ...second.shipped }[malformed]).toContain('Goal heading is missing');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('generated and legacy undo-measurement goals ship with the right heading while unrelated headingless goals are refused', async () => {
  const dir = conductorTestDir('undo-measure-heading-');
  try {
    const policy = loadFleetConductorPolicy();
    const stateRoot = join(dir, 'state');
    expect(enqueueUndoMeasurement(stateRoot, { cell: 'CELL-UNDO', rows: ['C1', 'E1'] })).toBe(true);
    expect(enqueueUndoMeasurement(stateRoot, { cell: 'CELL-UNDO', rows: ['C1', 'E1', 'U1'] })).toBe(true);
    const enqueued = readLedger({ dir: join(stateRoot, 'loop-agents', 'fleet-conductor') });
    const enqueuedRows = Object.values(enqueued.goals);
    expect(enqueuedRows).toHaveLength(1);
    expect(goalHeading(enqueuedRows[0]?.goal)).toBe('Measure missing undo records for CELL-UNDO');
    expect(enqueuedRows[0]?.goal).toContain('Measure the missing undo records for board cell CELL-UNDO, rows C1, E1.');

    const sent: string[] = [];
    const ports = { shipToHq: ({ title }: { title: string }) => { sent.push(title); return { ok: true, pr: 100 + sent.length, head: 'a'.repeat(40) }; } } as unknown as ConductorPorts;
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy, ports, runId: 'undo-heading' };
    const base = { version: '0.5.2', priority: 'P0', kind: 'implement' as const, world: 'ops', done: 'Sealed undo records answer the judge', route: 'goal' as const, why: '', status: 'ship' as const, at: d.now.toISOString(), triedHosts: [] as string[], summary: 'finished', ship: { host: 'worker', branch: 'fleet/undo', tries: 0 } };
    const legacyId = 'ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-0123456789ABCDEF01234567';
    const authoredId = 'ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-FEDCBA9876543210FEDCBA98';
    const rows = {
      [legacyId]: { ...base, id: legacyId, title: 'Legacy undo measurement title', goal: 'UNDO-MEASURE-0123456789abcdef01234567\nMeasure the missing undo records for board cell CELL-1, rows C1.' },
      [authoredId]: { ...base, id: authoredId, title: 'Stored board title', goal: 'UNDO-MEASURE-fedcba9876543210fedcba98\n# Authored undo measurement heading\nMeasure the missing undo records for board cell CELL-2, rows E1.' },
      ARBITRARY: { ...base, id: 'ARBITRARY', title: 'Board title', goal: 'no heading' },
      INVALID: { ...base, id: 'INVALID', title: 'none', goal: 'UNDO-MEASURE-111111111111111111111111\nMeasure the missing undo records for board cell CELL-3, rows U1.' },
    };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: rows, batches: {}, pregates: {} }));
    const result = await nodeShipRound(d);
    const second = await nodeShipRound(d);
    const shipped = { ...result.shipped, ...second.shipped };
    expect(sent).toEqual(['Legacy undo measurement title', 'Authored undo measurement heading']);
    expect(result.queued).toEqual([101, 102]);
    expect(shipped[legacyId]).toBe('#101');
    expect(shipped[authoredId]).toBe('#102');
    expect(shipped.ARBITRARY).toContain('Goal heading is missing');
    expect(shipped.INVALID).toContain('Goal heading is missing');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
