// STUCK-HAND-DETECTION (0.4.2 P0) — E4 synthetic verification across 5 seeds (LLM 0 · network 0 · isolated universe):
//   1. 5 hands blocked waiting on OP → within 10 min, both fed-observe snapshot (상황판) and throughput-controller (처리량 장치)
//      observe stuck=5 · waiting owner=OP · max wait N min · immediate OP decision card (independent of 30m escalation).
//   2. Supply 0 (readyCells=0) is NEVER misread as on-target, while unmeasured (readyCells=null) is recorded in unmeasured.
//   3. els states strictly separate `idle` vs `blocked`, query remote panels, and represent query failures as `unknown` + reason.
//   4. Remote hand codex fuel total exhaustion connects to ONE GUARDIAN incident (normal · unmeasured · exhausted · duplicate · resolved).
//   5. Existing ✋ escalation policy delivers important decision cards to owner (<10m), climbs ladder at >=30m unanswered,
//      never folds important decisions into passive digest or drops them by voice caps, and deduplicates repeat events.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildFedSnapshot, formatSnapshot, type FedSources } from '../../../fed-observe/snapshot.js';
import {
  classifyElsPaneState, evaluateStuckDecisionAndEscalation, queryRemotePanels, readHandStuckPolicy,
  REMOTE_CODEX_FUEL_INCIDENT_KEY, summarizeStuckHands, syncRemoteCodexFuelExhaustedIncident,
  type RemotePanelProbe,
} from '../../../kit/hand-stuck/index.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { HOUR_MS, MINUTE_MS } from '../../../kit/kpi/index.js';
import { parseIncidentPolicy, POLICY_PATH as INCIDENT_POLICY_PATH, type IncidentIo, type IncidentNotice } from '../../../kit/incident/index.js';
import { decideThroughput, executeThroughput, renderThroughputBlock, type ThroughputSnapshot } from '../../../loops/throughput-controller.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const makeTmp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

const POLICY = readHandStuckPolicy();
const INCIDENT_POLICY = parseIncidentPolicy(readFileSync(INCIDENT_POLICY_PATH, 'utf8')).policy!;

function makeIncidentIo(stateRoot: string): { io: IncidentIo; notices: IncidentNotice[] } {
  const notices: IncidentNotice[] = [];
  const io: IncidentIo = {
    stateRoot,
    policy: INCIDENT_POLICY,
    notify: (n) => {
      notices.push(n);
    },
  };
  return { io, notices };
}

function baseFedSources(now: Date, over: Partial<FedSources> = {}): FedSources {
  const recent = new Date(now.getTime() - 3 * MINUTE_MS).toISOString();
  return {
    now,
    installedSha: 'deadbeef00',
    panes: [],
    pool: [],
    turns: [],
    errors: [],
    queues: [],
    mail: [],
    hands: [],
    blocks: [],
    landingFreeze: null,
    landHolds: [],
    commitments: { seat: 'OP', open: 1, overdue: 0, action: 0 },
    land: { lastAt: recent, landedToday: 12, pending: 0, mode: 'live' },
    judge: { queue: 0, medianWaitMin: 2 },
    loops: { windowMin: 60, ok: 8, goalNotMet: 0, failed: 0, stale: 0, running: 0, failing: [] },
    release: { version: '0.4.2', green: 10, yellow: 5, total: 15 },
    kpi: { landedPerHour: 12, opInboundPerHour: 4, idleWithWork: [] },
    unmeasured: [],
    ...over,
  };
}

function baseThroughputSnap(now: Date, over: Partial<ThroughputSnapshot> = {}): ThroughputSnapshot {
  return {
    now: now.toISOString(),
    version: '0.4.2',
    targets: { landsPerH: 10, greensPerH: 10 },
    landsLastHour: 12,
    graphLandsLastHour: 12,
    greensLastHour: 12,
    judgeReady: [],
    landsWithoutCell: 0,
    land: { readyToLand: 0, slots: 2, mode: 'live', lastTickAgeMin: 2, avgTickMin: 5 },
    churn: [],
    openPrs: [],
    awaitingPregate: [],
    receipts: [],
    pregateHosts: ['sim-host-a', 'sim-host-b'],
    hands: { free: [], holdingIdle: [], working: 5 },
    frozen: [],
    blockedHands: [],
    readyCells: 20,
    throughputCards: 8,
    unmeasured: [],
    ...over,
  };
}

