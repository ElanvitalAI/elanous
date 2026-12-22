// MAIL-CAPS-BOUNDED-RECOVERY (0.4.2 P0) — synthetic E4 end-to-end verification across all four mail cap domains:
//   1. Beacon (hand-raise-ladder): 3/4 cap, 10-min inclusive/exclusive boundary, recipient independence, overflow ledger preservation & recovery
//   2. G backpressure (post-discipline + post-gate + diverted-mail): 30/31 passive queue, dynamic turns/h ceiling, backpressure.json override,
//      drain recovery, fold ledger survival across reopen/restart
//   3. Steward (steward-mail): policy boundary wakes/h KPI observation (never blocks urgent), next-window recovery, 1 digest wake per 10-min window
//   4. voiceDigest (loop-agent/memory + runtime): 100/101 item cap & 256 KiB UTF-8 byte cap (3-byte Korean UTF-8), durable overflow ledger spill,
//      order & ref preservation across restart + voiceAgent turn drain + LLM failure retention + write failure non-loss (state & overflow)
//   5. Urgent path regression across G, steward, and voiceAgent: crown · ✋ HandRaise · P0 · question/decision needsReply · answersReceiverAsk
import { afterAll, afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore, type MessageEnvelope } from '../../msg/msg-store.js';
import { beaconHands, buildFederationLadder, openHands, type CeoCard } from '../../msg/hand-raise-ladder.js';
import { BACKPRESSURE_DEFAULTS, backpressureVerdict, isUrgentPost, turnsCeiling } from '../../msg/post-discipline.js';
import { gatePost, readBackpressureConfig, storeGateDeps } from '../../msg/post-gate.js';
import { noteTurnStamp, pendingDiverted, takeDiverted } from '../../msg/diverted-mail.js';
import { loadCosCapacity } from '../../kit/cos-capacity/index.js';
import { classifyStewardMail, readStewardMailPolicy, shadowReport, shadowRows, type StewardMail } from '../../kit/mail-route/steward-mail.js';
import {
  fileAgentMemory,
  partitionVoiceDigest,
  readPendingVoiceDigest,
  readVoiceDigestOverflow,
  voiceDigestBounds,
  type VoiceDigestEntry,
} from '../../loop-agent/memory.js';
import { voiceAgent, voiceDigestBlock, voiceLane, type AgentBody, type VoiceDeps, type VoiceMessage } from '../../loop-agent/runtime.js';
import type { AgentCard } from '../../loop-agent/card.js';

const root = mkdtempSync(join(tmpdir(), 'mail-caps-bounded-recovery-'));
afterAll(() => {
  setSystemTime();
  rmSync(root, { recursive: true, force: true });
});
afterEach(() => {
  setSystemTime();
});

const sub = (tag: string): string => mkdtempSync(join(root, `${tag}-`));
const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const mins = (n: number): number => n * 60_000;

