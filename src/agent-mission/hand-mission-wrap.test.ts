// HAND-MISSION-WRAP-PILOT (0.4.4 P0) — full 13-row verification scenario matrix E4 test:
//   1. mid-turn (턴 중)
//   2. burst (폭주)
//   3. needs-approval (승인 대기)
//   4. stall-crash (멈춤/크래시)
//   5. parent-restart-rail (부모 재시작/레일)
//   6. context-compact (맥락 압축)
//   7. long-lived-24h (장수 · 24h 미확인 우편 0 · 처리량 기준 이상)
//   8. human-intervention (사람 개입)
//   9. info-vs-request (정보성 자동 소비 vs 요청 전달)
//  10. reply-path (답장 경로 · 부모 eln 신원 · replyTo)
//  11. three-cli-parity (세 CLI 차이: agy · claude · codex + 파일럿 2손 agy+claude)
//  12. remote-host (원격 호스트 정상 + 장애 시 fail-closed)
//  13. concurrent-n (동시 N 손 독립 원장 · 교차 유출 0 · 미확인 0)
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkerState } from '../worker/contract.js';
import type { MissionAgent, MissionReplyMessageFields } from './mission-out.js';
import {
  classifyMailDisposition,
  defaultPilotHandPair,
  HandMissionWrapper,
  type FederationMailItem,
  type HandMissionWrapPorts,
  type HandWorkerSnapshot,
} from './hand-mission-wrap.js';

const tmpDirs: string[] = [];
const baseEpochMs = Date.UTC(2026, 11, 1, 0, 0, 0);
const defaultDeadlineIso = new Date(baseEpochMs + 12 * 3_600_000).toISOString();
const urgentDeadlineIso = new Date(baseEpochMs + 14 * 3_600_000).toISOString();

function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'hand-mission-wrap-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

interface SyntheticHandHarness {
  inbox: FederationMailItem[];
  acked: Map<number, string>;
  postedReplies: Array<{ from: string; to: string; replyTo: number; body: string; kind: string }>;
  missionReplies: Array<{ missionId: string; text: string; fields: MissionReplyMessageFields; sequence: number }>;
  worker: HandWorkerSnapshot;
  seq: number;
  respawnCount: number;
  ports: HandMissionWrapPorts;
}

function createHarness(initialState: WorkerState = 'idle'): SyntheticHandHarness {
  const h: SyntheticHandHarness = {
    inbox: [],
    acked: new Map(),
    postedReplies: [],
    missionReplies: [],
    worker: { state: initialState, humanActive: false, hostHealthy: true },
    seq: 0,
    respawnCount: 0,
    ports: null as unknown as HandMissionWrapPorts,
  };
  let nextReplyId = 9000;
  h.ports = {
    fetchMail: (seatId, afterId) => h.inbox.filter((m) => m.to === seatId && m.id > afterId),
    ackMail: (_seatId, mailId, reason) => { h.acked.set(mailId, reason); },
    postReply: (msg) => {
      h.postedReplies.push({ ...msg });
      return ++nextReplyId;
    },
    workerState: () => ({ ...h.worker }),
    sendMissionReply: (missionId, text, fields) => {
      h.seq += 1;
      h.missionReplies.push({ missionId, text, fields, sequence: h.seq });
      return { accepted: true, sequence: h.seq };
    },
    respawnMission: ({ seatId }) => {
      h.respawnCount += 1;
      return { missionId: `mis-${seatId}-gen${h.respawnCount + 1}` };
    },
  };
  return h;
}

function mail(over: Partial<FederationMailItem> & Pick<FederationMailItem, 'id' | 'to' | 'body'>): FederationMailItem {
  return {
    from: 'DSP',
    kind: 'request',
    priority: 'P1',
    deadline: defaultDeadlineIso,
    createdAt: new Date(baseEpochMs + over.id * 1_000).toISOString(),
    ...over,
  };
}

