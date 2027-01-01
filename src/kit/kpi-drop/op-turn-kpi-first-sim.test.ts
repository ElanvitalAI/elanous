/**
 * SIM device — OP-TURN-KPI-FIRST (대표 12-02 21:4x · 21:5x). Scene: «작은 질문 20통 폭주 + 착지 하락(·초록 1/10)이 동시에».
 * Five seeds vary where the KPI incident lands among the 20 hand questions and the measured numbers. Every seed must show:
 *   ① COS receives the KPI incident; the priority queue ranks it before questions while a person's line still leads;
 *   ② OP's turn-start inbox folds the 20 questions into ONE delegation line to COS without an incident mail;
 *   ③ the bulletin's FIRST line carries the KPI numbers · the largest cause · its owner;
 *   ④ the pulse fires on the incident (event-driven) and its brief's FIRST line is the throughput verdict;
 *   ⑤ recovery resolves the incident by itself.
 * Expectations are literals (rule 11) — owners, lines and counts are spelled out here.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../../msg/msg-store.js';
import { postIncidentMail } from '../incident/live.js';
import { firstClassReason } from '../first-class-lane/index.js';
import { createNextTuiQueue } from '../../tui/core/queue.js';
import { seatInboxSnapshotText, resetInboxSnapshotMemory } from '../../msg/inbox-snapshot-turn.js';
import { bulletinWrite } from '../../loops/bulletin-write.js';
import { pulseEvent, runPulse, type PulseExtra, type PulseProbes } from '../../loops/op-pulse-run.js';
import type { PulseMeasure } from '../../loops/op-pulse.js';
import { pulseHeadLines, type TpRow } from './index.js';
import { kpiDropEventSince, kpiDropIncidentIo, kpiDropOpen, liveKpiDropPolicy, liveKpiHeadLine, syncKpiDrop } from './live.js';

const RHYTHM = join(import.meta.dir, '../../../graphs/triggers/op-pulse.rhythm.yaml');
const T = { landsPerH: 50, greensPerH: 10 }; // = graphs/policies/throughput-targets.yaml (LAND-TARGET-50 대표 12-07) — the throughput row the controller would write
let dir: string; let store: MsgStore; let phaseOff: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'op-turn-kpi-first-'));
  store = new MsgStore(join(dir, 'messages.db'));
  phaseOff = process.env.ELANOUS_PHASE_OFF; process.env.ELANOUS_PHASE_OFF = '1'; // the shipped targets (50 · 10 · LAND-TARGET-50 대표 12-07), no open OP phase
  resetInboxSnapshotMemory();
});
afterEach(() => {
  try { store.close(); } catch { /* closed */ }
  if (phaseOff === undefined) delete process.env.ELANOUS_PHASE_OFF; else process.env.ELANOUS_PHASE_OFF = phaseOff;
  rmSync(dir, { recursive: true, force: true });
});

