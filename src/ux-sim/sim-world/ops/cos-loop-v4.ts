// COS-LOOP-V4 — COS loop v4 done-when: 2000+ msgs/day, <=100 OP direct, wakes <=6/h, loss 0, bypass on tick stop, RUN-DOCTOR receipts.
// Drives the real code paths (MsgStore + cosDoor + opInboundBudget, createMailQueueBody, cosTick, stewardMailShadowTick,
// stalledLoopAgents, and run-doctor createBody + liveIncidentIo) inside ctx.universeRoot against independent literals.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readCases } from '../../../kit/case-ledger/index.js';
import { opInbound } from '../../../kit/decision-routing/op-inbound.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { stalledLoopAgents } from '../../../kit/loop-threads/index.js';
import { readCosDoorPolicy } from '../../../kit/mail-door/cos-door.js';
import { exceptionOwner, readOpInboundBudget } from '../../../kit/mail-door/op-inbound-budget.js';
import { stewardMailShadowTick } from '../../../kit/mail-route/steward-mail-shadow.js';
import { rowId } from '../../../kit/op-phase/index.js';
import { appendRow, cosTick, jobFile } from '../../../kit/op-phase/live.js';
import { createBody as createRunDoctorBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createMailQueueBody, liveMailQueueDeps, type MailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { appendOnce, buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { MsgStore, type Message, type MessageEnvelope } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const MIN = 60_000;
const SEC = 1_000;
const REPO = join(import.meta.dir, '../../../..');

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Universe {
  readonly store: MsgStore;
  readonly stateRoot: string;
  readonly T0: number;
  readonly tickUsedSec: number[];
  nowMs: () => number;
  at: (min: number) => void;
  iso: (min: number) => string;
  post: (min: number, m: MessageEnvelope) => Message;
  tickCos: (min: number) => Promise<void>;
  tickShadow: (min: number) => Promise<number>;
  tickRunDoctor: (min: number) => Promise<void>;
  mq: () => {
    kpi: Record<string, unknown>;
    threads: Array<{ id: string; usedSec: number | null; budgetSec: number; lagMin: number | null; done: number; deferred: number; over: number }>;
  };
  handled: () => Record<string, { cls: string; rule: string; at: string; outId?: number }>;
  box: (seat: string, includeAcked?: boolean) => Message[];
  close: () => void;
}

function createUniverse(
  ctx: SimWorldScenarioContext,
  tag: string,
  opts: { ownerPostFails?: (to: string) => boolean } = {},
): Universe {
  const root = join(ctx.universeRoot, `cos-loop-v4-${tag}`);
  const stateRoot = join(root, 'state');
  const storePath = join(root, 'msg', 'messages.db');
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(join(root, 'msg'), { recursive: true });

  const card = loadCard('steward-mail');
  const doorPolicy = readCosDoorPolicy();
  if (!doorPolicy) throw new Error('graphs/policies/cos-door.yaml unreadable');
  const budget = readOpInboundBudget();

  const T0 = Date.parse('2026-12-04T00:00:00.000Z');
  let simNow = T0;
  let lastTickMs: number | null = null;
  let simClockMs = simNow;

  const store = new MsgStore(storePath, {
    now: () => new Date(simNow),
    cosDoor: {
      policy: doorPolicy,
      stewardAgeMs: (nowMs: number) => (lastTickMs === null ? null : nowMs - lastTickMs),
      ...(budget ? { budget } : {}),
    },
  });

  const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'HAND-40', 'HAND-41'] }] });
  const live = liveMailQueueDeps(
    { stateRoot, card },
    { storePath, ladder, writerPorts: { worktreeOf: () => null, uncommitted: () => [], openPrs: () => [], recentCommits: () => [] } },
  );

  const deps: MailQueueDeps = {
    ...live,
    clock: () => simClockMs,
    wait: (ms: number) => new Promise<void>((res) => { setTimeout(() => { simClockMs += ms; res(); }, 0); }),
    jev: async () => { simClockMs += SEC; return { word: 'decision', p: 0.9 }; },
    stewardTick: async () => { simClockMs += SEC; return 'shadow ok (sim)'; },
    recommend: async () => null,
    depth: (recipient) => store.unreadCount(recipient),
    alreadyDelegated: (ids, now) => {
      if (!ids.length) return new Set<number>();
      const want = new Set(ids);
      const rows = store.db.query(`SELECT refs_json FROM msg_messages WHERE sender IN ('COS', 'STEWARD-MAIL') AND refs_json LIKE '%"steward-mail:delegate"%' AND created_at >= ?`)
        .all(new Date(now.getTime() - 48 * 3_600_000).toISOString()) as Array<{ refs_json: string | null }>;
      const out = new Set<number>();
      for (const r of rows) {
        try { for (const ref of JSON.parse(r.refs_json ?? '[]') as string[]) if (ref.startsWith('msg:')) { const n = Number(ref.slice(4)); if (want.has(n)) out.add(n); } } catch { /* ignore */ }
      }
      return out;
    },
    inbound: (recipient, now) => {
      const start = now.getTime() - 24 * 3_600_000;
      const to = recipient.trim().toUpperCase();
      const rows = store.db.query('SELECT id, sender, created_at, crown_directive, from_kind FROM msg_messages WHERE recipient = ? AND created_at >= ? AND created_at <= ?')
        .all(to, new Date(start).toISOString(), now.toISOString()) as Array<{ id: number; sender: string; created_at: string; crown_directive: string | null; from_kind: string | null }>;
      return opInbound(rows.map((r) => ({ id: r.id, from: r.sender, to, createdAt: r.created_at, crownDirective: r.crown_directive || undefined, origin: r.from_kind ? { kind: r.from_kind } : null })), now.getTime(), start, to);
    },
    sentCount: (senders, to, sinceMs) => (store.db.query(`SELECT COUNT(*) AS n FROM msg_messages WHERE recipient = ? AND sender IN (${senders.map(() => '?').join(',')}) AND created_at >= ?`)
      .get(to.trim().toUpperCase(), ...senders.map((s) => s.trim().toUpperCase()), new Date(sinceMs).toISOString()) as { n: number }).n,
    post: (m) => {
      if (m.refs.includes('steward-mail:delegate') && opts.ownerPostFails?.(m.to)) return null;
      return store.appendWithProvenance(
        { from: m.from, to: m.to, kind: m.kind, intent: m.intent as 'info', refs: m.refs, body: m.body, ...(m.deadlineAt ? { deadlineAt: m.deadlineAt } : {}) },
        m.key,
      ).id;
    },
  };

  const mailIo = liveIncidentIo(stateRoot, (key, to, body, meta) => {
    const r = postIncidentMail(store, { from: 'INCIDENT', key, to, body, ...(meta ? { meta } : {}) });
    return r.fresh ? r.id : null;
  });

  const cosPorts: AgentPorts = {
    memory: fileAgentMemory(stateRoot, 'steward-mail', card.supervisor),
    post: (key, to, body, kind = 'request') => {
      const w = appendOnce(store, key, () => ({ from: card.address, to, body, kind, intent: kind === 'info' ? 'info' : 'request', refs: [key.slice(0, 200)] }));
      return w.fresh ? w.mail.id : null;
    },
    beat: () => {},
    ...(mailIo ? { incidents: mailIo } : {}),
  };

  const cosBody = createMailQueueBody({ stateRoot, card }, deps);
  const rdCard = loadCard('run-doctor');
  const rdDeps: RunDoctorDeps = {
    redGates: () => [],
    greens: () => new Map(),
    failedRuns: () => [],
    hosts: () => [],
    inflight: () => false,
    diagnoses: () => [],
    writeDiagnosis: () => {},
    recordRunVisit: () => {},
    retries: () => [],
    retry: () => ({ ok: false, line: 'sim' }),
    recordRetry: () => {},
    loopStalls: (now) => stalledLoopAgents(stateRoot, join(REPO, 'graphs', 'loop-agents'), now.getTime()),
  };
  const rdBody = createRunDoctorBody({ stateRoot, card: rdCard }, rdDeps);
  const rdPorts: AgentPorts = {
    memory: fileAgentMemory(stateRoot, rdCard.id, rdCard.supervisor),
    post: (key, to, body, kind = 'request') => {
      const w = appendOnce(store, key, () => ({ from: rdCard.address, to, body, kind, intent: 'request', refs: [key.slice(0, 200)] }));
      return w.fresh ? w.mail.id : null;
    },
    beat: () => {},
    ...(mailIo ? { incidents: mailIo } : {}),
  };

  const tickUsedSec: number[] = [];
  const at = (min: number) => { simNow = T0 + min * MIN; };
  const iso = (min: number) => new Date(T0 + min * MIN).toISOString();

  const tickCos = async (min: number) => {
    at(min);
    simClockMs = simNow;
    const start = simClockMs;
    await supervisorTick(card, cosBody, cosPorts, new Date(simNow));
    lastTickMs = simNow;
    tickUsedSec.push((simClockMs - start) / SEC);
  };

  const tickShadow = async (min: number): Promise<number> => {
    at(min);
    const kpiFile = join(agentHome(stateRoot, card.id), 'steward-mail.json');
    const reports = await stewardMailShadowTick({
      db: store.db,
      stateRoot,
      now: () => new Date(simNow),
      decide: null,
      emit: () => {},
      kpiFile,
    });
    return reports.OP?.wouldWakesPerHour ?? 0;
  };

  const tickRunDoctor = async (min: number) => {
    at(min);
    await supervisorTick(rdCard, rdBody, rdPorts, new Date(simNow));
  };

  const box = (seat: string, includeAcked = true): Message[] => {
    const out: Message[] = [];
    for (let after = 0; ;) {
      const page = store.list(seat, after, 1000, { includeAcked });
      out.push(...page);
      if (page.length < 1000) return out;
      after = page.at(-1)!.id;
    }
  };

  return {
    store,
    stateRoot,
    T0,
    tickUsedSec,
    nowMs: () => simNow,
    at,
    iso,
    post: (min, m) => { at(min); return store.post(m, { dedupe: false }); },
    tickCos,
    tickShadow,
    tickRunDoctor,
    mq: () => JSON.parse(readFileSync(join(agentHome(stateRoot, card.id), 'mail-queue.json'), 'utf8')),
    handled: () => {
      const p = join(agentHome(stateRoot, card.id), 'mail-queue-state.json');
      if (!existsSync(p)) return {};
      return (JSON.parse(readFileSync(p, 'utf8')) as { handled?: Record<string, { cls: string; rule: string; at: string; outId?: number }> }).handled ?? {};
    },
    box,
    close: () => { store.close(); },
  };
}

