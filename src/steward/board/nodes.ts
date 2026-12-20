import { liveStewardCaps } from '../live-caps.js';
/**
 * BOARD-STEWARD command node (graphs/triggers/board-steward.yaml · `cmd:board-steward-tick`). Live wiring of the pure
 * tick (tick.ts): checklist ledger · els panes · federation ladder · op-pulse state · priority-order ledger · gh release.
 * Every probe fails open (an unreadable source = an empty/neutral value, never a wrong owner change).
 * Stage `live` = effects; anything else = shadow (files under {stateRoot}/loops/shadow/board-steward only).
 * Prints one JSON line `{ outcome, ... }` and appends the window goal line to {stateRoot}/loops/board-steward.jsonl.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { opMailAllowed } from '../../kit/mail-door/op-inbound-budget.js';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { appendOnce, loadFederationLadder, spawnHandDecision } from '../../msg/hand-raise-ladder.js';
import { broadcastHolds, escalationStep, unackedBySeat, unackedLine } from '../../msg/hand-escalation-step.js';
import { defaultMsgStorePath, openMsgStore } from '../../msg/msg-store.js';
import { readHolds as readHoldLedger, unregisteredCards } from '../../hold-ledger/hold-ledger.js';
import { listChecklist, swapOwnerIf } from '../../release-loop/checklist.js';
import { activeBoardVersion } from '../../ops-dashboard/current-version.js';
import { PULSE_PHASES, pulsePaths, readPulseState, writePulseState, type PulsePhase } from '../../loops/op-pulse.js';
import { cellBlocksPath, openBlocks, readCellBlockRows } from '../space/cell-block.js';
import { liveSources, parsePanes } from '../space/sources.js';
import { priorityOrderPath, readPriorityOrder } from '../space/work-next-cli.js';
import { getUserConfig } from '../../user-config/reader.js';
import { livePullRequiresDoneWhen } from '../../seat/seat-assign-wip1.js';
import { BOARD_ACTOR, boardTick, type BoardDeps } from './tick.js';
import { parsePaneSeatStatus } from '../../els/seat-status.js';
import { loadOrgMap } from '../../org/org-map.js';
import { readHandStuckPolicy, type HandBlockIn, type HandStuckPolicy } from '../../kit/hand-stuck/index.js';
import { sweepDecisionOrders } from '../../kit/hand-stuck/orders.js';
import { sweepStandingDecisions } from '../../kit/hand-stuck/live.js';
import type { BoardCellIn, HandIn } from './model.js';

const safe = <T>(fn: () => T, fallback: T): T => { try { return fn(); } catch { return fallback; } };

export function nextPatch(v: string): string {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v);
  return m ? `${m[1]}.${m[2]}.${Number(m[3]) + 1}` : v;
}

/** `loops.boardSteward.owner` (default OP). */
export function boardOwner(): string {
  const raw = safe(() => (getUserConfig() as { loops?: { boardSteward?: { owner?: unknown } } }).loops?.boardSteward?.owner, undefined);
  return typeof raw === 'string' && raw.trim() ? raw.trim().toUpperCase() : 'OP';
}