/** mulberry32 — a fixed seed → the same scene every run. */
const rng = (seed: number) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const writeRows = (rows: TpRow[]) => {
  mkdirSync(join(dir, 'loops'), { recursive: true });
  writeFileSync(join(dir, 'loops', 'throughput-controller.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
};
const hand = (i: number) => store.post({ from: `HAND-AGY-${i}`, to: 'OP', kind: 'question', intent: 'decision', body: `HAND-34 집계 창은 어디? (${i})` });

describe('SIM «질문 20통 폭주 + KPI 하락» — OP 첫 턴이 KPI 사건부터', () => {
  // The detector routes to the bottleneck owner (COS fallback), not OP. An incident
  // addressed to OP still has to lead OP's inbox; test that real delivery separately.
  test('an OP-bound KPI incident leads the inbox ahead of delegated questions', () => {
    for (let i = 1; i <= 20; i++) hand(i);
    const notice = postIncidentMail(store, {
      from: 'THROUGHPUT', to: 'OP', key: 'incident:kpi-drop:op-test:1',
      body: 'KPI 하락 — 착지 5/50 · 초록 1/10', meta: { priority: 1 },
    });
    const mail = store.list('OP', 0, 200).filter((m) => m.from === 'THROUGHPUT');
    expect(notice.fresh).toBe(true);
    expect(mail.length).toBe(1);
    expect(mail[0]!.id).toBe(notice.id);
    expect(mail[0]!.kind).toBe('event');
    expect(mail[0]!.priority).toBe(1);
    const block = seatInboxSnapshotText('OP', { openStore: () => store, now: () => new Date('2026-12-02T12:33:00Z') })!.split('\n');
    expect(block[0]).toStartWith('## Inbox (unhandled) — 21 unread');
    expect(block[1]).toBe('먼저 (대표 원문 · KPI·국면 사건 — 이 턴은 여기부터)');
    expect(block[2]).toStartWith(`  #${notice.id} · THROUGHPUT · event · KPI 하락 — 착지 5/50`);
    expect(block[3]).toStartWith('손 질문 20통 → 위임 COS (OP 가 직접 답하지 않는다');
    expect(block.filter((line) => line.includes('HAND-AGY-')).length).toBe(0);
  });

  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}`, async () => {
      const r = rng(seed);
      const before = Math.floor(r() * 21);                 // questions that arrive before the incident (0..20)
      const lands = [5, 6, 7, 5, 6][seed - 1]!;            // both rows (lands+2 · lands) under 10 = 20 × 0.5
      const greens = 1;                                     // 12:32Z 실측 «초록 1/10»
      const now = new Date(Date.parse('2026-12-02T12:32:00Z') + seed * 60_000);
      const rows: TpRow[] = [
        { at: '2026-12-02T12:00:00Z', lands: lands + 2, greens, verdict: 'hot-file-churn', lever: 'L-HOT-LANE', actor: 'machine', owner: 'authors · land graph', signal: 'churn 32 in 2h' },
        { at: '2026-12-02T12:30:00Z', lands, greens, verdict: 'hot-file-churn', lever: 'L-HOT-LANE', actor: 'machine', owner: 'authors · land graph', signal: 'churn 32 in 2h' },
      ];
      writeRows(rows);
      for (let i = 1; i <= before; i++) hand(i);
      // ③ the detector: the live io (ledger in `dir`) whose mail goes through the real incident mail writer into this store
      const io = kpiDropIncidentIo(dir, liveKpiDropPolicy().mailPriority, (key, to, body, meta) => postIncidentMail(store, { from: 'THROUGHPUT', key, to, body, ...(meta ? { meta } : {}) }));
      const refusals = [...Array(41).fill({ cls: 'ratchet-preflight' }), ...Array(9).fill({ cls: 'merge-conflict' })];
      expect(syncKpiDrop(dir, { slots: 3, idleHands: 32 }, now, { io, refusals })).toBe('opened');
      expect(syncKpiDrop(dir, { slots: 3, idleHands: 32 }, now, { io, refusals })).toBe('merged'); // same fault → one incident, no 2nd mail
      for (let i = before + 1; i <= 20; i++) hand(i);

      const opMail = store.list('OP', 0, 200);
      expect(opMail.length).toBe(20);
      expect(opMail.filter((m) => m.from === 'THROUGHPUT').length).toBe(0);
      const incident = store.list('COS', 0, 200).filter((m) => m.from === 'THROUGHPUT');
      expect(incident.length).toBe(1);
      expect(incident[0]!.priority).toBe(1);
      expect(incident[0]!.body).toContain('KPI 하락 — 착지');
      expect(incident[0]!.body).toContain('묶는 병목 hot-file-churn → L-HOT-LANE (주인 authors · land graph)');
      expect(incident[0]!.body).toContain('원인 후보: 거절 ratchet-preflight 41·merge-conflict 9 (2h) · 슬롯 3 · 유휴 손 32');

      // ① A priority queue ranks the incident ahead of questions regardless of arrival order.
      const q = createNextTuiQueue({ log: () => {} });
      for (const m of [...opMail, ...incident].sort((a, b) => a.id - b.id)) {
        const fc = firstClassReason({ kind: m.kind ?? null, intent: m.intent ?? null, priority: m.priority ?? null, crownDirective: m.crownDirective ?? null, refs: m.refs ?? null });
        expect(fc).toBe(m.from === 'THROUGHPUT' ? 'incident' : 'card');
        q.enqueueNotice(m.body, 'seat-mail', { msgId: m.id, ...(fc ? { firstClass: fc } : {}), mailClass: 'P0', mailRank: 0 });
      }
      q.enqueue('사람 한 줄');                                // a person's line still leads (11-30 P0)
      const first = q.dequeue();
      expect(first.kind === 'submit' && first.itemKind).toBe('user');
      const second = q.dequeue();
      expect(second.kind === 'submit' && second.msgId).toBe(incident[0]!.id);

      // ② OP receives no incident mail; the 20 questions fold into ONE delegation line to COS.
      const block = seatInboxSnapshotText('OP', { openStore: () => store, now: () => now })!.split('\n');
      expect(block[0]).toStartWith('## Inbox (unhandled) — 20 unread');
      expect(block.some((line) => line.startsWith('손 질문 20통 → 위임 COS (OP 가 직접 답하지 않는다'))).toBe(true);
      expect(block.some((line) => line.includes('THROUGHPUT'))).toBe(false);
      expect(block.filter((l) => l.includes('HAND-AGY-')).length).toBe(0);

      // ③ the bulletin's first line (graph-written)
      mkdirSync(join(dir, 'seat', 'OPS'), { recursive: true });
      await bulletinWrite({ graphId: 'op-bulletin', runId: `run-${seed}`, input: { stage: 'shadow', window: now.toISOString(), attempt: 1, shadowDir: join(dir, 'shadow'), vars: { stateRoot: dir, seatState: join(dir, 'seat') } },
        nodeInput: { from: 'OP' } }, { now: () => now, facts: async () => ({ phase: 'build', landedTotal: 41000, idleSeats: [], handsUp: 21 }), recipients: () => ['TC'] });
      const bulletin = readFileSync(join(dir, 'seat', 'OPS', 'BULLETIN-NOW.md'), 'utf8').split('\n');
      expect(bulletin[0]).toBe(`KPI 착지 ${lands}/50h (▼2) · 초록 1/10h (→) · 가장 큰 하락 원인 hot-file-churn — churn 32 in 2h · 주인 authors · land graph · ⚠ KPI 하락 사건 열림`);
      expect(liveKpiHeadLine(dir, now.getTime())).toBe(bulletin[0]);

      // ④ the pulse: the incident fires it (event-driven, before the 120-min quiet cadence) and its first line is the verdict
      const lastPulse = new Date(now.getTime() - 10 * 60_000).toISOString();
      const probes: PulseProbes = {
        now: () => now, localHour: () => 14, schedules: () => [], crownMails: () => [],
        kpiEvent: (since) => kpiDropEventSince(dir, since),
        measure: async () => ({ measure: { at: now.toISOString(), version: '0.4.4', landedPerH: lands, greenPerH: greens, judgeQueue: 0, judgeWaitMedianMin: null, budget: [], unmeasured: [], spaces: [] } as PulseMeasure,
          extra: { landed3hPerH: lands, green3hPerH: greens, readyBacklog: 9, openInScope: 10, demand: { newP0PerH: 0, baselineP0PerH: 1, activeRequirements: 1, readyBacklogGrowthPerH: 0 }, gateWaitMin: null, reviewWaitMin: null, landQueue: null } as PulseExtra }),
        throughput: async () => ({ block: '## 처리량 제어 (throughput controller)', head: pulseHeadLines({ lands, greens, targets: T, binding: 'hot-file-churn', lever: 'L-HOT-LANE', actor: 'machine', owner: 'authors · land graph', wake: 'TRAIN-MANAGER' }, kpiDropOpen(dir)?.open === true).join('\n') }),
      };
      const ev = pulseEvent(probes, lastPulse, now);
      expect(ev?.key).toStartWith('kpi-drop:');
      expect(pulseEvent(probes, new Date(now.getTime() + 60_000).toISOString(), now)).toBeNull(); // the same episode fires once
      const pr = await runPulse(probes, { rhythmPath: RHYTHM, seatState: join(dir, 'seat'), stateRoot: join(dir, 'pulse-state'), window: `w${seed}`, stage: 'shadow' });
      expect(pr.outcome).toBe('turn');
      const brief = pr.brief!.split('\n');
      expect(brief[0]).toBe(`[pulse 첫 줄] 착지 ${lands}/50 · 초록 1/10 · 묶는 병목 hot-file-churn · 손잡이 L-HOT-LANE (기계) · 주인 authors · land graph · ⚠ KPI 하락 사건 열림 — 이 턴은 이것부터`);
      expect(brief[1]).toBe("기계 손잡이 L-HOT-LANE — OP 가 손으로 하지 않는다. 기계 카드가 안 움직이면 주인 깨우기: eln msg post --from OP --to TRAIN-MANAGER --kind request --body 'L-HOT-LANE 처리 — hot-file-churn'");
      expect(pr.brief).toContain('목표 ≥ 50'); // ③ rhythm targets from throughput-targets.yaml (the old fixed 10 is gone)

      // ⑤ recovery: two rows back over the line → resolved by itself (no mail to OP)
      const back: TpRow[] = [...rows, { ...rows[1]!, at: '2026-12-02T13:00:00Z', lands: 30, greens: 6 }, { ...rows[1]!, at: '2026-12-02T13:30:00Z', lands: 35, greens: 7 }];
      expect(syncKpiDrop(dir, { slots: 3, idleHands: 4 }, new Date(now.getTime() + 3_600_000), { io, refusals: [], rows: back.slice(-2) })).toBe('resolved');
      expect(kpiDropOpen(dir)?.open).toBe(false);
      expect(store.list('COS', 0, 200, { includeAcked: true }).filter((m) => m.from === 'THROUGHPUT').length).toBe(1); // one mail per episode
      expect(store.list('OP', 0, 200, { includeAcked: true }).filter((m) => m.from === 'THROUGHPUT').length).toBe(0);
    });
  }
});
