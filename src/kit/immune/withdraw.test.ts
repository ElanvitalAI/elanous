import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convergeEvents, gradeTreatmentRows, ledgerPath, loadMemoryPolicy, readMemory, readWithdrawnMemory, recall, recallForSignature, recordMemory, reinforce, rememberTreatment, withdrawMemory, type CaseTreatmentEvent } from './memory-ledger.js';
import { fileMemory } from '../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR } from '../../guardian-agent/body.js';
import { runResidentPulse } from '../../guardian-agent/pulse.js';

test('withdrawal is append-only, idempotent, excludes dependent lessons and rejects absent keys', () => {
  const root = mkdtempSync(join(tmpdir(), 'withdraw-memory-'));
  try {
    recordMemory({ kind: 'b-memory', key: 'one', at: '2026-12-22T20:03:00Z', body: {} }, root);
    recordMemory({ kind: 'b-memory', key: 'lesson', at: '2026-12-22T20:28:00Z', body: { type: 'subagent-lesson', evidence: ['one', 'two'] } }, root);
    const before = readFileSync(ledgerPath(root), 'utf8');
    expect(() => withdrawMemory('missing', 'reason', root)).toThrow('Unknown immune memory key');
    expect(() => withdrawMemory('one', ' ', root)).toThrow('required');
    expect(readFileSync(ledgerPath(root), 'utf8')).toBe(before);
    withdrawMemory('one', 'false entry', root);
    withdrawMemory('one', 'false entry', root);
    const after = readFileSync(ledgerPath(root), 'utf8');
    expect(after.startsWith(before)).toBe(true);
    expect(after.trimEnd().split('\n')).toHaveLength(3);
    expect(JSON.parse(after.trimEnd().split('\n')[2]!)).toMatchObject({ kind: 'invalidation', key: 'one', body: { reason: 'false entry' } });
    expect(readMemory(root)).toEqual([]);
    writeFileSync(ledgerPath(root), after + '{broken\n');
    expect(() => readMemory(root)).toThrow();
    expect(() => withdrawMemory('one', 'retry', root)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a later independent receipt is recalled after the earlier evidence is withdrawn', () => {
  const root = mkdtempSync(join(tmpdir(), 'withdraw-memory-revival-'));
  try {
    const signature = { zone: 'queue' as const, antigen: 'synthetic', cause: 'failure', target: 'job' };
    const seed = { signature, treatment: { action: 'retry', target: 'job', undo: 'stop' }, reason: 'synthetic' };
    recordMemory(rememberTreatment(seed, { at: '2026-12-22T20:03:00Z', eventId: 'before', result: 'success' }), root);
    withdrawMemory('queue:synthetic:failure', 'false entry', root);
    recordMemory(rememberTreatment(seed, { at: '2026-12-22T20:04:00Z', eventId: 'after', result: 'success' }), root);

    const rows = readMemory(root);
    expect(rows.map(row => row.body.eventId)).toEqual(['after']);
    expect(recall(signature, rows, loadMemoryPolicy(), Date.parse('2026-12-22T20:05:00Z')))
      .toMatchObject({ kind: 'hit', row: { key: 'queue:synthetic:failure', body: { lastSuccess: '2026-12-22T20:04:00Z' } } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('new success recorded after withdrawal is active for recall and grading, and can be withdrawn again', () => {
  const root = mkdtempSync(join(tmpdir(), 'withdraw-rerecord-'));
  try {
    const signature = { zone: 'queue' as const, antigen: 'rerecord-sig', cause: 'failure', target: 'job' };
    const key = 'queue:rerecord-sig:failure';
    const treatment = { action: 'retry', target: 'job', undo: 'stop' };
    const policy = loadMemoryPolicy();
    const now = Date.parse('2026-12-22T21:00:00Z');

    recordMemory(reinforce(key, { at: '2026-12-22T19:00:00Z', eventId: 'false-1', result: 'false-positive' }, treatment), root);
    withdrawMemory(key, 'false memory', root);
    expect(readMemory(root)).toEqual([]);
    expect(recallForSignature(signature, root, now)).toEqual({ kind: 'miss' });

    const candidate = rememberTreatment({ signature, treatment, reason: 'post-withdraw', simReplaySha: 'a'.repeat(40) }, { at: '2026-12-22T20:00:00Z', eventId: 'ok-1', result: 'success' });
    const [graded] = gradeTreatmentRows([candidate], readMemory(root), policy, now);
    expect(graded?.body.grade).toBe('auto');
    recordMemory(graded!, root);

    const active = readMemory(root);
    expect(active).toHaveLength(1);
    expect(active[0]?.body.eventId).toBe('ok-1');
    expect(readFileSync(ledgerPath(root), 'utf8').trim().split('\n').map(line => JSON.parse(line).kind))
      .toEqual(['t-memory', 'invalidation', 't-memory']);

    const recalled = recallForSignature(signature, root, now);
    expect(recalled.kind).toBe('hit');
    if (recalled.kind === 'hit') {
      expect(recalled.row.body.grade).toBe('auto');
      expect(recalled.row.body.falsePositives).toBe(0);
    }

    withdrawMemory(key, 'second withdrawal', root);
    withdrawMemory(key, 'second withdrawal', root);
    expect(readMemory(root)).toEqual([]);
    expect(recallForSignature(signature, root, now)).toEqual({ kind: 'miss' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('does not re-append withdrawn eventId on subsequent convergeEvents pulse', () => {
  const root = mkdtempSync(join(tmpdir(), 'withdraw-pulse-dedup-'));
  try {
    const signature = { zone: 'queue' as const, antigen: 'retained-receipt', cause: 'failure', target: 'job' };
    const key = 'queue:retained-receipt:failure';
    const treatment = { action: 'retry', target: 'job', undo: 'stop' };
    const retainedEvent: CaseTreatmentEvent = {
      signature,
      treatment,
      outcome: 'success',
      at: '2026-12-22T20:00:00Z',
      eventId: 'retained-1',
      reason: 'initial',
      simReplaySha: 'a'.repeat(40),
    };
    const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
    const runPulse = (events: readonly CaseTreatmentEvent[], at: string) =>
      runResidentPulse({
        stateRoot: root,
        memory,
        now: new Date(at),
        treatmentEvents: () => events,
        onlySub: 'keys',
        probes: () => [],
        fuelSnapshot: () => null,
        credentials: () => [],
        scanSecrets: () => [],
        refreshFuel: () => {},
        supervisors: () => [],
        post: () => 1,
        heavy: () => { throw new Error('Unexpected heavy probe'); },
        beat: () => {},
      });

    runPulse([retainedEvent], '2026-12-22T20:01:00Z');
    expect(readMemory(root).map(row => row.body.eventId)).toEqual(['retained-1']);

    withdrawMemory(key, 'false positive', root);
    expect(readMemory(root)).toEqual([]);
    expect(readWithdrawnMemory(root).map(row => row.body.eventId)).toEqual(['retained-1']);
    expect(convergeEvents([retainedEvent], readMemory(root), readWithdrawnMemory(root))).toEqual([]);

    runPulse([retainedEvent], '2026-12-22T20:02:00Z');
    expect(readMemory(root)).toEqual([]);
    expect(recallForSignature(signature, root, Date.parse('2026-12-22T20:03:00Z'))).toEqual({ kind: 'miss' });

    const freshEvent: CaseTreatmentEvent = {
      ...retainedEvent,
      at: '2026-12-22T20:04:00Z',
      eventId: 'fresh-2',
      reason: 'new evidence',
    };
    runPulse([retainedEvent, freshEvent], '2026-12-22T20:05:00Z');
    expect(readMemory(root).map(row => row.body.eventId)).toEqual(['fresh-2']);
    expect(recallForSignature(signature, root, Date.parse('2026-12-22T20:06:00Z'))).toMatchObject({
      kind: 'hit',
      row: { key, body: { grade: 'auto', lastSuccess: '2026-12-22T20:04:00Z' } },
    });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