export function liveBoardDeps(input: { live: boolean; stateRoot: string; seatState: string; dir: string; now?: Date }): BoardDeps {
  const now = input.now ?? new Date();
  const root = effectiveInstanceRoot();
  const ladder = safe(() => loadFederationLadder(), null);
  const scopeOf = (s: string): string => (ladder ? ladder.parentOf(s) : 'OP').toUpperCase();
  const pulseState = pulsePaths(input.seatState, input.stateRoot, now.toISOString().slice(0, 10)).state;
  return {
    dir: input.dir, live: input.live, now: () => now,
    version: () => safe(() => activeBoardVersion().replace(/-dev.*$/, ''), '0.0.0'),
    nextVersion: nextPatch,
    phase: () => { const p = safe(() => readPulseState(pulseState).lastPhase, null); return p && PULSE_PHASES.includes(p) ? p : 'build'; },
    cells: (v) => safe(() => listChecklist(v).items as unknown as BoardCellIn[], [] as BoardCellIn[]),
    hands: () => safe(() => {
      const src = liveSources(undefined, now.getTime());
      const raw = src.panes();
      // SUPPLY-SIGNAL-TO-BRD — the seat status code of each pane (BLOCKED reason ⊕ detail), the same reading els marks use.
      const status = new Map<string, { state: string; reason?: string; detail?: string }>();
      for (const p of ((raw as { panes?: unknown[] })?.panes ?? []) as Array<{ seat?: unknown; status?: unknown }>) {
        const st = typeof p.seat === 'string' ? parsePaneSeatStatus(p.status) : undefined;
        if (st && typeof p.seat === 'string' && !status.has(p.seat.toUpperCase())) status.set(p.seat.toUpperCase(), { state: st.state, ...(st.reason ? { reason: st.reason } : {}), ...(st.detail ? { detail: st.detail } : {}) });
      }
      return parsePanes(raw, now.getTime(), src.sessionActivity)
        .filter((s) => !ladder || ladder.depthOf(s.seat) === 3)
        .map((s): HandIn => ({ seat: s.seat, space: scopeOf(s.seat), idle: s.activity === 'idle', ...(status.get(s.seat) ?? {}) }));
    }, [] as HandIn[]),
    scopeOf,
    isCoordinator: (s) => !!ladder && ladder.depthOf(s) <= 2,
    waitingOn: (() => {
      let blocks: Map<string, { on: string }> | null = null;
      return (c: BoardCellIn) => {
        blocks ??= safe(() => openBlocks(readCellBlockRows(cellBlocksPath(root)), activeBoardVersion()) as Map<string, { on: string }>, new Map());
        return blocks.get(c.id)?.on ?? null;
      };
    })(),
    readOrder: () => readPriorityOrder(root),
    writeOrder: (order) => {
      const path = priorityOrderPath(root); mkdirSync(join(root, 'steward'), { recursive: true });
      writeFileSync(`${path}.tmp`, `${JSON.stringify({ order, at: now.toISOString(), by: 'BOARD' })}\n`); renameSync(`${path}.tmp`, path);
    },
    publishedAt: (v) => safe(() => {
      const r = spawnSync('gh', ['release', 'view', `v${v}`, '--repo', 'ElanvitalAI/elanous', '--json', 'publishedAt,isDraft'], { encoding: 'utf8', timeout: 20_000 });
      if (r.status !== 0) return null;
      const j = JSON.parse(r.stdout) as { publishedAt?: string; isDraft?: boolean };
      return j.publishedAt && !j.isDraft ? j.publishedAt : null;
    }, null),
    resetPhase: (phase: PulsePhase) => safe(() => writePulseState(pulseState, { lastPulseAt: null, lastPhase: phase }), undefined),
    returnCell: (v, id, owner) => safe(() => swapOwnerIf(v, id, { expectedOwner: owner, to: null, actor: BOARD_ACTOR, reason: 'WIP-1: extra cell returned to the board' }).outcome === 'swapped', false),
    owner: () => boardOwner(),
    stuckPolicy: () => safe(() => readHandStuckPolicy(), null as HandStuckPolicy | null),
    supplyTo: (space) => safe(() => loadOrgMap().org.spaces[space]?.leader ?? null, null),
    supplyEvent: (key, to, line) => safe(() => { const st = openMsgStore(defaultMsgStorePath()); try { appendOnce(st, key, () => ({ from: 'ORCHESTRATOR', to, body: line, kind: 'request', intent: 'decision', refs: [key, 'board-steward'] })); } finally { st.close(); } }, undefined),
    requireDoneWhen: livePullRequiresDoneWhen,
    // ADMIN-RESOLVE-NOT-NAG — a board breach is a fact line, not an ask: steward-space r1 assigns free hands and wakes
    // holders on their own cells; to OP it rides the 30-min machine digest (SIGNAL-DIET), never as a decision item.
    // COS-LOOP-V4 PR-3 (op-inbound-budget.yaml ORCHESTRATOR per_day 0): a BOARD notice to OP is state — the board state file ⊕ the
    // digest line are its record, no OP mail (another recipient as before · an unreadable budget table mails as before)
    card: (line, to) => safe(() => { if (!opMailAllowed('ORCHESTRATOR', to)) return; const st = openMsgStore(defaultMsgStorePath()); try { st.append({ from: 'ORCHESTRATOR', to, body: line, kind: 'board-notice', intent: 'info', refs: ['board-steward'] }); } finally { st.close(); } }, undefined),
  };
}

interface Ctx { graphId?: string; runId?: string; input?: { window?: string; stage?: string; shadowDir?: string; vars?: { stateRoot?: string; seatState?: string } } }