describe('HAND-MISSION-WRAP-PILOT — 13-scenario verification matrix', () => {
  test('1. mid-turn (턴 중): mail arriving while working is deferred cleanly and delivered with accepted sequence when idle', async () => {
    const h = createHarness('working');
    const wrap = new HandMissionWrapper({ seatId: 'pilot-agy-1', agent: 'agy', missionId: 'mis-1', ports: h.ports });
    h.inbox.push(mail({ id: 101, to: 'pilot-agy-1', body: 'implement cell X' }));

    const t1 = await wrap.tick(baseEpochMs);
    expect(t1.deferredReason).toBe('mid-turn-working');
    expect(t1.delivered).toEqual([]);
    expect(t1.pendingCount).toBe(1);
    expect(h.acked.has(101)).toBe(false);

    h.worker = { state: 'idle' };
    const t2 = await wrap.tick(baseEpochMs + 5_000);
    expect(t2.delivered).toEqual([{ mailId: 101, sequence: 1 }]);
    expect(t2.inFlightCount).toBe(1);
    expect(h.missionReplies[0]!.fields.replyTo).toBe(101);
  });

  test('2. burst (폭주): 24 mixed mails prioritize P0 > P1 > P2, auto-consume info, 0 drops, 0 duplicate sequences', async () => {
    const h = createHarness('idle');
    const wrap = new HandMissionWrapper({ seatId: 'pilot-agy-1', agent: 'agy', missionId: 'mis-burst', batchCap: 4, ports: h.ports });
    for (let i = 1; i <= 8; i++) h.inbox.push(mail({ id: i, to: 'pilot-agy-1', kind: 'status', priority: undefined, body: `info-${i}` }));
    for (let i = 9; i <= 14; i++) h.inbox.push(mail({ id: i, to: 'pilot-agy-1', kind: 'request', priority: 'P2', body: `p2-${i}` }));
    for (let i = 15; i <= 20; i++) h.inbox.push(mail({ id: i, to: 'pilot-agy-1', kind: 'request', priority: 'P1', body: `p1-${i}` }));
    for (let i = 21; i <= 24; i++) h.inbox.push(mail({ id: i, to: 'pilot-agy-1', kind: 'request', priority: 'P0', body: `p0-${i}` }));

    const t1 = await wrap.tick(baseEpochMs);
    expect(t1.autoConsumed).toBe(8);
    // First batch must be strictly the 4 P0 mails!
    expect(t1.delivered.map((d) => d.mailId)).toEqual([21, 22, 23, 24]);

    // Drain remaining 12 requests across 3 more ticks and confirm every reply.
    const allDelivered = [...t1.delivered];
    for (let step = 0; step < 3; step++) {
      const tn = await wrap.tick(baseEpochMs + (step + 1) * 1_000);
      allDelivered.push(...tn.delivered);
    }
    expect(allDelivered.length).toBe(16);
    expect(new Set(allDelivered.map((d) => d.sequence)).size).toBe(16);
    for (const d of allDelivered) {
      const c = await wrap.confirmReply({ mailId: d.mailId, sequence: d.sequence, replyBody: `done ${d.mailId}` });
      expect(c.ok).toBe(true);
    }
    expect(h.acked.size).toBe(24);
  });

  test('3. needs-approval (승인 대기): holds actionable requests cleanly until approval clears, then drains with sequence receipt', async () => {
    const h = createHarness('needs-approval');
    const wrap = new HandMissionWrapper({ seatId: 'pilot-claude-1', agent: 'claude', missionId: 'mis-appr', ports: h.ports });
    h.inbox.push(mail({ id: 201, to: 'pilot-claude-1', body: 'next task' }));

    const t1 = await wrap.tick(baseEpochMs);
    expect(t1.deferredReason).toBe('needs-approval');
    expect(t1.delivered).toEqual([]);
    expect(h.acked.has(201)).toBe(false);

    h.worker = { state: 'idle' };
    const t2 = await wrap.tick(baseEpochMs + 2_000);
    expect(t2.delivered).toEqual([{ mailId: 201, sequence: 1 }]);
  });

  test('4. stall-crash (멈춤/크래시): unconfirmed in-flight mail is NEVER falsely acked, child respawns, and request redelivers cleanly', async () => {
    const h = createHarness('idle');
    const wrap = new HandMissionWrapper({ seatId: 'pilot-agy-1', agent: 'agy', missionId: 'mis-gen1', ports: h.ports });
    h.inbox.push(mail({ id: 301, to: 'pilot-agy-1', body: 'critical repair' }));

    const t1 = await wrap.tick(baseEpochMs);
    expect(t1.delivered).toEqual([{ mailId: 301, sequence: 1 }]);
    expect(h.acked.has(301)).toBe(false);

    // Child stalls before confirming -> wrapper requeues 301 and respawns mis-gen2.
    h.worker = { state: 'stalled' };
    const t2 = await wrap.tick(baseEpochMs + 10_000);
    expect(t2.respawned).toBe(true);
    expect(wrap.currentMissionId()).toBe('mis-pilot-agy-1-gen2');
    expect(t2.pendingCount).toBe(1);
    expect(t2.inFlightCount).toBe(0);
    expect(h.acked.has(301)).toBe(false);

    // Respawned child becomes idle -> redelivers 301 with sequence 2, confirms reply, acks 301.
    h.worker = { state: 'idle' };
    const t3 = await wrap.tick(baseEpochMs + 12_000);
    expect(t3.delivered).toEqual([{ mailId: 301, sequence: 2 }]);
    const stale = await wrap.confirmReply({ mailId: 301, sequence: 1, replyBody: 'stale gen1' });
    expect(stale.ok).toBe(false);
    const fresh = await wrap.confirmReply({ mailId: 301, sequence: 2, replyBody: 'repaired on gen2' });
    expect(fresh.ok).toBe(true);
    expect(h.acked.get(301)).toBe('mission-reply-seq:2');
  });

  test('5. parent-restart-rail (부모 재시작/레일): durable ledger restores cursor, pending, and in-flight with 0 duplicates and 0 skips', async () => {
    const dir = makeTmpDir();
    const statePath = join(dir, 'pilot-agy-1-wrap.json');
    const h = createHarness('idle');
    h.inbox.push(mail({ id: 401, to: 'pilot-agy-1', body: 'before restart' }));

    const wrap1 = new HandMissionWrapper({ seatId: 'pilot-agy-1', agent: 'agy', missionId: 'mis-r1', statePath, ports: h.ports });
    const t1 = await wrap1.tick(baseEpochMs);
    expect(t1.delivered).toEqual([{ mailId: 401, sequence: 1 }]);

    // Simulate parent process restart / rail update: construct fresh HandMissionWrapper from statePath.
    h.inbox.push(mail({ id: 402, to: 'pilot-agy-1', body: 'after restart' }));
    const wrap2 = new HandMissionWrapper({ seatId: 'pilot-agy-1', agent: 'agy', missionId: 'mis-ignored', statePath, ports: h.ports });
    expect(wrap2.currentMissionId()).toBe('mis-r1');

    const t2 = await wrap2.tick(baseEpochMs + 5_000);
    // 401 was NOT re-delivered; only 402 is newly delivered!
    expect(t2.delivered).toEqual([{ mailId: 402, sequence: 2 }]);
    expect((await wrap2.confirmReply({ mailId: 401, sequence: 1, replyBody: 'done 401' })).ok).toBe(true);
    expect((await wrap2.confirmReply({ mailId: 402, sequence: 2, replyBody: 'done 402' })).ok).toBe(true);
    expect(h.acked.size).toBe(2);
  });

  test('6. context-compact (맥락 압축): preserves parent eln identity, cursor, and active replyTo binding across compaction', async () => {
    const dir = makeTmpDir();
    const statePath = join(dir, 'compact-wrap.json');
    const h = createHarness('idle');
    h.inbox.push(mail({ id: 501, from: 'OP', to: 'pilot-claude-1', body: 'long task before compact' }));

    const wrap = new HandMissionWrapper({ seatId: 'pilot-claude-1', agent: 'claude', missionId: 'mis-cmp', statePath, ports: h.ports });
    await wrap.tick(baseEpochMs);
    wrap.handleContextCompact();

    const res = await wrap.confirmReply({ mailId: 501, sequence: 1, replyBody: 'post-compact answer' });
    expect(res.ok).toBe(true);
    expect(h.postedReplies[0]).toEqual({
      from: 'pilot-claude-1',
      to: 'OP',
      replyTo: 501,
      body: 'post-compact answer',
      kind: 'reply',
    });
    expect(wrap.snapshotState().metrics.compactionsSurvived).toBe(1);
  });

  test('7. long-lived-24h (장수): 24 virtual hours × 96 mails -> 0 unacked mails, bounded state, throughput >= baseline', async () => {
    const h = createHarness('idle');
    let now = baseEpochMs;
    const wrap = new HandMissionWrapper({ seatId: 'pilot-agy-1', agent: 'agy', missionId: 'mis-24h', ports: h.ports, now: () => now });

    // 24 hours, 4 mails per hour (2 info + 2 actionable requests = 96 mails total).
    let nextId = 1;
    for (let hour = 0; hour < 24; hour++) {
      now = baseEpochMs + hour * 3_600_000;
      h.inbox.push(
        mail({ id: nextId++, to: 'pilot-agy-1', kind: 'status', priority: undefined, body: `hb-${hour}-a` }),
        mail({ id: nextId++, to: 'pilot-agy-1', kind: 'report', priority: undefined, body: `hb-${hour}-b` }),
        mail({ id: nextId++, to: 'pilot-agy-1', kind: 'request', priority: 'P1', body: `work-${hour}-a` }),
        mail({ id: nextId++, to: 'pilot-agy-1', kind: 'request', priority: 'P1', body: `work-${hour}-b` }),
      );
      const rep = await wrap.tick(now);
      for (const d of rep.delivered) {
        now += 30_000;
        const ok = await wrap.confirmReply({ mailId: d.mailId, sequence: d.sequence, replyBody: `done ${d.mailId}`, nowMs: now });
        expect(ok.ok).toBe(true);
      }
    }

    const snap = wrap.snapshotState();
    const unacked24h = h.inbox.length - h.acked.size;
    expect(unacked24h).toBe(0);
    expect(snap.pending.length).toBe(0);
    expect(snap.inFlight.length).toBe(0);
    expect(snap.metrics.autoConsumedInfo).toBe(48);
    expect(snap.metrics.completedReplies).toBe(48);
    // Throughput: 48 completed requests / 24h = 2.0/h >= baseline 1.0/h
    expect(snap.metrics.completedReplies / 24).toBeGreaterThanOrEqual(1);
  });

  test('8. human-intervention (사람 개입): yields immediately while human is typing, resumes cleanly after', async () => {
    const h = createHarness('idle');
    h.worker = { state: 'idle', humanActive: true };
    const wrap = new HandMissionWrapper({ seatId: 'pilot-agy-1', agent: 'agy', missionId: 'mis-hum', ports: h.ports });
    h.inbox.push(mail({ id: 701, to: 'pilot-agy-1', body: 'background task' }));

    const t1 = await wrap.tick(baseEpochMs);
    expect(t1.deferredReason).toBe('human-active');
    expect(t1.delivered).toEqual([]);

    h.worker = { state: 'idle', humanActive: false };
    const t2 = await wrap.tick(baseEpochMs + 3_000);
    expect(t2.delivered).toEqual([{ mailId: 701, sequence: 1 }]);
  });

  test('9. info-vs-request (정보성 vs 요청): passive status/report auto-consumed without waking child; request/P0/needsReply delivered', async () => {
    expect(classifyMailDisposition(mail({ id: 1, to: 's', kind: 'status', priority: undefined, body: 'ok' }))).toBe('auto-consume-info');
    expect(classifyMailDisposition(mail({ id: 2, to: 's', kind: 'report', priority: undefined, body: 'done' }))).toBe('auto-consume-info');
    expect(classifyMailDisposition(mail({ id: 3, to: 's', kind: 'note', priority: undefined, needsReply: true, body: 'please confirm' }))).toBe('deliver-request');
    expect(classifyMailDisposition(mail({ id: 4, to: 's', kind: 'report', priority: 'P0', body: 'urgent conflict' }))).toBe('deliver-request');
    expect(classifyMailDisposition(mail({ id: 5, to: 's', kind: 'request', priority: 'P2', body: 'review' }))).toBe('deliver-request');

    const h = createHarness('working');
    const wrap = new HandMissionWrapper({ seatId: 'pilot-agy-1', agent: 'agy', missionId: 'mis-info', ports: h.ports });
    h.inbox.push(mail({ id: 801, to: 'pilot-agy-1', kind: 'status', priority: undefined, body: 'passive status' }));
    const t1 = await wrap.tick(baseEpochMs);
    // Auto-consumed EVEN while child is working, without sending any mission reply!
    expect(t1.autoConsumed).toBe(1);
    expect(h.acked.get(801)).toBe('auto-consumed:info');
    expect(h.missionReplies.length).toBe(0);
  });

  test('10. reply-path (답장 경로): reply carries parent eln seat identity + exact replyTo and acks only after reply succeeds', async () => {
    const h = createHarness('idle');
    const wrap = new HandMissionWrapper({ seatId: 'pilot-claude-1', agent: 'claude', missionId: 'mis-rep', ports: h.ports });
    h.inbox.push(mail({ id: 901, from: 'JUD', to: 'pilot-claude-1', kind: 'request', priority: 'P0', deadline: urgentDeadlineIso, body: 'attach E4' }));

    const t1 = await wrap.tick(baseEpochMs);
    expect(h.missionReplies[0]!.fields).toMatchObject({
      kind: 'request',
      priority: 'P0',
      deadline: urgentDeadlineIso,
      replyTo: 901,
      who: 'pilot-claude-1',
    });
    expect(h.acked.has(901)).toBe(false);

    const c = await wrap.confirmReply({ mailId: 901, sequence: t1.delivered[0]!.sequence, replyBody: 'E4 attached' });
    expect(c.ok).toBe(true);
    expect(h.postedReplies[0]!.from).toBe('pilot-claude-1');
    expect(h.postedReplies[0]!.to).toBe('JUD');
    expect(h.postedReplies[0]!.replyTo).toBe(901);
    expect(h.acked.get(901)).toBe('mission-reply-seq:1');
  });

  test('11. three-cli-parity (세 CLI 차이) + pilot pair (agy 1 + claude 1)', async () => {
    const pair = defaultPilotHandPair('local');
    expect(pair.map((p) => p.agent)).toEqual(['agy', 'claude']);

    const backends = ['agy', 'claude', 'codex'] as const satisfies readonly MissionAgent[];
    for (const [idx, backend] of backends.entries()) {
      const seat = `pilot-${backend}-1`;
      const h = createHarness('idle');
      const wrap = new HandMissionWrapper({ seatId: seat, agent: backend, missionId: `mis-${backend}`, ports: h.ports });
      h.inbox.push(mail({ id: 1000 + idx, to: seat, body: `run on ${backend}` }));
      const t = await wrap.tick(baseEpochMs);
      expect(t.delivered.length).toBe(1);
      // claude/codex carry explicit agent field; agy runs via ACP without forcing codex/claude enum.
      if (backend === 'agy') expect(h.missionReplies[0]!.fields.agent).toBeUndefined();
      else expect(h.missionReplies[0]!.fields.agent).toBe(backend);
      expect((await wrap.confirmReply({ mailId: 1000 + idx, sequence: 1, replyBody: `ok ${backend}` })).ok).toBe(true);
    }
  });

  test('12. remote-host (원격 호스트): delivers on healthy remote host and fails closed without acking when host is down', async () => {
    const h = createHarness('idle');
    h.worker = { state: 'idle', hostHealthy: false };
    const wrap = new HandMissionWrapper({ seatId: 'pilot-agy-remote', agent: 'agy', host: 'sim-host-a', missionId: 'mis-rem', ports: h.ports });
    h.inbox.push(mail({ id: 1101, to: 'pilot-agy-remote', body: 'remote work' }));

    const tDown = await wrap.tick(baseEpochMs);
    expect(tDown.deferredReason).toBe('remote-host-unhealthy:sim-host-a');
    expect(tDown.delivered).toEqual([]);
    expect(h.acked.has(1101)).toBe(false);

    h.worker = { state: 'idle', hostHealthy: true };
    const tUp = await wrap.tick(baseEpochMs + 5_000);
    expect(tUp.delivered).toEqual([{ mailId: 1101, sequence: 1 }]);
    expect((await wrap.confirmReply({ mailId: 1101, sequence: 1, replyBody: 'remote done' })).ok).toBe(true);
    expect(h.acked.get(1101)).toBe('mission-reply-seq:1');
  });

  test('13. concurrent-n (동시 N): 3 wrapped hands run concurrently with isolated ledgers, 0 cross-bleed, and 0 unacked mail', async () => {
    const dir = makeTmpDir();
    const specs: Array<{ seatId: string; agent: MissionAgent; host: string }> = [
      { seatId: 'pilot-agy-1', agent: 'agy', host: 'sim-host-a' },
      { seatId: 'pilot-claude-1', agent: 'claude', host: 'sim-host-b' },
      { seatId: 'pilot-codex-1', agent: 'codex', host: 'sim-host-c' },
    ];

    const runners = specs.map((s) => {
      const h = createHarness('idle');
      const wrap = new HandMissionWrapper({
        seatId: s.seatId,
        agent: s.agent,
        host: s.host,
        missionId: `mis-${s.seatId}`,
        statePath: join(dir, `${s.seatId}.json`),
        ports: h.ports,
      });
      for (let k = 1; k <= 3; k++) {
        h.inbox.push(mail({ id: k, to: s.seatId, body: `${s.seatId}-job-${k}` }));
      }
      return { spec: s, h, wrap };
    });

    await Promise.all(runners.map(async ({ h, wrap }) => {
      const rep = await wrap.tick(baseEpochMs);
      expect(rep.delivered.length).toBe(3);
      for (const d of rep.delivered) {
        const ok = await wrap.confirmReply({ mailId: d.mailId, sequence: d.sequence, replyBody: `done ${wrap.seatId}#${d.mailId}` });
        expect(ok.ok).toBe(true);
      }
      expect(h.acked.size).toBe(3);
      expect(h.postedReplies.every((r) => r.from === wrap.seatId)).toBe(true);
    }));
  });
});
