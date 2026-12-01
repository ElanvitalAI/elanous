// HAND-LEDGER E4 sim (0.4.2 P1 · 내부 문서 `HAND-CONTRACT` §4 & §13):
// Done-when: synthetic replay → projection reconstruction matches live state · restart injection → effect runs exactly once.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseResourceLedgerEvents,
  readResourceLedger,
  recordHandLedgerEvents,
} from '../../resource-ledger/resource-ledger.js';
import {
  createHandLedgerSink,
  drainHandEffects,
  handEffectId,
  handLedgerEventsFrom,
  projectHandLedger,
  readHandTurnReceipt,
  type HandEffectKind,
} from './index.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('HAND-LEDGER E4 sim (seeds 1~5 · replay projection & exactly-once effects across restarts)', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: synthetic replay reconstructs exact projection and restart injection executes every effect exactly once`, async () => {
      const r = rng(seed);
      const root = mkdtempSync(join(tmpdir(), `hand-ledger-sim-s${seed}-`));
      dirs.push(root);
      const ledgerPath = join(root, 'resource-ledger', 'events.jsonl');

      let tick = Date.parse('2026-12-01T09:00:00.000Z') + seed * 60_000;
      const clock = () => {
        tick += 1000;
        return new Date(tick);
      };

      const sessionId = `sess-s${seed}`;
      const turn1 = `turn-1-s${seed}`;
      const turn2 = `turn-2-s${seed}`;
      const hand = 'worker-alpha';

      const deriveEffects = (ev: { sessionId: string; turnId: string; seq: number; kind: string; payload: Readonly<Record<string, unknown>> }) => {
        if (ev.kind === 'request.opened') {
          return [{ effectId: handEffectId(ev, 'card', `req-${String(ev.payload.id)}`), effectKind: 'card' as HandEffectKind, payload: { reqId: ev.payload.id } }];
        }
        if (ev.kind === 'turn.terminal') {
          return [
            { effectId: handEffectId(ev, 'mail', 'summary'), effectKind: 'mail' as HandEffectKind, payload: { status: ev.payload.status } },
            { effectId: handEffectId(ev, 'els-badge', 'status'), effectKind: 'els-badge' as HandEffectKind, payload: { disposition: ev.payload.disposition } },
            { effectId: handEffectId(ev, 'bus', 'terminal'), effectKind: 'bus' as HandEffectKind, payload: { turnId: ev.turnId } },
          ];
        }
        return [];
      };

      // Phase 1: stream turn 1 (completed · reusable) into world ledger
      const sink1 = createHandLedgerSink({ hand, sessionId, turnId: turn1, ledgerPath, now: clock, deriveEffects });
      sink1.emit('session.updated', { state: 'ready' });
      sink1.emit('turn.started', { turnId: turn1 });
      const deltas = 2 + Math.floor(r() * 3);
      for (let i = 0; i < deltas; i++) sink1.emit('message.delta', { delta: `chunk-${i}: all done` });
      // Before turn.terminal is committed, receipt MUST be null (never trust self-reported text!)
      expect(readHandTurnReceipt(sink1.snapshot(), sessionId, turn1)).toBeNull();

      sink1.emit('tool.updated', { toolCallId: 'tc-1', status: 'completed' });
      sink1.emit('command.output', { stream: 'stdout', text: 'ok' });
      sink1.emit('request.opened', { id: 'req-1', title: 'approve check' });
      sink1.emit('request.resolved', { id: 'req-1', decision: 'allow' });
      sink1.emit('plan.updated', { entries: 3 });
      sink1.emit('usage.updated', { tokens: { input: 120 + seed, output: 45 + seed } });
      sink1.emit('turn.terminal', {
        status: 'completed',
        disposition: 'reusable',
        artifactPointers: [`pr:${41000 + seed}`, `receipt:green-${seed}`],
      });

      const liveAfterTurn1 = sink1.snapshot();
      const receipt1 = readHandTurnReceipt(liveAfterTurn1, sessionId, turn1);
      expect(receipt1).toMatchObject({
        sessionId,
        turnId: turn1,
        hand,
        status: 'completed',
        disposition: 'reusable',
        artifactPointers: [`pr:${41000 + seed}`, `receipt:green-${seed}`],
      });
      expect(receipt1?.usage).toEqual({ input: 120 + seed, output: 45 + seed });

      // Simulate RESTART A: new process replays the ledger before any effect worker ran,
      // and crashes mid-batch right after executing 2 effects!
      const execCounts = new Map<string, number>();
      let executedInBatch = 0;
      const midCrashError = new Error('injected-mid-batch-crash');
      let crashed = false;
      try {
        await drainHandEffects({
          ledgerPath,
          now: clock,
          execute: async (eff) => {
            if (executedInBatch === 2) throw midCrashError;
            executedInBatch += 1;
            execCounts.set(eff.effectId, (execCounts.get(eff.effectId) ?? 0) + 1);
            return { ok: true, detail: `sent:${eff.effectKind}` };
          },
        });
      } catch {
        crashed = true;
      }
      // Note: drainHandEffects catches per-effect exceptions and records status:'failed' so it stays retryable.
      expect(crashed).toBe(false);
      expect(executedInBatch).toBe(2);

      // Simulate RESTART B: new worker starts after crash and drains remaining pending/failed effects.
      const secondDrain = await drainHandEffects({
        ledgerPath,
        now: clock,
        execute: async (eff) => {
          execCounts.set(eff.effectId, (execCounts.get(eff.effectId) ?? 0) + 1);
          return { ok: true, detail: `recovered:${eff.effectKind}` };
        },
      });
      // First 2 effects were ALREADY applied -> skipped; remaining 2 effects applied now.
      expect(secondDrain.skippedApplied.length).toBe(2);
      expect(secondDrain.applied.length).toBe(2);
      expect(secondDrain.failed.length).toBe(0);

      // Simulate RESTART C: turn 2 on the SAME session continues monotonic seq, ends failed/broken with usage_limit + resetAt
      const sink2 = createHandLedgerSink({ hand, sessionId, turnId: turn2, ledgerPath, now: clock, deriveEffects });
      expect(sink2.lastSeq()).toBe(sink1.lastSeq());
      sink2.emit('turn.started', { turnId: turn2 });
      sink2.emit('turn.terminal', {
        status: 'failed',
        disposition: 'broken',
        failure: { class: 'usage_limit', message: 'quota hit', resetAt: '2026-12-01T11:00:00.000Z' },
      });

      // Drain turn 2 effects, then run TWO extra restart drains + duplicate enqueue attempt
      const thirdDrain = await drainHandEffects({
        ledgerPath,
        now: clock,
        execute: async (eff) => {
          execCounts.set(eff.effectId, (execCounts.get(eff.effectId) ?? 0) + 1);
          return { ok: true };
        },
      });
      expect(thirdDrain.applied.length).toBe(3);

      // Duplicate enqueue with an existing effectId must NOT re-fire on restart
      const existingEffectId = thirdDrain.applied[0]!;
      recordHandLedgerEvents([{
        event: 'hand-effect-enqueued',
        at: clock().toISOString(),
        effectId: existingEffectId,
        sessionId,
        turnId: turn2,
        sourceSeq: sink2.lastSeq(),
        effectKind: 'mail',
        payload: { duplicate: true },
      }], ledgerPath);

      const fourthDrain = await drainHandEffects({
        ledgerPath,
        now: clock,
        execute: async (eff) => {
          execCounts.set(eff.effectId, (execCounts.get(eff.effectId) ?? 0) + 1);
          return { ok: true };
        },
      });
      expect(fourthDrain.applied).toEqual([]);
      expect(fourthDrain.skippedApplied.length).toBe(7);

      // Every single effect across turns 1 & 2 fired EXACTLY ONCE across all restarts
      expect([...execCounts.values()].every(count => count === 1)).toBe(true);
      expect(execCounts.size).toBe(7);

      // Full replay from world ledger matches live snapshot byte-for-byte
      const rawEvents = readResourceLedger(ledgerPath);
      const replayed = projectHandLedger(rawEvents);
      expect(replayed).toEqual(sink2.snapshot());
      expect(handLedgerEventsFrom(rawEvents).length).toBe(rawEvents.length);

      // Session state reflects broken turn 2 while turn 1 receipt stays intact
      expect(replayed.sessions[sessionId]?.state).toBe('broken');
      expect(replayed.sessions[sessionId]?.lastDisposition).toBe('broken');
      expect(readHandTurnReceipt(replayed, sessionId, turn2)?.failure).toEqual({
        class: 'usage_limit',
        message: 'quota hit',
        resetAt: '2026-12-01T11:00:00.000Z',
      });
    });
  }

  test('refuses to execute an effect whose sourceSeq was never committed, and rejects invalid hand events on parse', async () => {
    const root = mkdtempSync(join(tmpdir(), 'hand-ledger-guard-'));
    dirs.push(root);
    const ledgerPath = join(root, 'resource-ledger', 'events.jsonl');

    // Enqueue an orphan effect pointing to uncommitted seq 99
    recordHandLedgerEvents([{
      event: 'hand-effect-enqueued',
      at: '2026-12-01T09:00:00.000Z',
      effectId: 'orphan:t1:99:pr-comment:pr1',
      sessionId: 'sess-orphan',
      turnId: 't1',
      sourceSeq: 99,
      effectKind: 'pr-comment',
      payload: { pr: 1 },
    }], ledgerPath);

    let fired = 0;
    const res = await drainHandEffects({
      ledgerPath,
      execute: () => { fired += 1; },
    });
    expect(fired).toBe(0);
    expect(res.skippedUncommitted).toEqual(['orphan:t1:99:pr-comment:pr1']);

    // Schema validation rejects usage_limit terminal without resetAt and unknown §1d kind
    expect(() => parseResourceLedgerEvents(JSON.stringify({
      event: 'hand-event',
      at: '2026-12-01T09:00:00.000Z',
      seq: 1,
      hand: 'worker-alpha',
      sessionId: 'sess-bad',
      turnId: 't1',
      kind: 'turn.terminal',
      payload: { status: 'failed', disposition: 'broken', failure: { class: 'usage_limit', message: 'no resetAt' } },
    }))).toThrow('invalid hand event');

    expect(() => parseResourceLedgerEvents(JSON.stringify({
      event: 'hand-event',
      at: '2026-12-01T09:00:00.000Z',
      seq: 1,
      hand: 'worker-alpha',
      sessionId: 'sess-bad',
      turnId: 't1',
      kind: 'bogus.kind',
      payload: {},
    }))).toThrow('invalid hand event');
  });
});
