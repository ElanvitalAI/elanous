import { describe, expect, test } from 'bun:test';
import { judgeQueueObservation, observeRequeuedCar } from './queue-patrol.js';
import { loadMemoryPolicy, rememberTreatment } from './memory-ledger.js';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serveQueue, type QueueLine } from '../../land-graph/train/queue.js';
import { emptyTrainResult } from '../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../land-graph/train/plan.js';

const line = JSON.stringify({ at: '2026-12-08T00:00:00.000Z', event: 'train.serve-done', cars: [17], landed: [], culprits: [], refused: [], requeued: [17] });
const observation = { line, door: 'train.jsonl', queued: new Set<number>(), inFlight: new Set<number>() };

describe('queue patrol', () => {
  test('retains the actual train evidence for a missing requeued car', () => {
    expect(observeRequeuedCar(observation, 17)).toEqual({
      signature: { zone: 'queue', antigen: 'car-left-queue', cause: 'unloaded', target: '17' },
      evidence: { observedAt: '2026-12-08T00:00:00.000Z', door: 'train.jsonl', line },
    });
  });

  test('reads a completion actually emitted by the train queue', async () => {
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
    const car: Car = { pr: 17, head: 'a'.repeat(40), files: ['src/example.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
    let queue: QueueLine[] = [{ pr: 17, note: 'test' }];
    let source = '';
    let savedQueue: QueueLine[] = [];
    await serveQueue({
      queue: {
        read: () => queue,
        take: prs => { queue = queue.filter(q => !prs.includes(q.pr)); },
        requeue: rows => { queue = [...rows, ...queue]; },
      },
      resolve: async () => ({ cars: [car], skipped: [] }),
      runTrain: async () => {
        const result = emptyTrainResult();
        result.status = 'done';
        result.sentBack.push({ pr: car.pr, why: 'unmeasured' });
        return result;
      },
      ledger: row => {
        if (row.event === 'train.serve-done') {
          source = JSON.stringify({ at: '2026-12-08T00:00:00.000Z', ...row });
          savedQueue = [...queue];
          queue = []; // synthetic loss after the real queue reinserted the row
        }
      },
      wait: async () => {}, stop: () => source !== '',
    }, policy);
    expect(savedQueue.map(q => q.pr)).toEqual([17]);
    expect(observeRequeuedCar({ line: source, door: 'train.jsonl', queued: new Set(), inFlight: new Set() }, 17))
      .toMatchObject({ signature: { target: '17' }, evidence: { line: source } });
  });

  test('rejects the original requeue after the real queue serves and lands that car', async () => {
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
    const car: Car = { pr: 17, head: 'a'.repeat(40), files: ['src/example.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' };
    let queue: QueueLine[] = [{ pr: 17, note: 'test' }];
    const completions: string[] = [];
    let firstQueue: number[] = [];
    let runs = 0;
    await serveQueue({
      queue: {
        read: () => queue,
        take: prs => { queue = queue.filter(q => !prs.includes(q.pr)); },
        requeue: rows => { queue = [...rows, ...queue]; },
      },
      resolve: async () => ({ cars: [car], skipped: [] }),
      runTrain: async () => {
        const result = emptyTrainResult();
        result.status = 'done';
        if (++runs === 1) result.sentBack.push({ pr: 17, why: 'unmeasured' });
        else result.landed.push({ pr: 17, head: car.head, train: 1 });
        return result;
      },
      ledger: row => {
        if (row.event !== 'train.serve-done') return;
        completions.push(JSON.stringify({ at: `2026-12-08T00:0${completions.length}:00.000Z`, ...row }));
        if (completions.length === 1) firstQueue = queue.map(q => q.pr);
      },
      wait: async () => {}, stop: () => completions.length === 2,
    }, policy);
    expect(firstQueue).toEqual([17]);
    expect(queue).toEqual([]);
    expect(completions).toHaveLength(2);
    const detected = observeRequeuedCar({ ...observation, line: completions[0]! }, 17)!;
    const row = rememberTreatment({ signature: detected.signature, treatment: { action: 'requeue', target: '17', undo: 'drop-row' }, reason: 'lost', simReplaySha: 'a'.repeat(40) }, { at: '2026-12-07T00:00:00Z', eventId: 'old-case', result: 'success' });
    expect(judgeQueueObservation({
      observation: detected, memory: [row], memoryPolicy: loadMemoryPolicy(), now: Date.parse('2026-12-08T00:02:00Z'),
      verifyReplay: sha => sha === 'a'.repeat(40),
      current: { queued: new Set(queue.map(q => q.pr)), inFlight: new Set(), completionRows: completions },
      treg: { policy: parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/immune.yaml'), 'utf8')), owner: 'TRAIN-MANAGER', target: { id: '17', classes: [] }, action: { id: 'requeue', destructive: false }, priorInWindow: [], priorInTick: 0 },
    })).toMatchObject({ kind: 'refused', reason: 'subsequently-landed' });
  });

  test('does not report a car already queued or in flight', () => {
    expect(observeRequeuedCar({ ...observation, queued: new Set([17]) }, 17)).toBeNull();
    expect(observeRequeuedCar({ ...observation, inFlight: new Set([17]) }, 17)).toBeNull();
    expect(observeRequeuedCar({ ...observation, inFlight: null }, 17)).toBeNull();
  });

  test('recalls a verified treatment and applies Treg to the current car', () => {
    const detected = observeRequeuedCar(observation, 17)!;
    const treatment = { action: 'requeue', target: 'old-car', undo: 'drop-row' };
    const seed = { signature: { ...detected.signature, target: 'old-car' }, treatment, reason: 'lost', simReplaySha: 'a'.repeat(40) };
    const row = rememberTreatment(seed, { at: '2026-12-07T00:00:00Z', eventId: 'old-case', result: 'success' });
    const args = {
      observation: detected, memory: [row], memoryPolicy: loadMemoryPolicy(), now: Date.parse('2026-12-08T00:00:00Z'),
      verifyReplay: (sha: string) => sha === 'a'.repeat(40),
      current: { queued: new Set<number>(), inFlight: new Set<number>() as ReadonlySet<number> | null, completionRows: [line] as string[] | null },
      treg: { policy: parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/immune.yaml'), 'utf8')), owner: 'TRAIN-MANAGER', target: { id: '17', classes: [] }, action: { id: 'requeue', destructive: false }, priorInWindow: [], priorInTick: 0 },
    };
    expect(judgeQueueObservation({ ...args, current: { ...args.current, completionRows: [] } })).toMatchObject({ kind: 'refused', reason: 'source-unavailable' });
    expect(judgeQueueObservation(args)).toMatchObject({ kind: 'approved', treatment: { action: 'requeue', target: '17', grade: 'auto' }, evidence: detected.evidence });
    const landedCurrent = { ...args.current, completionRows: [JSON.stringify({ at: '2026-12-08T00:01:00.000Z', event: 'landed', pr: 17, head: 'a'.repeat(40), mode: 'live' })] };
    expect(judgeQueueObservation({ ...args, current: landedCurrent })).toMatchObject({ kind: 'refused', reason: 'subsequently-landed' });
    const syntheticLanded = JSON.stringify({ at: '2026-12-08T00:01:00.000Z', event: 'landed', pr: 17, mode: 'test', synthetic: true });
    expect(judgeQueueObservation({ ...args, current: { ...args.current, completionRows: [syntheticLanded] } })).toMatchObject({ kind: 'refused', reason: 'subsequently-landed' });
    const landedTrain = JSON.stringify({ at: '2026-12-08T00:01:00.000Z', event: 'train.serve-done', cars: [17], landed: [17], culprits: [], refused: [], requeued: [] });
    expect(judgeQueueObservation({ ...args, current: { ...args.current, completionRows: [landedTrain] } })).toMatchObject({ kind: 'refused', reason: 'subsequently-landed' });
    const laterRefusal = JSON.stringify({ at: '2026-12-08T00:02:00.000Z', event: 'train.serve-done', cars: [17], landed: [], culprits: [], refused: [17], requeued: [] });
    expect(judgeQueueObservation({ ...args, current: { ...args.current, completionRows: [laterRefusal] } })).toMatchObject({ kind: 'refused', reason: 'superseded-completion' });
    const earlier = JSON.stringify({ at: '2026-12-07T23:59:00.000Z', event: 'landed', pr: 17, mode: 'live' });
    const other = JSON.stringify({ at: '2026-12-08T00:01:00.000Z', event: 'landed', pr: 18, mode: 'live' });
    expect(judgeQueueObservation({ ...args, current: { ...args.current, completionRows: [earlier, line, other] } }).kind).toBe('approved');
    expect(judgeQueueObservation({ ...args, current: { ...args.current, completionRows: null } })).toMatchObject({ kind: 'refused', reason: 'completion-unavailable' });
    expect(judgeQueueObservation({ ...args, current: { ...args.current, completionRows: ['{'] } })).toMatchObject({ kind: 'refused', reason: 'completion-unavailable' });
    const damagedCompletion = JSON.stringify({ at: '2026-12-08T00:01:00.000Z', event: 'train.serve-done', cars: null, landed: [17] });
    expect(judgeQueueObservation({ ...args, current: { ...args.current, completionRows: [damagedCompletion] } })).toMatchObject({ kind: 'refused', reason: 'completion-unavailable' });
    expect(judgeQueueObservation({ ...args, observation: { ...detected, signature: { ...detected.signature, target: '18' } } }))
      .toMatchObject({ kind: 'refused', reason: 'evidence-mismatch' });
    expect(judgeQueueObservation({ ...args, verifyReplay: () => false })).toMatchObject({ kind: 'refused', reason: 'replay-unverified' });
    expect(judgeQueueObservation({ ...args, current: { ...args.current, inFlight: new Set([17]) } })).toMatchObject({ kind: 'refused', reason: 'stale-observation' });
    expect(judgeQueueObservation({ ...args, current: { ...args.current, inFlight: null } })).toMatchObject({ kind: 'refused', reason: 'stale-observation' });
    expect(judgeQueueObservation({ ...args, current: { ...args.current, queued: new Set([17]) } })).toMatchObject({ kind: 'refused', reason: 'stale-observation' });
    expect(judgeQueueObservation({ ...args, memory: [] })).toMatchObject({ kind: 'refused', reason: 'memory-miss' });
    expect(judgeQueueObservation({ ...args, treg: { ...args.treg, target: { id: '17', classes: ['in-flight-train-car'] } } }))
      .toMatchObject({ kind: 'refused', reason: 'tolerated-target:in-flight-train-car' });
    const unverified = rememberTreatment({ ...seed, simReplaySha: undefined }, { at: '2026-12-07T00:00:00Z', eventId: 'unverified', result: 'success' });
    expect(judgeQueueObservation({ ...args, memory: [unverified] })).toMatchObject({ kind: 'refused', reason: 'memory-not-auto' });
  });

  test('requires matching, consistent original evidence', () => {
    expect(observeRequeuedCar(observation, 18)).toBeNull();
    expect(observeRequeuedCar({ ...observation, line: '{' }, 17)).toBeNull();
    expect(observeRequeuedCar({ ...observation, line: JSON.stringify({ event: 'train.serve-done', at: 'bad', cars: [17], requeued: [17] }) }, 17)).toBeNull();
    expect(observeRequeuedCar({ ...observation, line: JSON.stringify({ at: '2026-12-08T00:00:00.000Z', event: 'train.serve-done', cars: [17], landed: [17], culprits: [], refused: [], requeued: [17] }) }, 17)).toBeNull();
  });
});

describe('queue patrol write boundary (ELAN-IMMUNE-T0-WIRE)', () => {
  const { mkdtempSync, writeFileSync, appendFileSync, readFileSync: read, rmSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { lockedRequeue } = require('./queue-patrol.js') as typeof import('./queue-patrol.js');
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'immune-q-'));
    const q = join(dir, 'hq-lane.queue'); const l = join(dir, 'train.jsonl');
    const src = JSON.stringify({ at: '2026-12-08T00:00:00.000Z', event: 'train.serve-done', cars: [44108], landed: [], culprits: [], refused: [], requeued: [44108] });
    writeFileSync(q, '40000|other\n'); writeFileSync(l, `${src}\n`);
    return { dir, q, l, src };
  };
  test('writes and reads back the line when nothing moved', () => {
    const { dir, q, l, src } = setup();
    try {
      expect(lockedRequeue(q, l, src, 44108, '44108|immune')).toEqual({ raced: null, error: null, readBack: true });
      expect(read(q, 'utf8')).toBe('44108|immune\n40000|other\n');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('a train row naming the car after the judgment refuses the write', () => {
    const { dir, q, l, src } = setup();
    try {
      appendFileSync(l, `${JSON.stringify({ at: '2026-12-08T00:00:01.000Z', event: 'train.compose', cars: [44108] })}\n`);
      expect(lockedRequeue(q, l, src, 44108, '44108|immune').raced).toBe('train-moved-before-write');
      expect(read(q, 'utf8')).toBe('40000|other\n');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('a car queued again before the write is not duplicated', () => {
    const { dir, q, l, src } = setup();
    try {
      writeFileSync(q, '44108|operator\n');
      expect(lockedRequeue(q, l, src, 44108, '44108|immune').raced).toBe('queued-before-write');
      expect(read(q, 'utf8')).toBe('44108|operator\n');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('queue patrol against the real train take and pulse retries (ELAN-IMMUNE-T0-WIRE r2)', () => {
  const fs = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { runQueueImmunePatrol } = require('./queue-patrol.js') as typeof import('./queue-patrol.js');
  const { recordMemory } = require('./memory-ledger.js') as typeof import('./memory-ledger.js');
  const { readCases } = require('../case-ledger/index.js') as typeof import('../case-ledger/index.js');
  const { fileQueueStore, pickTrain, parseQueue: parseQ } = require('../../land-graph/train/queue.js') as typeof import('../../land-graph/train/queue.js');
  const SHA = 'b'.repeat(40);
  const sourceAt = '2026-12-08T00:00:00.000Z';
  const now = new Date('2026-12-08T00:02:00.000Z');
  const world = (pr: number) => {
    const root = fs.mkdtempSync(join(tmpdir(), 'immune-r2-'));
    const dir = join(root, 'land-graph', 'train'); fs.mkdirSync(dir, { recursive: true });
    const queueFile = join(dir, 'hq-lane.queue'); const ledgerFile = join(root, 'land-graph', 'train.jsonl');
    const source = JSON.stringify({ at: sourceAt, event: 'train.serve-done', cars: [pr], landed: [], culprits: [], refused: [], requeued: [pr] });
    fs.writeFileSync(ledgerFile, `${source}\n`);
    const seed = { signature: { zone: 'queue' as const, antigen: 'car-left-queue', cause: 'unloaded', target: String(pr + 1) }, treatment: { action: 'requeue', target: String(pr + 1), undo: 'drop-row' }, reason: 'lost', simReplaySha: SHA };
    recordMemory(rememberTreatment(seed, { at: '2026-12-07T00:00:00Z', eventId: 'seed', result: 'success' }), root);
    const patrol = () => runQueueImmunePatrol({ stateRoot: root, now, by: 'GUARDIAN', queueFile, trainLedger: ledgerFile, verifyReplay: sha => sha === SHA });
    const rows = () => parseQ(fs.readFileSync(queueFile, 'utf8')).filter(q => q.pr === pr);
    return { root, queueFile, ledgerFile, patrol, rows };
  };

  test('a patrol between the train take and its first ledger row does not requeue a car the train already loaded', async () => {
    const pr = 51001; const w = world(pr);
    try {
      fs.writeFileSync(w.queueFile, `${pr}|requeued by land train: unmeasured\n`);
      const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
      const car: Car = { pr, head: 'c'.repeat(40), files: ['src/example.ts'], changedLines: 1, priorRefusals: 0, receipt: 'GREEN', reviewCleared: true };
      const store = fileQueueStore(w.queueFile);
      const gap: { result: ReturnType<typeof w.patrol> | null } = { result: null };
      // the take removes the lines under the serve's queue locks (in-process flock(2) — the same locks as \`take\`)
      const take = (prs: readonly number[]) => { expect(store.transact(t => parseQ(t).filter(q => !prs.includes(q.pr)).map(q => `${q.pr}|${q.note}\n`).join(''))).toBe(true); };
      const train = await pickTrain({
        queue: { read: () => store.read(), take: prs => { take(prs); gap.result = w.patrol(); }, requeue: () => { throw new Error('not requeued'); } },
        resolve: async () => ({ cars: [car], skipped: [] }),
        runTrain: async () => { throw new Error('not run'); },
        ledger: row => fs.appendFileSync(w.ledgerFile, `${JSON.stringify({ at: '2026-12-08T00:01:00.000Z', ...row })}\n`),
        wait: async () => {},
      }, policy, new Set(), new Set());
      expect(train.map(c => c.pr)).toEqual([pr]);
      expect(gap.result).not.toBeNull();
      expect(gap.result!.recovered).toEqual([]);
      expect(w.rows()).toEqual([]);
    } finally { fs.rmSync(w.root, { recursive: true, force: true }); }
  });

  test('a failed write is retried by the next pulse, its success receipt is durable, and a later pulse does not treat again', () => {
    const pr = 51002; const w = world(pr);
    const dir = join(w.root, 'land-graph', 'train');
    try {
      fs.writeFileSync(w.queueFile, '');
      fs.chmodSync(dir, 0o555); // the queue write fails (cannot create the temp file)
      let first: ReturnType<typeof w.patrol>;
      try { first = w.patrol(); } finally { fs.chmodSync(dir, 0o755); }
      expect(first.recovered).toEqual([]);
      expect(first.refused).toContainEqual({ pr, reason: 'requeue-unverified' });
      expect(w.rows()).toEqual([]);
      const second = w.patrol();
      expect(second.recovered).toEqual([pr]);
      expect(w.rows()).toHaveLength(1);
      const cases = readCases(w.root, 'immune-queue').filter(c => (c.meta.signature as { target?: unknown } | undefined)?.target === String(pr));
      const success = cases.filter(c => c.meta.outcome === 'success');
      expect(success).toHaveLength(1);
      expect(success[0]!.id).toBe(`queue:${pr}:${sourceAt}`);
      expect((success[0]!.meta.requeueReceipt as { verified?: unknown }).verified).toBe(true);
      expect(cases.some(c => c.meta.outcome === 'failure')).toBe(true);
      // the train takes the car again (lost once more without a train row): the same source row is never treated twice
      fs.writeFileSync(w.queueFile, '');
      const third = w.patrol();
      expect(third.recovered).toEqual([]);
      expect(w.rows()).toEqual([]);
      expect(readCases(w.root, 'immune-queue').filter(c => c.meta.outcome === 'success' && (c.meta.signature as { target?: unknown } | undefined)?.target === String(pr))).toHaveLength(1);
    } finally { fs.chmodSync(dir, 0o755); fs.rmSync(w.root, { recursive: true, force: true }); }
  });
});