export function runBoardNode(ctx: Ctx, candidateCap: number | null = null, cardCap: number | null = null): Record<string, unknown> {
  const input = ctx.input ?? {};
  const stateRoot = input.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot();
  const seatState = input.vars?.seatState ?? join(process.env.HOME ?? '', 'elanous-hq', 'seat-state');
  const live = input.stage === 'live';
  const dir = live ? join(effectiveInstanceRoot(), 'steward', 'board') : (input.shadowDir ?? join(stateRoot, 'loops', 'shadow', 'board-steward'));
  const deps = liveBoardDeps({ live, stateRoot, seatState, dir });
  // One els read for the board and the decision sweep (the hands with their seat status codes).
  const boardHands = safe(() => deps.hands(), [] as HandIn[]);
  const r = boardTick({ ...deps, hands: () => boardHands, candidateCap: () => candidateCap, cardCap: () => cardCap });
  const window = input.window ?? 'manual';
  // FEDERATION MAIL WATCH (CEO 11-26 23:xx) — ✋ escalation past a silent coordinator / OP (live only writes), unacked per
  // seat, coordinator broadcast holds with frozen hands. Fail-open: the board tick result stands either way.
  const mail = safe(() => {
    const ladder = loadFederationLadder();
    const store = openMsgStore(defaultMsgStorePath());
    try {
      const now = Date.now();
      const orders = live ? safe(() => sweepDecisionOrders(store, boardHands, now), null) : null;
      const escalated = escalationStep(store, { ladder, now: () => now, raiseDecision: spawnHandDecision, live,
        log: (event, data) => { try { appendFileSync(join(stateRoot, 'loops', 'fed-mail-watch.jsonl'), `${JSON.stringify({ at: new Date(now).toISOString(), event, ...data })}\n`); } catch { /* fail-open */ } } });
      const unacked = unackedBySeat(store, now);
      const holds = broadcastHolds(store, { ladder, nowMs: now });
      // HOLD-AS-LEDGER-OBJECT (eln OP 00:1x): an unscoped broadcast nobody registered → ONE OP card after 30 min (never «void»).
      const unregistered = safe(() => unregisteredCards(holds, readHoldLedger(stateRoot, new Date(now)), now), [] as ReturnType<typeof unregisteredCards>);
      if (live) for (const c of unregistered) safe(() => appendOnce(store, c.key, () => ({ from: 'HOLD-LEDGER', to: 'OP', kind: 'request', intent: 'decision', refs: [c.key, `hold-msg:${c.msgId}`], body: c.body })), null);
      // STANDING-DECISION-EXPIRY (대표 11-30 17:4x) — lapsed decisions withdrawn (reader ⊕ citing hands) · hands a live decision
      // blocks → one OP line per hour · ≥ review_hands_min → one OP review card (kit/hand-stuck · graphs/policies/hand-stuck.yaml).
      const stuck = safe(() => {
        const policy = readHandStuckPolicy();
        const blockTexts = new Map<string, string[]>();
        for (const b of safe(() => [...openBlocks(readCellBlockRows(cellBlocksPath(effectiveInstanceRoot())), activeBoardVersion()).values()], [] as Array<{ by: string; reason?: string }>))
          if (b.reason) blockTexts.set(b.by.toUpperCase(), [...(blockTexts.get(b.by.toUpperCase()) ?? []), b.reason]);
        const hands: HandBlockIn[] = boardHands.map((h) => ({ seat: h.seat, ...(h.state ? { state: h.state } : {}), ...(h.reason ? { reason: h.reason } : {}), ...(h.detail ? { detail: h.detail } : {}),
          ...(blockTexts.has(h.seat.toUpperCase()) ? { blockTexts: blockTexts.get(h.seat.toUpperCase())! } : {}) }));
        const r = sweepStandingDecisions(store, hands, { nowMs: now, policy, live, isDecider: (seat) => ladder.depthOf(seat) <= policy.decision.deciderDepthMax });
        return { expired: r.expired, blocking: r.line, review: r.review };
      }, { expired: [] as string[], blocking: 'unmeasured', review: [] as string[] });
      return { orders, escalated: escalated.filter(e => e.fresh).map(e => `#${e.msgId} ${e.hop} ${e.waitedMin}m`), unacked: unackedLine(unacked),
        holds: holds.map(h => `${h.frozen.length} hands frozen by ${h.coordinator} #${h.msgId}${h.scoped ? '' : ' (no cells · no expiry)'}`),
        unregisteredHolds: unregistered.map(c => `#${c.msgId}`), stuck };
    } finally { store.close(); }
  }, { orders: null, escalated: [] as string[], unacked: 'unmeasured', holds: [] as string[], unregisteredHolds: [] as string[], stuck: { expired: [] as string[], blocking: 'unmeasured', review: [] as string[] } });
  const ledger = join(stateRoot, 'loops', 'board-steward.jsonl'); mkdirSync(join(stateRoot, 'loops'), { recursive: true });
  appendFileSync(ledger, `${JSON.stringify({ goal: 'met', window, live, digest: r.digest, mail })}\n`);
  return { outcome: r.outcome, owner: r.owner, live, digest: r.digest, cards: r.cards.length, needsSpec: r.needsSpec.length, returned: r.returned.length, leaderFlag: r.leaderFlag, cut: r.cut?.counts ?? null, opened: r.opened?.version ?? null,
    supply: r.supply ? { starved: r.supply.starved, ready: r.supply.ready, fire: r.supply.fire, reasons: r.supply.reasonsLine, event: r.supply.event?.key ?? null } : null, mail };
}

if (import.meta.main) {
  try {
    const path = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Ctx : {};
    const caps = await liveStewardCaps();
    console.log(JSON.stringify(runBoardNode(ctx, caps?.candidates ?? null, caps?.boardCards ?? null)));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