describe('1. Beacon (hand-raise-ladder): 3/4 cap · 10-min boundary · recipient independence · overflow preservation & recovery', () => {
  const ladder = buildFederationLadder({
    spaces: [
      { coordinator: 'TC', seats: ['TC', 'HAND-A'] },
      { coordinator: 'OP', seats: ['OP'] },
    ],
  });

  test('3/4 cards per 10 min, other recipient independent, exact 10m inclusive vs 10m+1ms recovery with preserved ledger row', () => {
    const dir = sub('beacon');
    const store = new MsgStore(join(dir, 'messages.db'));
    try {
      setSystemTime(new Date(T0));
      const cards: CeoCard[] = [];
      const deps = {
        ladder,
        now: () => Date.now(),
        raiseDecision: (c: CeoCard) => { cards.push(c); },
        log: () => {},
        dormantSeats: [] as string[],
      };
      // Another recipient's beacon cards must not consume OP's 3-card budget.
      for (let i = 0; i < 3; i++) {
        store.append({ from: 'TC', to: 'OTHER', kind: 'request', body: `other beacon ${i}`, refs: ['hand-beacon'] });
      }
      // 4 distinct urgent ✋ causes arrive for TC.
      const handIds: number[] = [];
      for (let i = 0; i < 4; i++) {
        handIds.push(store.append({
          from: 'HAND-A',
          to: 'TC',
          kind: 'request',
          intent: 'decision',
          body: `[✋ NEED HUMAN] distinct cause ${i}`,
          refs: [`block:b-${i}`, 'seat:HAND-A', `reason:CAUSE_${i}`, 'urgency:urgent'],
        }).id);
      }

      const first = beaconHands(store, deps);
      expect(first.fired.length).toBe(3);
      const opRows = () => store.db.query("SELECT id, body FROM msg_messages WHERE recipient = 'OP' ORDER BY id").all() as Array<{ id: number; body: string }>;
      expect(opRows().length).toBe(3);

      // 4th cause remains open and preserved in msg_messages ledger.
      const overflowIds = handIds.filter(id => !first.fired.some(f => f.leadId === id));
      expect(overflowIds.length).toBe(1);
      expect(openHands(store, { now: Date.now(), ladder }).some(h => h.id === overflowIds[0])).toBe(true);

      // Exact 10-minute inclusive boundary: still capped (0 fired).
      setSystemTime(new Date(T0 + mins(10)));
      expect(beaconHands(store, deps).fired.length).toBe(0);

      // 10 minutes + 1 ms: budget recovers and fires exactly the preserved overflow hand once.
      setSystemTime(new Date(T0 + mins(10) + 1));
      const recovered = beaconHands(store, deps);
      expect(recovered.fired.map(f => f.leadId)).toEqual(overflowIds);
      expect(opRows().length).toBe(4);

      // No duplicate re-fire on subsequent tick.
      expect(beaconHands(store, deps).fired.length).toBe(0);
    } finally {
      store.close();
    }
  });
});