describe('STUCK-HAND-DETECTION policy & E4 across 5 seeds', () => {
  test('graphs/policies/hand-stuck.yaml exposes detection policy numbers', () => {
    expect(POLICY.detection).toEqual({
      cardHandsMin: 3,
      cardWindowMin: 10,
      escalateUnansweredMin: 30,
      recentBlockWindowMin: 60,
    });
  });

  for (const seed of SEEDS) {
    test(`seed ${seed} · E4: 5 hands waiting on OP (<10m) surface on board + throughput + immediate OP decision card (separate from 30m escalation)`, async () => {
      const now = new Date(Date.parse('2026-12-01T06:00:00.000Z') + seed * HOUR_MS);
      const nowMs = now.getTime();
      const maxWait = 5 + (seed % 5); // 6..9 min (strictly inside 10 min window and < 30 min escalation)
      const ages = [2, 3, 4, maxWait - 1, maxWait];
      const seats = ages.map((_, i) => `SIM-H-${seed}-${i + 1}`);
      const blocks = seats.map((seat, i) => ({
        by: seat,
        on: 'OP',
        cell: `CELL-S${seed}-${i + 1}`,
        reason: 'OP 결정 대기: 스코프 확정 필요',
        at: new Date(nowMs - ages[i]! * MINUTE_MS).toISOString(),
      }));
      // Inject 2 duplicate block events to prove duplicate events do not inflate count or duplicate cards
      const blocksWithDupes = [...blocks, blocks[0]!, blocks[4]!];

      // (1) 상황판 (fed-observe snapshot)
      const fed = buildFedSnapshot(baseFedSources(now, { blocks: blocksWithDupes }));
      expect(fed.stuckHands?.total).toBe(5);
      expect(fed.stuckHands?.duplicatesDropped).toBe(2);
      expect(fed.stuckHands?.maxWaitMin).toBe(maxWait);
      expect(fed.stuckHands?.byOwner[0]?.owner).toBe('OP');
      expect(fed.stuckHands?.byOwner[0]?.count).toBe(5);
      const fedText = formatSnapshot(fed);
      expect(fedText).toContain('막힌 손 5');
      expect(fedText).toContain('대기 주인 OP 5');
      expect(fedText).toContain(`최장 대기 ${maxWait}m`);

      // (2) 처리량 장치 (throughput-controller) + immediate OP decision card
      const tpSnap = baseThroughputSnap(now, {
        blockedHands: blocksWithDupes.map((b, idx) => ({
          seat: b.by,
          waitingOn: b.on,
          ageMin: ages[idx < 5 ? idx : idx === 5 ? 0 : 4]!,
          reason: b.reason,
          cell: b.cell,
        })),
      });
      const verdict = decideThroughput(tpSnap);
      expect(verdict.binding.kind).toBe('hands-frozen');
      expect(verdict.stuckHands?.total).toBe(5);
      expect(verdict.stuckHands?.byOwner[0]?.owner).toBe('OP');
      expect(verdict.stuckHands?.maxWaitMin).toBe(maxWait);
      expect(verdict.lever.actions.length).toBe(1);
      expect(verdict.lever.actions[0]?.do).toBe('stuck-decision-card');
      expect(verdict.lever.actions[0]?.to).toEqual(['OP']);
      expect(verdict.lever.actions[0]?.kind).toBe('request');
      const tpText = renderThroughputBlock(verdict);
      expect(tpText).toContain('막힌 손 5');
      expect(tpText).toContain('대기 주인 OP 5');
      expect(tpText).toContain(`최장 대기 ${maxWait}m`);

      const sentCards: Array<{ to: string; body: string; kind?: string }> = [];
      const sentKeys = new Set<string>();
      const actuators = {
        card: (to: string, body: string, kind?: 'request') => {
          sentCards.push({ to, body, ...(kind ? { kind } : {}) });
          return String(sentCards.length);
        },
        sentKeys: () => sentKeys,
        record: (row: Record<string, unknown>) => {
          if (typeof row.key === 'string') sentKeys.add(row.key);
        },
      };
      const did1 = await executeThroughput(verdict, actuators, 'live');
      const did2 = await executeThroughput(verdict, actuators, 'live');
      expect(did1.map(d => d.status)).toEqual(['did']);
      expect(did2.map(d => d.status)).toEqual(['skip']);
      expect(sentCards.length).toBe(1);
      expect(sentCards[0]?.to).toBe('OP');
      expect(sentCards[0]?.kind).toBe('request');

      // (3) Real MsgStore + COS door: immediate (<10m) OP decision card emitted, 0 escalations (<30m), NOT folded into digest
      const store = new MsgStore(join(makeTmp(`stuck-e4-s${seed}-`), 'messages.db'));
      try {
        const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats }] });
        const summary = summarizeStuckHands({ blocks: blocksWithDupes, nowMs });
        const res1 = evaluateStuckDecisionAndEscalation({ summary, store, ladder, policy: POLICY, nowMs });
        expect(res1.decisionCards.length).toBe(1);
        expect(res1.escalations.length).toBe(0);
        expect(res1.decisionCards[0]?.to).toBe('OP');
        expect(res1.decisionCards[0]?.count).toBe(5);
        expect(res1.decisionCards[0]?.maxWaitMin).toBe(maxWait);
        expect(res1.decisionCards[0]?.deduped).toBe(false);
        expect(res1.decisionCards[0]?.routerVerdict).toBe('wake-now');
        expect(res1.decisionCards[0]?.digestFolded).toBe(false);
        expect(res1.decisionCards[0]?.voiceCapBypassed).toBe(true);

        // Repeat with duplicate events → deduped (0 extra messages)
        const res2 = evaluateStuckDecisionAndEscalation({ summary, store, ladder, policy: POLICY, nowMs });
        expect(res2.decisionCards.length).toBe(1);
        expect(res2.decisionCards[0]?.deduped).toBe(true);
        expect(res2.decisionCards[0]?.msgId).toBe(res1.decisionCards[0]?.msgId);
      } finally {
        store.close();
      }
    });

    test(`seed ${seed} · supply 0 is NEVER misread as on-target; unmeasured vs normal distinguished`, () => {
      const now = new Date(Date.parse('2026-12-01T07:00:00.000Z') + seed * HOUR_MS);
      // Normal: readyCells=20, targets met → on-target
      const normal = decideThroughput(baseThroughputSnap(now, { readyCells: 20 }));
      expect(normal.binding.kind).toBe('on-target');

      // Supply 0: readyCells=0 EVEN when lands & greens exceed target and free hands=0 → MUST be ready-drought
      const supplyZero = decideThroughput(baseThroughputSnap(now, { readyCells: 0, landsLastHour: 15, greensLastHour: 15 }));
      expect(supplyZero.binding.kind).toBe('ready-drought');
      expect(supplyZero.binding.signal).toContain('공급 0');

      // Unmeasured: readyCells=null → recorded in unmeasured, NOT treated as supply 0
      const unmeasured = decideThroughput(baseThroughputSnap(now, { readyCells: null, landsLastHour: null, greensLastHour: null }));
      expect(unmeasured.binding.kind).toBe('on-target');
      expect(unmeasured.unmeasured).toContain('ready-cells');
    });

    test(`seed ${seed} · els separates idle vs blocked; remote panel failures report unknown + reason`, async () => {
      const now = new Date(Date.parse('2026-12-01T08:00:00.000Z') + seed * HOUR_MS);
      const nowMs = now.getTime();
      const idlePane = classifyElsPaneState({ seat: `SIM-IDLE-${seed}`, status: { state: 'IDLE', since: nowMs - 5 * MINUTE_MS } }, nowMs);
      const blockedPane = classifyElsPaneState({
        seat: `SIM-BLK-${seed}`,
        status: { state: 'BLOCKED', reason: 'HUMAN_DECISION', detail: 'OP 대기', since: nowMs - 8 * MINUTE_MS },
        waitingOn: 'OP',
      }, nowMs);
      const missingPane = classifyElsPaneState({ seat: `SIM-MISS-${seed}` }, nowMs);
      expect(idlePane.state).toBe('idle');
      expect(blockedPane.state).toBe('blocked');
      expect(blockedPane.waitingOn).toBe('OP');
      expect(blockedPane.ageMin).toBe(8);
      expect(missingPane.state).toBe('unknown');
      expect(missingPane.unknownReason).toBe('missing-els-status');

      const probe: RemotePanelProbe = (host) => {
        if (host === 'sim-host-a') {
          return {
            ok: true,
            panes: [
              { seat: `SIM-REM-IDLE-${seed}`, status: { state: 'IDLE', since: nowMs - 4 * MINUTE_MS } },
              { seat: `SIM-REM-BLK-${seed}`, status: { state: 'WAITING_APPROVAL', reason: 'APPROVAL_PENDING', since: nowMs - 7 * MINUTE_MS }, waitingOn: 'OP' },
            ],
          };
        }
        return { ok: false, error: 'ssh-unreachable: connection refused' };
      };
      const queried = await queryRemotePanels(
        [
          { host: 'sim-host-a', expectedSeats: [`SIM-REM-IDLE-${seed}`, `SIM-REM-BLK-${seed}`] },
          { host: 'sim-host-b', expectedSeats: [`SIM-REM-DOWN-${seed}`] },
        ],
        probe,
        nowMs,
      );
      expect(queried.panes.filter(p => p.state === 'idle').map(p => p.seat)).toEqual([`SIM-REM-IDLE-${seed}`]);
      expect(queried.panes.filter(p => p.state === 'blocked').map(p => p.seat)).toEqual([`SIM-REM-BLK-${seed}`]);
      const down = queried.panes.find(p => p.seat === `SIM-REM-DOWN-${seed}`)!;
      expect(down.state).toBe('unknown');
      expect(down.unknownReason).toBe('ssh-unreachable: connection refused');
      expect(queried.unmeasured).toEqual(['remote-panel(sim-host-b:ssh-unreachable: connection refused)']);

      const fed = buildFedSnapshot(baseFedSources(now, { remotePanes: queried.panes, unmeasured: [...queried.unmeasured] }));
      const text = formatSnapshot(fed);
      expect(text).toContain(`SIM-REM-DOWN-${seed}@sim-host-b=unknown(ssh-unreachable: connection refused)`);
      expect(text).toContain(`SIM-REM-IDLE-${seed}@sim-host-a=idle`);
      expect(text).toContain(`SIM-REM-BLK-${seed}@sim-host-a=blocked(on OP)`);
    });

    test(`seed ${seed} · remote hand codex fuel total exhaustion → GUARDIAN incident (unmeasured · normal · exhausted · duplicate · resolved)`, () => {
      const now = new Date(Date.parse('2026-12-01T09:00:00.000Z') + seed * HOUR_MS);
      const nowMs = now.getTime();
      const stateRoot = makeTmp(`stuck-fuel-s${seed}-`);
      const { io, notices } = makeIncidentIo(stateRoot);
      const remoteHands = [
        { seat: `SIM-REM-C1-${seed}`, host: 'sim-host-a', provider: 'codex' },
        { seat: `SIM-REM-C2-${seed}`, host: 'sim-host-b', provider: 'codex' },
      ];

      // (1) Unmeasured (snapshot null) → no false incident
      const unm = syncRemoteCodexFuelExhaustedIncident({ usage: null, remoteHands, io, now });
      expect(unm.status).toBe('unmeasured');
      expect(unm.incidentOutcome).toBe('none');
      expect(readCases(stateRoot, INCIDENT_POLICY.domain).length).toBe(0);

      // (2) Normal (one codex account usable) → no incident
      const norm = syncRemoteCodexFuelExhaustedIncident({
        usage: {
          ts: nowMs - MINUTE_MS,
          accounts: [
            { provider: 'codex', account: 'acct-1', usedPercent: 45, status: 'ok' },
            { provider: 'codex', account: 'acct-2', usedPercent: 100, status: 'ok' },
          ],
        },
        remoteHands,
        io,
        now,
      });
      expect(norm.status).toBe('normal');
      expect(norm.incidentOutcome).toBe('none');

      // (3) All codex accounts exhausted → opens ONE GUARDIAN incident
      const drySnap = {
        ts: nowMs - MINUTE_MS,
        accounts: [
          { provider: 'codex', account: 'acct-1', usedPercent: 100, status: 'ok' as const },
          { provider: 'codex', account: 'acct-2', usedPercent: 100, status: 'ok' as const },
        ],
      };
      const ex1 = syncRemoteCodexFuelExhaustedIncident({ usage: drySnap, remoteHands, io, now });
      expect(ex1.status).toBe('exhausted');
      expect(ex1.owner).toBe('GUARDIAN');
      expect(ex1.incidentKey).toBe(REMOTE_CODEX_FUEL_INCIDENT_KEY);
      expect(ex1.incidentOutcome).toBe('opened');
      expect(notices.some(n => n.to === 'GUARDIAN' && n.key === REMOTE_CODEX_FUEL_INCIDENT_KEY)).toBe(true);

      // (4) Duplicate exhaustion observation → merges idempotently (open incident count stays 1)
      const ex2 = syncRemoteCodexFuelExhaustedIncident({
        usage: drySnap,
        remoteHands,
        io,
        now: new Date(nowMs + 2 * MINUTE_MS),
      });
      expect(ex2.status).toBe('exhausted');
      expect(ex2.incidentOutcome).toBe('merged');
      const openCases = readCases(stateRoot, INCIDENT_POLICY.domain).filter(c => c.id === REMOTE_CODEX_FUEL_INCIDENT_KEY && c.state !== 'resolved');
      expect(openCases.length).toBe(1);
      expect(openCases[0]?.owner).toBe('GUARDIAN');

      // (5) Recovery (codex account usable again) → resolves incident cleanly
      const rec = syncRemoteCodexFuelExhaustedIncident({
        usage: {
          ts: nowMs + 5 * MINUTE_MS,
          accounts: [
            { provider: 'codex', account: 'acct-1', usedPercent: 15, status: 'ok' },
            { provider: 'codex', account: 'acct-2', usedPercent: 100, status: 'ok' },
          ],
        },
        remoteHands,
        io,
        now: new Date(nowMs + 5 * MINUTE_MS),
      });
      expect(rec.status).toBe('normal');
      expect(rec.incidentOutcome).toBe('resolved');
      const remainingOpen = readCases(stateRoot, INCIDENT_POLICY.domain).filter(c => c.id === REMOTE_CODEX_FUEL_INCIDENT_KEY && c.state !== 'resolved');
      expect(remainingOpen.length).toBe(0);
    });

    test(`seed ${seed} · 30m unanswered escalation climbs ladder (TC→OP, OP→CLAUDE-OP/CEO) without digest folding or voice-cap drop`, () => {
      const now = new Date(Date.parse('2026-12-01T10:00:00.000Z') + seed * HOUR_MS);
      const nowMs = now.getTime();
      const seatsTc = [1, 2, 3].map(i => `SIM-TC-H-${seed}-${i}`);
      const seatsOp = [1, 2, 3].map(i => `SIM-OP-H-${seed}-${i}`);
      const ladder = buildFederationLadder({ hq: 'OP', spaces: [{ coordinator: 'TC', seats: seatsTc }] });
      const store = new MsgStore(join(makeTmp(`stuck-esc-s${seed}-`), 'messages.db'));
      try {
        // At 8 min: owner decision card sent to TC, NO 30m escalation yet
        const earlySummary = summarizeStuckHands({
          blocks: seatsTc.map(s => ({ by: s, on: 'TC', cell: `CELL-${s}`, reason: 'TC 승인 대기', at: new Date(nowMs - 8 * MINUTE_MS).toISOString() })),
          nowMs,
        });
        const early = evaluateStuckDecisionAndEscalation({ summary: earlySummary, store, ladder, policy: POLICY, nowMs });
        expect(early.decisionCards.length).toBe(1);
        expect(early.decisionCards[0]?.to).toBe('TC');
        expect(early.escalations.length).toBe(0);

        // At 31 min unanswered: TC escalates to OP; OP escalates to CLAUDE-OP (CEO copy) — neither folded into digest
        const lateSummary = summarizeStuckHands({
          blocks: [
            ...seatsTc.map(s => ({ by: s, on: 'TC', cell: `CELL-${s}`, reason: 'TC 무응답 31m', at: new Date(nowMs - 31 * MINUTE_MS).toISOString() })),
            ...seatsOp.map(s => ({ by: s, on: 'OP', cell: `CELL-${s}`, reason: 'OP 무응답 31m', at: new Date(nowMs - 31 * MINUTE_MS).toISOString() })),
          ],
          nowMs,
        });
        const late = evaluateStuckDecisionAndEscalation({ summary: lateSummary, store, ladder, policy: POLICY, nowMs });
        expect(late.escalations.map(e => e.to).sort()).toEqual(['CLAUDE-OP', 'OP']);
        for (const esc of late.escalations) {
          expect(esc.routerVerdict).toBe('wake-now');
          expect(esc.digestFolded).toBe(false);
          expect(esc.voiceCapBypassed).toBe(true);
        }
      } finally {
        store.close();
      }
    });
  }
});