interface PostedRecord {
  readonly id: number;
  readonly to: string;
  readonly expectedTo: string;
  readonly body: string;
  readonly kind: 'status' | 'owner' | 'decision' | 'p0' | 'crown';
  readonly burst: boolean;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LOOP-V4-WAVE2-GUARDIAN-STALL',
    title: 'GUARDIAN pulse stops → RUN-DOCTOR opens one incident',
    async run(ctx) {
      const w = createUniverse(ctx, `guardian-stall-${ctx.seed}`);
      try {
        const home = agentHome(w.stateRoot, 'guardian');
        const start = ctx.seed;
        const incident = () => readCases(w.stateRoot, 'incident')
          .filter(c => c.id === 'loop-stalled:guardian')
          .map(c => c.owner);
        await w.tickRunDoctor(start);
        const beforeDeployment = incident();
        mkdirSync(home, { recursive: true });
        writeFileSync(join(home, 'last-pulse.json'), JSON.stringify({ at: w.iso(start) }));
        await w.tickRunDoctor(start + 9);
        const fresh = incident();
        await w.tickRunDoctor(start + 10);
        const stale = incident();
        await w.tickRunDoctor(start + 11);
        const repeated = incident();
        const actual = [beforeDeployment, fresh, stale, repeated];
        ctx.recorder.event('guardian-stall', { actual });
        return JSON.stringify(actual) === '[[],[],["RUN-DOCTOR"],["RUN-DOCTOR"]]'
          ? { ok: true }
          : { ok: false, reason: 'Unexpected GUARDIAN stall incident owners', diff: JSON.stringify(actual) };
      } finally {
        w.close();
      }
    },
  },

  {
    id: 'COS-LOOP-V4',
    title: 'COS loop v4 done-when: 2000+ msgs/day, <=100 OP direct, wakes <=6/h, loss 0, bypass on tick stop, RUN-DOCTOR receipts',
    async run(ctx): Promise<SimWorldScenarioOutcome> {
      const checks: Array<{ name: string; ok: boolean; reason: string; detail: unknown }> = [];
      const recordCheck = (name: string, ok: boolean, reason: string, detail: unknown) => {
        checks.push({ name, ok, reason, detail });
        ctx.recorder.event('check', { name, ok, reason, detail });
      };

      // ── Phase A: 24h simulation (2,200+ messages/day + concurrent bursts + hourly calibration + shadow wake KPI) ──
      const day = createUniverse(ctx, `day-${ctx.seed}`);
      try {
        const r = rng(ctx.seed);
        await day.tickCos(-1);

        const pendingJobs = new Map<string, number>();
        const calDeps = {
          spawnJob: (key: string) => { pendingJobs.set(key, day.nowMs() + 20 * MIN); },
          mail: () => 1,
          escalate: () => 'crown card (sim)',
        };
        const finishJobs = () => {
          for (const [key, doneAt] of pendingJobs) {
            if (doneAt > day.nowMs()) continue;
            const at = new Date(doneAt).toISOString();
            const row = { v: 1, id: rowId('calibration', at, key.slice(0, 6)), type: 'calibration', at, by: 'COS', why: 'sim dry-run', decision: 'recommended', phase: 'NORMAL', plans: [], best: null, diff: {} };
            mkdirSync(join(day.stateRoot, 'op-phase', 'jobs'), { recursive: true });
            writeFileSync(jobFile(day.stateRoot, key), JSON.stringify({ row, table: 'sim' }));
            appendRow(day.stateRoot, { v: 1, id: rowId('job', at, key.slice(0, 6)), type: 'job', at, by: 'COS', why: 'sim', kind: 'phase-dryrun', launchKey: key, state: 'done' } as never);
            pendingJobs.delete(key);
          }
        };

        const OWNER_REFS = [
          ['claim-for-failed:HAND-40'],
          ['incident:pregate-stuck:41001'],
          ['voice-folded:llm:401'],
          ['decision-kind:judge'],
          ['loop-exception:land-graph'],
        ];
        const posted: PostedRecord[] = [];

        const sendMsg = (min: number, m: MessageEnvelope, kind: PostedRecord['kind'], burst: boolean) => {
          const own = exceptionOwner(m.from, m.to);
          const target = own.kind ? own.to : m.to;
          const saved = day.post(min, { ...m, to: target });
          posted.push({ id: saved.id, to: saved.to, expectedTo: target, body: m.body, kind, burst });
        };

        // Build >= 2,200 messages over 24 hours matching DAY_MIX proportions + 3 concurrent sending bursts (hours 4, 12, 20)
        const queue: Array<{ min: number; m: MessageEnvelope; kind: PostedRecord['kind']; burst: boolean }> = [];
        for (let h = 0; h < 24; h += 1) {
          for (let i = 0; i < 90; i += 1) {
            const min = h * 60 + Math.floor((i / 90) * 58);
            const x = r();
            if (x < 0.76) {
              const from = x < 0.38 ? 'LAND-GRAPH' : 'SUPERVISOR-JOURNAL';
              queue.push({ min, m: { from, to: 'OP', kind: 'info', intent: 'info', body: `h${h}-status-${i}` }, kind: 'status', burst: false });
            } else if (x < 0.975) {
              const from = x < 0.87 ? 'RLA' : 'GUARDIAN';
              const refs = OWNER_REFS[Math.floor(r() * OWNER_REFS.length)]!;
              queue.push({ min, m: { from, to: 'OP', kind: 'request', intent: 'decision', refs, body: `h${h}-owner-${i}` }, kind: 'owner', burst: false });
            } else {
              queue.push({ min, m: { from: 'HAND-40', to: 'OP', kind: 'request', intent: 'decision', body: `h${h}-decision-${i}` }, kind: 'decision', burst: false });
            }
          }
          // Rare P0 alerts (8/day) + crown originals (8/day)
          if (h % 3 === 0) {
            queue.push({ min: h * 60 + 12, m: { from: 'HAND-41', to: 'OP', kind: 'alert', priority: 1, body: `h${h}-p0` }, kind: 'p0', burst: false });
          }
          if (h % 3 === 1) {
            queue.push({
              min: h * 60 + 25,
              m: { from: 'CLAUDE-OP', to: 'OP', kind: 'request', intent: 'request', crownDirective: `CD-${ctx.seed}-${h}`, body: `crown-original-${ctx.seed}-${h}` },
              kind: 'crown',
              burst: false,
            });
          }
        }
        // Concurrent sending bursts: 3 bursts × 40 simultaneous messages at exact same minute
        for (const burstMin of [4 * 60 + 22, 12 * 60 + 32, 20 * 60 + 42]) {
          for (let b = 0; b < 40; b += 1) {
            const kind = b % 5 === 0 ? 'owner' : 'status';
            const m: MessageEnvelope = kind === 'owner'
              ? { from: 'HAND-40', to: 'OP', kind: 'request', intent: 'decision', refs: OWNER_REFS[b % OWNER_REFS.length]!, body: `burst-${burstMin}-owner-${b}` }
              : { from: 'BRD', to: 'OP', kind: 'info', intent: 'info', body: `burst-${burstMin}-info-${b}` };
            queue.push({ min: burstMin, m, kind, burst: true });
          }
        }
        queue.sort((a, b) => a.min - b.min);

        let qi = 0;
        let peakWakesPerHour = 0;
        let maxClassifyLag = 0;
        let maxDelegateLag = 0;
        let maxCalibrateLag = 0;
        for (let t = 0; t < 24 * 60; t += 10) {
          while (qi < queue.length && queue[qi]!.min < t + 10) {
            const item = queue[qi]!;
            sendMsg(item.min, item.m, item.kind, item.burst);
            qi += 1;
          }
          day.at(t + 8);
          finishJobs();
          cosTick(day.stateRoot, new Date(day.nowMs()), calDeps);
          await day.tickCos(t + 9);
          const wakes = await day.tickShadow(t + 9);
          if (t >= 60) peakWakesPerHour = Math.max(peakWakesPerHour, wakes);
          const q = day.mq();
          const lag = (id: string) => q.threads.find((th) => th.id === id)?.lagMin ?? 0;
          maxClassifyLag = Math.max(maxClassifyLag, lag('classify'));
          maxDelegateLag = Math.max(maxDelegateLag, lag('delegate'));
          if (t >= 120) maxCalibrateLag = Math.max(maxCalibrateLag, lag('calibrate'));
        }
        const dayEndWakes = day.mq().kpi.opWakesPerHour;
        for (let extra = 24 * 60 + 9; extra <= 24 * 60 + 129; extra += 10) {
          await day.tickCos(extra);
        }

        const totalSent = queue.length;
        const opBoxAll = day.box('OP').filter((m) => Date.parse(m.createdAt) <= day.T0 + (24 * 60) * MIN);
        const mq = day.mq();
        const hd = day.handled();
        const opAllNow = day.box('OP');
        const opCardRefIds = new Set(
          opAllNow.filter((m) => m.from === 'COS')
            .flatMap((m) => (m.refs ?? []).filter((x) => x.startsWith('msg:')).map((x) => Number(x.slice(4)))),
        );
        const opMailIds = new Set(opAllNow.map((m) => m.id));
        const cosCursor = day.store.getCursor('COS');
        const cosQueuedIds = new Set(day.box('COS', false).filter((m) => m.id > cosCursor).map((m) => m.id));

        let reconciled = 0;
        let burstReconciled = 0;
        let burstTotal = 0;
        for (const rec of posted) {
          if (rec.burst) burstTotal += 1;
          const stored = day.store.getMessage(rec.id);
          const row = hd[String(rec.id)];
          const outMsg = row?.outId !== undefined ? day.store.getMessage(row.outId) : null;
          let ok = false;
          if (stored?.to === 'OP' && stored.body === rec.body) ok = true;
          else if (row?.cls === 'delegate' && outMsg !== null && (outMsg.refs ?? []).includes('steward-mail:delegate')) ok = true;
          else if (row?.cls === 'forward' && outMsg !== null && (outMsg.refs ?? []).includes('steward-mail:ask')) ok = true;
          else if (row && (row.cls === 'close' || row.cls === 'answer' || row.cls === 'pass')) ok = true;
          else if (row && (row.cls === 'fold' || row.cls === 'brief') && (opCardRefIds.has(rec.id) || (row.outId !== undefined && opMailIds.has(row.outId)) || cosQueuedIds.has(rec.id))) ok = true;
          else if (stored && stored.to === rec.expectedTo && stored.to !== 'OP' && stored.to !== 'COS' && stored.body === rec.body) ok = true;
          if (ok) {
            reconciled += 1;
            if (rec.burst) burstReconciled += 1;
          }
        }
        const lossCount = posted.length - reconciled;
        const burstLoss = burstTotal - burstReconciled;

        const threadIds = mq.threads.map((t) => t.id);
        recordCheck(
          'threads-separated',
          threadIds.includes('classify') && threadIds.includes('delegate') && threadIds.includes('calibrate') && Math.max(...day.tickUsedSec) <= 90,
          'COS main tick does not separate classify/delegate/calibrate threads within budget',
          { threadIds, maxTickSec: Math.max(...day.tickUsedSec), threadLagMin: mq.kpi.threadLagMin },
        );

        const opInboundTotalPerDay = typeof mq.kpi.opInboundTotalPerDay === 'number' ? mq.kpi.opInboundTotalPerDay : null;
        recordCheck(
          'day-2000-op-direct-cap',
          totalSent >= 2000 && opBoxAll.length <= 100 && opInboundTotalPerDay !== null && opInboundTotalPerDay <= 100,
          'OP direct messages including bypasses exceed 100/day on 2000+ message day',
          { totalSent, postedToStore: posted.length, opBoxAll: opBoxAll.length, opInboundTotalPerDay },
        );

        const opWakesPerHour = typeof dayEndWakes === 'number' ? dayEndWakes : (typeof mq.kpi.opWakesPerHour === 'number' ? mq.kpi.opWakesPerHour : null);

        recordCheck(
          'concurrent-burst-reconciliation',
          burstTotal >= 120 && burstLoss === 0 && lossCount === 0,
          'Per-message send/classify/delegate/direct reconciliation lost messages during bursts',
          { totalSent, postedToStore: posted.length, reconciled, lossCount, burstTotal, burstReconciled, burstLoss },
        );

        // ── Phase B: Tick stoppage injection → first-class & crown original-content bypass + zero loss + RUN-DOCTOR receipt ──
        const stop = createUniverse(ctx, `stop-${ctx.seed}`);
        try {
          await stop.tickCos(0);
          const crownBody = `crown-verbatim-${ctx.seed}-directive\nline-two-exact`;
          const p0Body = `P0-verbatim-${ctx.seed}-incident`;
          const cardBody = `decision-card-verbatim-${ctx.seed}`;
          const crownId = stop.post(21, { from: 'CLAUDE-OP', to: 'OP', kind: 'request', intent: 'request', crownDirective: `CD-${ctx.seed}`, body: crownBody }).id;
          const p0Id = stop.post(22, { from: 'HAND-41', to: 'OP', kind: 'alert', priority: 1, body: p0Body }).id;
          const cardId = stop.post(23, { from: 'HAND-40', to: 'OP', kind: 'request', intent: 'decision', refs: ['decision-card:sim'], body: cardBody }).id;
          const heldIds = Array.from({ length: 12 }, (_, i) => stop.post(25 + Math.floor(i / 3), { from: 'BRD', to: 'OP', kind: 'info', intent: 'info', body: `held-routine-${i}` }).id);

          const directMatched = [
            stop.store.getMessage(crownId)?.to === 'OP' && stop.store.getMessage(crownId)?.body === crownBody,
            stop.store.getMessage(p0Id)?.to === 'OP' && stop.store.getMessage(p0Id)?.body === p0Body,
            stop.store.getMessage(cardId)?.to === 'OP' && stop.store.getMessage(cardId)?.body === cardBody,
          ].every(Boolean);
          const heldInCos = heldIds.filter((id) => {
            const m = stop.store.getMessage(id);
            return m?.to === 'COS' && (m.refs ?? []).includes('door-tier:held');
          }).length;

          await stop.tickRunDoctor(40);
          const stopIncidents = readCases(stop.stateRoot, 'incident').filter((c) => c.id === 'loop-stalled:steward-mail' && c.owner === 'RUN-DOCTOR');

          // Resume COS and confirm held items drain with zero loss
          await stop.tickCos(41);
          await stop.tickCos(51);
          const hdStop = stop.handled();
          const stopUnresolved = heldIds.filter((id) => !hdStop[String(id)]).length;

          recordCheck(
            'tick-stop-bypass-and-receipt',
            directMatched && heldInCos === heldIds.length && stopUnresolved === 0 && stopIncidents.length >= 1,
            'COS tick stoppage failed first-class/crown original-content bypass or RUN-DOCTOR stall receipt',
            { directMatched, heldInCos, heldExpected: heldIds.length, stopUnresolved, stopIncidents: stopIncidents.map((c) => ({ id: c.id, state: c.state, owner: c.owner })) },
          );
        } finally {
          stop.close();
        }

        // ── Phase C: Thread backlog injection → RUN-DOCTOR incident receipts ──
        const backlog = createUniverse(ctx, `backlog-${ctx.seed}`, { ownerPostFails: (to) => to === 'DSP' });
        try {
          await backlog.tickCos(0);
          appendRow(backlog.stateRoot, { v: 1, id: 'job-hang-sim', type: 'job', at: backlog.iso(0), by: 'COS', why: 'sim', kind: 'phase-dryrun', launchKey: `hang-${ctx.seed}`, state: 'queued' } as never);
          backlog.post(1, { from: 'RLA', to: 'OP', kind: 'request', intent: 'decision', refs: ['claim-for-failed:HAND-40'], body: `backlog-delegate-${ctx.seed}` });
          for (const m of [10, 30, 50, 70, 90, 110, 130]) await backlog.tickCos(m);
          const backlogCases = readCases(backlog.stateRoot, 'incident').filter((c) => c.owner === 'RUN-DOCTOR');
          const hasDelegateReceipt = backlogCases.some((c) => c.id === 'loop-thread-backlog:steward-mail:delegate');
          const hasCalibrateReceipt = backlogCases.some((c) => c.id === 'loop-thread-backlog:steward-mail:calibrate');
          recordCheck(
            'thread-backlog-run-doctor-receipts',
            hasDelegateReceipt && hasCalibrateReceipt,
            'Injected thread backlogs did not write RUN-DOCTOR incident receipts to the test universe',
            { incidentIds: backlogCases.map((c) => ({ id: c.id, owner: c.owner, state: c.state })) },
          );
        } finally {
          backlog.close();
        }

        // ── Phase D: Full KPI surface before OP in ledger (mail-queue.json) ──
        const kpi = mq.kpi;
        const hasThreadLag = Boolean(kpi.threadLagMin && typeof (kpi.threadLagMin as Record<string, unknown>).classify === 'number');
        const hasTotalDirect = typeof kpi.opInboundTotalPerDay === 'number';
        const hasBypassShare = typeof kpi.opInboundBypassShare === 'number';
        const hasWakeFreq = typeof kpi.opWakesPerHour === 'number';
        const hasLossCount = typeof (kpi as Record<string, unknown>).lossCount === 'number';
        const hasOriginalDelivery = typeof (kpi as Record<string, unknown>).originalContentDelivery === 'number'
          || typeof (kpi as Record<string, unknown>).firstClassOriginalDeliveryRate === 'number';

        recordCheck(
          'kpi-surface-before-op',
          hasThreadLag && hasTotalDirect && hasBypassShare && hasWakeFreq && hasLossCount && hasOriginalDelivery,
          'mail-queue KPI ledger before OP omits lossCount and originalContentDelivery metrics',
          {
            keys: Object.keys(kpi),
            hasThreadLag,
            hasTotalDirect,
            hasBypassShare,
            hasWakeFreq,
            hasLossCount,
            hasOriginalDelivery,
          },
        );

        recordCheck(
          'op-wake-frequency',
          opWakesPerHour !== null && opWakesPerHour <= 6 && peakWakesPerHour <= 6,
          'OP wake frequency exceeds 6/hour or is unmeasured',
          { opWakesPerHour, peakWakesPerHour },
        );

        ctx.recorder.event('simkit.metric', {
          totalSent,
          opBoxAll: opBoxAll.length,
          opInboundTotalPerDay: opInboundTotalPerDay ?? -1,
          opInboundBypassShare: typeof kpi.opInboundBypassShare === 'number' ? kpi.opInboundBypassShare : -1,
          opWakesPerHour: opWakesPerHour ?? -1,
          peakWakesPerHour,
          lossCount,
          maxClassifyLag,
          maxDelegateLag,
          maxCalibrateLag,
        });

        const failed = checks.find((c) => !c.ok);
        return failed
          ? { ok: false, reason: failed.reason, diff: `${failed.name}: ${JSON.stringify(failed.detail)}` }
          : { ok: true };
      } finally {
        day.close();
      }
    },
  },
];