describe('2. G backpressure (post-discipline + post-gate): 30/31 queue · dynamic turns/h · override · drain recovery · fold reopen', () => {
  test('pure boundaries: 30/31 pending passive, dynamic max(20, 2*correspondents) turns/h, override respected', () => {
    expect(backpressureVerdict({ urgent: false, pendingPassive: 30, turnsLastHour: 0 }, BACKPRESSURE_DEFAULTS)).toEqual({ fold: false, reason: 'below' });
    expect(backpressureVerdict({ urgent: false, pendingPassive: 31, turnsLastHour: 0 }, BACKPRESSURE_DEFAULTS)).toEqual({ fold: true, reason: 'queue' });
    expect(backpressureVerdict({ urgent: false, pendingPassive: 30, turnsLastHour: 0 }, BACKPRESSURE_DEFAULTS)).toEqual({ fold: false, reason: 'below' });

    // Dynamic turns/h ceiling: 5 correspondents -> floor 20; 15 correspondents -> 30.
    expect(turnsCeiling(BACKPRESSURE_DEFAULTS, 5)).toBe(20);
    expect(turnsCeiling(BACKPRESSURE_DEFAULTS, 15)).toBe(30);
    expect(backpressureVerdict({ urgent: false, pendingPassive: 0, turnsLastHour: 30, correspondentsLastHour: 15 }, BACKPRESSURE_DEFAULTS)).toEqual({ fold: false, reason: 'below' });
    expect(backpressureVerdict({ urgent: false, pendingPassive: 0, turnsLastHour: 31, correspondentsLastHour: 15 }, BACKPRESSURE_DEFAULTS)).toEqual({ fold: true, reason: 'turns' });
    expect(backpressureVerdict({ urgent: false, pendingPassive: 0, turnsLastHour: 30, correspondentsLastHour: 15 }, BACKPRESSURE_DEFAULTS)).toEqual({ fold: false, reason: 'below' });

    // Override config respected.
    const override = { maxPendingPassive: 40, maxTurnsPerHour: 45, turnsPerCorrespondent: 3 };
    expect(turnsCeiling(override, 15)).toBe(45);
    expect(turnsCeiling(override, 20)).toBe(60);
    expect(backpressureVerdict({ urgent: false, pendingPassive: 35, turnsLastHour: 45, correspondentsLastHour: 15 }, override)).toEqual({ fold: false, reason: 'below' });
    expect(backpressureVerdict({ urgent: false, pendingPassive: 41, turnsLastHour: 0 }, override)).toEqual({ fold: true, reason: 'queue' });
  });

  test('live MsgStore + diverted fold ledger: 30/31 fold, reopen durability, drain recovery, dynamic turns/h + override file', () => {
    const dir = sub('g-store');
    const dbPath = join(dir, 'messages.db');
    const divRoot = join(dir, 'diverted');
    let store = new MsgStore(dbPath);
    try {
      const passiveIds: number[] = [];
      for (let i = 0; i < 30; i++) {
        passiveIds.push(store.post({ from: 'UX', to: 'MK', body: `pending ${i}`, kind: 'info', needsAck: false }).id);
      }
      const probe = { envelope: { from: 'UX', to: 'MK', body: 'folded-original-body', kind: 'info' as const }, entrance: 'cli' as const };
      // Exactly 30 pending passes.
      expect(gatePost(probe, storeGateDeps(store, divRoot)).action).toBe('post');

      // 31st pending causes G to fold into durable ledger.
      passiveIds.push(store.post({ from: 'UX', to: 'MK', body: 'pending 30', kind: 'info', needsAck: false }).id);
      const folded = gatePost(probe, storeGateDeps(store, divRoot));
      expect(folded.action).toBe('divert');
      if (folded.action === 'divert') expect(folded.ledger).toBe('folded');

      // Reopen store after simulated restart: folded entry survives and is re-readable.
      store.close();
      store = new MsgStore(dbPath);
      expect(pendingDiverted('folded', 'MK', divRoot).map(e => e.body)).toEqual(['folded-original-body']);
      expect(takeDiverted('folded', 'MK', () => true, divRoot).map(e => e.body)).toEqual(['folded-original-body']);
      expect(pendingDiverted('folded', 'MK', divRoot)).toEqual([]);

      // Drain unread passive rows back down to <= 30 -> recovers to post.
      store.ack('MK', passiveIds[4]!);
      expect(gatePost(probe, storeGateDeps(store, divRoot)).action).toBe('post');

      // Dynamic turns/h ceiling with 15 distinct correspondents (= 30) and backpressure.json override.
      const nowMs = Date.now();
      for (let c = 0; c < 15; c++) {
        store.post({ from: `SEAT-${c}`, to: 'MK2', body: `hello ${c}`, kind: 'info', needsAck: false });
      }
      for (let t = 0; t < 31; t++) noteTurnStamp('MK2', nowMs - 1_000, divRoot);
      const probe2 = { envelope: { from: 'SEAT-0', to: 'MK2', body: 'over-turns', kind: 'info' as const }, entrance: 'cli' as const };
      expect(gatePost(probe2, storeGateDeps(store, divRoot)).action).toBe('divert');

      // Override via backpressure.json lifts floor to 40 -> passes immediately.
      mkdirSync(divRoot, { recursive: true });
      writeFileSync(join(divRoot, 'backpressure.json'), JSON.stringify({ maxPendingPassive: 30, maxTurnsPerHour: 40, turnsPerCorrespondent: 2 }));
      expect(readBackpressureConfig(divRoot).maxTurnsPerHour).toBe(40);
      expect(gatePost(probe2, storeGateDeps(store, divRoot)).action).toBe('post');
    } finally {
      store.close();
    }
  });
});

describe('3. Steward (steward-mail): policy boundary wakes/h KPI observation · recovery · 1 digest wake per window · never blocks urgent', () => {
  const policy = () => readStewardMailPolicy({ override: '/nonexistent/steward-mail.yaml' });
  let seq = 5000;
  const mail = (over: Partial<StewardMail> & { min?: number } = {}): StewardMail => {
    const { min, ...rest } = over;
    seq += 1;
    return {
      id: seq,
      from: 'TC',
      to: 'OP',
      createdAt: new Date(T0 + (min ?? 0) * 60_000).toISOString(),
      body: `steward msg ${seq}`,
      kind: 'info',
      intent: 'info',
      ...rest,
    };
  };

  test('At and above the policy budget, urgent wakes/h all remain wake-now (KPI does not block); next hour recovers; digest is 1 wake per 10-min window', () => {
    const p = policy();
    // 7db87ee8e8: every OP-bound intake uses the shared cos-capacity budget.
    expect(p.kpi.wakesPerHourMax).toBe(loadCosCapacity().budget.op_wakes_per_hour_max);
    expect(p.digestMs).toBe(600_000);

    for (const count of [p.kpi.wakesPerHourMax, p.kpi.wakesPerHourMax + 1]) {
      const inputs = Array.from({ length: count }, (_, i) => mail({ body: `urgent q ${i}`, kind: 'question', min: i }));
      const report = shadowReport(shadowRows(inputs, { policy: p }), 1, p);
      expect(report.wakeNow).toBe(count);
      expect(report.wouldWakesPerHour).toBe(count);
    }

    // Recovery in next window (hour 2).
    const recovered = shadowReport(shadowRows([mail({ body: 'next hour q', kind: 'question', min: 61 })], { policy: p }), 1, p);
    expect(recovered.wakeNow).toBe(1);
    expect(recovered.wouldWakesPerHour).toBe(1);

    // Digest batches: 3 passive mails spanning two 10-min windows -> 2 batches (1 wake per window).
    const digestReport = shadowReport(
      shadowRows([
        mail({ body: 'status one', kind: 'status', min: 1 }),
        mail({ body: 'status two', kind: 'status', min: 4 }),
        mail({ body: 'status three', kind: 'status', min: 12 }),
      ], { policy: p }),
      1,
      p,
    );
    expect(digestReport.digest).toBe(3);
    expect(digestReport.digestBatches).toBe(2);
    expect(digestReport.wouldWakesPerHour).toBe(2);
  });
});

describe('4. voiceDigest: 100/101 item cap · 256 KiB UTF-8 cap · durable overflow spill · restart order · write failure non-loss', () => {
  const entry = (i: number, body: string): VoiceDigestEntry => ({
    at: new Date(T0 + i * 1_000).toISOString(),
    from: 'UX',
    ref: `mail:${i}`,
    body,
  });

  test('100 items stay inline; 101st spills oldest to durable overflow ledger; restart preserves order & refs', () => {
    const dir = sub('vd-100-101');
    const mem = fileAgentMemory(dir, 'test-agent', 'OP');
    const st = mem.readState();
    st.voiceDigest = Array.from({ length: 100 }, (_, i) => entry(i, `item-${i}`));
    mem.writeState(st);

    const at100 = fileAgentMemory(dir, 'test-agent', 'OP');
    expect(at100.readState().voiceDigest?.length).toBe(100);
    expect(at100.readState().voiceDigestOverflow).toBeUndefined();
    expect(existsSync(join(at100.root, voiceDigestBounds.overflowFile))).toBe(false);

    // Add 101st item -> oldest (mail:0) spills to durable overflow ledger, inline stays capped at 100.
    const st2 = at100.readState();
    st2.voiceDigest = [...(st2.voiceDigest ?? []), entry(100, 'item-100')];
    at100.writeState(st2);

    const reopened = fileAgentMemory(dir, 'test-agent', 'OP');
    const rawState = reopened.readState();
    expect(rawState.voiceDigest?.length).toBe(100);
    expect(rawState.voiceDigestOverflow).toEqual({
      ledger: voiceDigestBounds.overflowFile,
      count: 1,
      refs: ['mail:0'],
    });
    expect(readVoiceDigestOverflow(reopened.root).map(e => e.ref)).toEqual(['mail:0']);

    const full = readPendingVoiceDigest(reopened);
    expect(full.length).toBe(101);
    expect(full.map(e => e.ref)).toEqual(Array.from({ length: 101 }, (_, i) => `mail:${i}`));
    expect(full[0]!.body).toBe('item-0');
    expect(full[100]!.body).toBe('item-100');
  });

  test('256 KiB UTF-8 byte boundary (3-byte Korean UTF-8): <= 256 KiB stays inline, > 256 KiB spills durably & preserves order after restart', () => {
    const dir = sub('vd-utf8');
    const mem = fileAgentMemory(dir, 'utf8-agent', 'OP');
    // Each Korean char is 3 UTF-8 bytes; 1_000 chars = 3_000 UTF-8 bytes (~3_070 bytes serialized per item).
    // 85 items => ~260 KiB UTF-8 (<= 262_144), while JS string length is only ~85K chars.
    const koreanBody = '가'.repeat(1_000);
    const items: VoiceDigestEntry[] = [];
    while (true) {
      const next = [...items, entry(items.length, `${items.length}:${koreanBody}`)];
      if (Buffer.byteLength(JSON.stringify(next), 'utf8') > voiceDigestBounds.utf8Bytes) break;
      items.push(next[next.length - 1]!);
    }
    expect(items.length).toBeLessThan(100);
    expect(Buffer.byteLength(JSON.stringify(items), 'utf8')).toBeLessThanOrEqual(voiceDigestBounds.utf8Bytes);

    // At boundary (<= 256 KiB UTF-8): no spill.
    const st = mem.readState();
    st.voiceDigest = items;
    mem.writeState(st);
    const atLimit = fileAgentMemory(dir, 'utf8-agent', 'OP').readState();
    expect(atLimit.voiceDigest?.length).toBe(items.length);
    expect(atLimit.voiceDigestOverflow).toBeUndefined();

    // One more entry pushes UTF-8 size past 256 KiB (still < 100 items, JS char length < 256K).
    const overEntry = entry(items.length, `${items.length}:${koreanBody}`);
    const overList = [...items, overEntry];
    expect(overList.length).toBeLessThan(100);
    expect(JSON.stringify(overList).length).toBeLessThan(voiceDigestBounds.utf8Bytes);
    expect(Buffer.byteLength(JSON.stringify(overList), 'utf8')).toBeGreaterThan(voiceDigestBounds.utf8Bytes);

    const stOver = fileAgentMemory(dir, 'utf8-agent', 'OP').readState();
    stOver.voiceDigest = [...(stOver.voiceDigest ?? []), overEntry];
    mem.writeState(stOver);

    const reopened = fileAgentMemory(dir, 'utf8-agent', 'OP');
    const reopenedState = reopened.readState();
    expect(Buffer.byteLength(JSON.stringify(reopenedState.voiceDigest ?? []), 'utf8')).toBeLessThanOrEqual(voiceDigestBounds.utf8Bytes);
    expect(reopenedState.voiceDigestOverflow?.count).toBeGreaterThanOrEqual(1);

    const recovered = readPendingVoiceDigest(reopened);
    expect(recovered.length).toBe(overList.length);
    expect(recovered.map(e => e.ref)).toEqual(overList.map(e => e.ref));
    expect(recovered[0]!.body).toBe(overList[0]!.body);
    expect(recovered[recovered.length - 1]!.body).toBe(overEntry.body);

    // Existing 2000-char per-entry truncation and 600-char prompt slice remain independent.
    const longState = mem.readState();
    longState.voiceDigest = [];
    const laneRes = voiceLane(longState, {
      id: 9001, from: 'UX', channel: 'mail', kind: 'info', at: new Date(T0).toISOString(), body: 'X'.repeat(2_500),
    }, false, new Date(T0));
    expect(laneRes.verdict).toBe('batched');
    expect(longState.voiceDigest[0]!.body.length).toBe(2_000);
    const rendered = voiceDigestBlock(longState.voiceDigest);
    expect(rendered).toContain('X'.repeat(600));
    expect(rendered).not.toContain('X'.repeat(601));
    expect(partitionVoiceDigest(overList).spilled.length).toBeGreaterThanOrEqual(1);
  });

  test('write failure preserves committed state & overflow with zero loss (normal write, state.json spill failure, overflow spill failure)', () => {
    const dir = sub('vd-fail');
    const mem = fileAgentMemory(dir, 'fail-agent', 'OP');

    // Case A: normal write failure preserves previously committed digest.
    const st = mem.readState();
    st.voiceDigest = [entry(0, 'committed-0')];
    mem.writeState(st);
    const stateTmp = join(mem.root, `state.json.${process.pid}.tmp`);
    mkdirSync(stateTmp);
    try {
      const next = mem.readState();
      next.voiceDigest = [...(next.voiceDigest ?? []), entry(1, 'uncommitted-1')];
      expect(() => mem.writeState(next)).toThrow();
      expect(readPendingVoiceDigest(fileAgentMemory(dir, 'fail-agent', 'OP')).map(e => e.ref)).toEqual(['mail:0']);
    } finally {
      rmSync(stateTmp, { recursive: true, force: true });
    }

    // Commit 100 entries cleanly.
    const st100 = mem.readState();
    st100.voiceDigest = Array.from({ length: 100 }, (_, i) => entry(i, `keep-${i}`));
    mem.writeState(st100);

    // Case B: overflow ledger tmp blocked during 100 -> 101 spill throws before touching state.json.
    const overflowTmp = join(mem.root, `${voiceDigestBounds.overflowFile}.${process.pid}.tmp`);
    mkdirSync(overflowTmp);
    try {
      const st101 = mem.readState();
      st101.voiceDigest = [...(st101.voiceDigest ?? []), entry(100, 'spill-fail-100')];
      expect(() => mem.writeState(st101)).toThrow();
      const after = readPendingVoiceDigest(fileAgentMemory(dir, 'fail-agent', 'OP'));
      expect(after.length).toBe(100);
      expect(after.map(e => e.ref)).toEqual(Array.from({ length: 100 }, (_, i) => `mail:${i}`));
    } finally {
      rmSync(overflowTmp, { recursive: true, force: true });
    }

    // Case C: state.json tmp blocked during 100 -> 101 spill rolls back overflow, zero loss and zero duplicates.
    mkdirSync(stateTmp);
    try {
      const st101 = mem.readState();
      st101.voiceDigest = [...(st101.voiceDigest ?? []), entry(100, 'state-fail-100')];
      expect(() => mem.writeState(st101)).toThrow();
      const after = readPendingVoiceDigest(fileAgentMemory(dir, 'fail-agent', 'OP'));
      expect(after.length).toBe(100);
      expect(after.map(e => e.ref)).toEqual(Array.from({ length: 100 }, (_, i) => `mail:${i}`));
      expect(existsSync(join(mem.root, voiceDigestBounds.overflowFile))).toBe(false);
    } finally {
      rmSync(stateTmp, { recursive: true, force: true });
    }
  });

  test('voiceAgent end-to-end: 101 batched info mails spill -> restart -> LLM failure retains all 101 -> LLM success reads all in order and drains both stores', async () => {
    const dir = sub('vd-agent');
    const card: AgentCard = {
      id: 'cap-agent',
      name: 'Cap Agent',
      address: 'CAP-AGENT',
      supervisor: 'OP',
      role: 'test',
      temperament: 'calm',
      values: ['bounded'],
      subject: 'mail-caps',
      goal: 'keep digest bounded without loss',
      kpi: { name: 'ok', target: 0, dir: 'at_most', unit: '' },
      doneWhen: [],
      rights: { actions: [], neverAuto: [], maxPerTick: 1, cooldownMin: 5 },
      wake: { events: [], maxWaitMin: 15 },
      heartbeatEveryMin: 5,
      voice: { perHourMax: 12, role: 'fast' },
      escalateAfterMin: 30,
      soulText: '',
      focus: '',
      startLevel: 'live',
      policies: {},
    };
    const body: AgentBody = {
      observe: async () => ({ kpi: 0, subjects: [], facts: [] }),
      plan: () => [],
      actions: {},
    };
    const seenPrompts: string[] = [];
    let failLlm = true;
    const makeDeps = (nowDate: Date): VoiceDeps => ({
      card,
      body,
      now: nowDate,
      ports: {
        memory: fileAgentMemory(dir, card.id, card.supervisor),
        speak: () => {},
        post: () => 1,
        beat: () => {},
        llm: {
          complete: async (_sys, user) => {
            seenPrompts.push(user);
            if (failLlm) throw new Error('simulated llm outage');
            return { text: '{"reply":"drained all 101","actions":[]}', model: 'sim-model' };
          },
        },
      },
    });

    // Send 101 low-priority info messages (each distinct so none dedupes).
    for (let i = 0; i < 101; i++) {
      const res = await voiceAgent(makeDeps(new Date(T0 + i * 1_000)), {
        id: 1_000 + i,
        from: 'UX',
        channel: 'mail',
        kind: 'info',
        at: new Date(T0 + i * 1_000).toISOString(),
        body: `digest info payload ${i}`,
      });
      expect(res.folded).toBe(false);
      expect(res.actions).toContain(`batched:${1_000 + i}`);
    }

    // Verify state.json stayed bounded at 100 and overflow holds the oldest entry.
    const midMem = fileAgentMemory(dir, card.id, card.supervisor);
    const midState = midMem.readState();
    expect(midState.voiceDigest?.length).toBe(100);
    expect(midState.voiceDigestOverflow?.count).toBe(1);
    expect(midState.voiceDigestOverflow?.refs).toEqual(['mail:1000']);

    // Simulated restart + immediate urgent question when LLM fails -> nothing lost.
    const failedTurn = await voiceAgent(makeDeps(new Date(T0 + 200_000)), {
      id: 2_000,
      from: 'OP',
      channel: 'mail',
      kind: 'question',
      at: new Date(T0 + 200_000).toISOString(),
      body: 'urgent question during outage',
    });
    expect(failedTurn.folded).toBe(true);
    expect(readPendingVoiceDigest(fileAgentMemory(dir, card.id, card.supervisor)).length).toBe(101);

    // LLM recovers -> immediate turn receives all 101 entries in exact order, then clears both state & overflow.
    failLlm = false;
    const okTurn = await voiceAgent(makeDeps(new Date(T0 + 210_000)), {
      id: 2_001,
      from: 'OP',
      channel: 'mail',
      kind: 'question',
      at: new Date(T0 + 210_000).toISOString(),
      body: 'urgent question after recovery',
    });
    expect(okTurn.folded).toBe(false);
    const lastPrompt = seenPrompts[seenPrompts.length - 1]!;
    const digestHeaderAt = lastPrompt.indexOf('저우선 info 101통');
    expect(digestHeaderAt).toBeGreaterThan(-1);
    const digestSection = lastPrompt.slice(digestHeaderAt);
    const idxFirst = digestSection.indexOf('mail:1000');
    const idxMiddle = digestSection.indexOf('mail:1050');
    const idxLast = digestSection.indexOf('mail:1100');
    expect(idxFirst).toBeGreaterThan(-1);
    expect(idxMiddle).toBeGreaterThan(idxFirst);
    expect(idxLast).toBeGreaterThan(idxMiddle);

    const drainedMem = fileAgentMemory(dir, card.id, card.supervisor);
    expect(drainedMem.readState().voiceDigest).toEqual([]);
    expect(drainedMem.readState().voiceDigestOverflow).toBeUndefined();
    expect(existsSync(join(drainedMem.root, voiceDigestBounds.overflowFile))).toBe(false);
    expect(readFileSync(join(drainedMem.root, 'state.json'), 'utf8')).not.toContain('voiceDigestOverflow');
  });
});

describe('5. Urgent path regression: crown · ✋ · P0 · question/decision needsReply · answersReceiverAsk never blocked', () => {
  test('G saturated (>30 passive & >turns/h): all 5 urgent classes still pass as post', () => {
    const dir = sub('urgent-g');
    const store = new MsgStore(join(dir, 'messages.db'));
    const divRoot = join(dir, 'diverted');
    try {
      // Saturate MK with 32 passive unread + 25 turns/h.
      for (let i = 0; i < 32; i++) store.post({ from: 'UX', to: 'MK', body: `sat ${i}`, kind: 'info', needsAck: false });
      const nowMs = Date.now();
      for (let t = 0; t < 25; t++) noteTurnStamp('MK', nowMs - 1_000, divRoot);
      const mkAsk = store.post({ from: 'MK', to: 'UX', body: 'please report status', kind: 'question', needsAck: true });

      const cases: Array<{ name: string; envelope: MessageEnvelope; needsReply?: boolean }> = [
        { name: 'crown', envelope: { from: 'UX', to: 'MK', kind: 'info', body: 'crown order', crownDirective: 'CEO-DIRECTIVE' } },
        { name: 'hand-raise', envelope: { from: 'UX', to: 'MK', kind: 'alert', body: '✋ blocked', refs: ['block:b1', 'reason:SECURITY'] } },
        { name: 'p0', envelope: { from: 'UX', to: 'MK', kind: 'info', priority: 1, body: 'p0 outage' } },
        { name: 'question-needsReply', envelope: { from: 'UX', to: 'MK', kind: 'question', body: 'need answer' }, needsReply: true },
        { name: 'decision-needsReply', envelope: { from: 'UX', to: 'MK', kind: 'decision', body: 'need decision' }, needsReply: true },
        { name: 'answer-to-receiver-ask', envelope: { from: 'UX', to: 'MK', kind: 'status', replyTo: mkAsk.id, body: 'answering your question' } },
      ];

      for (const c of cases) {
        const res = gatePost({ envelope: c.envelope, ...(c.needsReply !== undefined ? { needsReply: c.needsReply } : {}), entrance: 'cli' }, storeGateDeps(store, divRoot));
        expect(res.action).toBe('post');
        if (res.action === 'post') expect(res.urgent).toBe(true);
      }

      // Sanity: non-urgent info under the same saturation is folded.
      const nonUrgent = gatePost({ envelope: { from: 'UX', to: 'MK', kind: 'info', body: 'routine chatter' }, entrance: 'cli' }, storeGateDeps(store, divRoot));
      expect(nonUrgent.action).toBe('divert');
      expect(isUrgentPost({ from: 'UX', to: 'MK', kind: 'info' })).toBe(false);
    } finally {
      store.close();
    }
  });

  test('steward & voiceLane keep crown · ✋ · P0 · question/decision · answer immediate even at/above limits', () => {
    const p = readStewardMailPolicy({ override: '/nonexistent/steward-mail.yaml' });
    const base: StewardMail = { id: 900, from: 'TC', to: 'OP', createdAt: new Date(T0).toISOString(), body: 'urgent', kind: 'info', intent: 'info' };
    expect(classifyStewardMail({ ...base, id: 901, crownDirective: 'CEO' }, { duplicateOf: null }, p).verdict).toBe('wake-now');
    expect(classifyStewardMail({ ...base, id: 902, refs: ['block:b1', 'reason:SECURITY'] }, { duplicateOf: null }, p).verdict).toBe('wake-now');
    expect(classifyStewardMail({ ...base, id: 903, priority: 1 }, { duplicateOf: null }, p).verdict).toBe('wake-now');
    expect(classifyStewardMail({ ...base, id: 904, kind: 'question' }, { duplicateOf: null }, p).verdict).toBe('wake-now');
    expect(classifyStewardMail({ ...base, id: 905, kind: 'decision' }, { duplicateOf: null }, p).verdict).toBe('wake-now');

    const st = {
      lastTickAt: null, ticks: 0, lastKpi: null, kpiOk: null, breachSince: null, kpiHistory: [],
      acted: {}, sent: {}, voiceTurns: [], patterns: {},
      voiceDigest: Array.from({ length: 100 }, (_, i) => ({ at: new Date(T0 + i * 1_000).toISOString(), from: 'UX', ref: `mail:${i}`, body: `b${i}` })),
    };
    const atIso = new Date(T0 + 500_000).toISOString();
    const urgentMsgs: Array<{ msg: VoiceMessage; answer: boolean }> = [
      { msg: { id: 1, from: 'TC', channel: 'hand', kind: 'info', at: atIso, body: '✋ climb' }, answer: false },
      { msg: { id: 2, from: 'TC', channel: 'mail', kind: 'info', priority: 1, at: atIso, body: 'p0 alert' }, answer: false },
      { msg: { id: 3, from: 'TC', channel: 'mail', kind: 'question', at: atIso, body: 'question?' }, answer: false },
      { msg: { id: 4, from: 'TC', channel: 'mail', kind: 'decision', at: atIso, body: 'decide!' }, answer: false },
      { msg: { id: 5, from: 'TC', channel: 'mail', kind: 'info', at: atIso, body: 'reply to your ask' }, answer: true },
    ];
    for (const u of urgentMsgs) {
      expect(voiceLane(st, u.msg, u.answer, new Date(T0 + 500_000)).verdict).toBe('immediate');
    }
  });
});
