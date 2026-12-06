// MAIL-STALE-EXPIRE — Coordinator 12h+ stale raise and steward-exception triage:
// moved -> 1-line current-status reply + ack, stalled -> 1 steward card + ack,
// crown/crown-directive excluded, 0 deletions, operational TC 12h+ unacked = 0,
// and read-fail / write-fail / concurrent / restart fault safety.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  checklistCellProgress,
  countRemainingStaleUnacked,
  createStaleExpireAgentBody,
  loadMailStaleExpirePolicy,
  sweepCoordinatorStaleMail,
  type ChecklistProgressEvent,
  type StaleExpireSweepReceipt,
} from '../../../kit/mail-route/stale-expire.js';
import type { AgentCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type TickReport } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const HOUR = 3_600_000;
const MIN = 60_000;
const CROWN_GLYPH = '\u{1F451}';
const RAISED_HAND_GLYPH = '\u270B';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function setCreatedAt(store: MsgStore, id: number, iso: string): void {
  store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(iso, id);
}

function makeSweepCard(): AgentCard {
  const base = readGraphBody('silence-watch-agent').card;
  return {
    ...base,
    id: 'mail-stale-expire',
    address: 'MAIL-STALE-EXPIRE',
    name: 'MAIL-STALE-EXPIRE',
    rights: {
      ...base.rights,
      actions: ['expire-stale'],
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIL-STALE-EXPIRE',
    title: 'Coordinator 12h+ stale raise and steward-exception triage: reply+ack moved, 1 card stalled, crown excluded, 0 deletions, and fault/concurrency/restart safety',
    async run(ctx) {
      const startedAt = performance.now();
      const policy = loadMailStaleExpirePolicy();
      const seed = ctx.seed;
      const root = join(ctx.universeRoot, `mail-stale-expire-${ctx.engine}-s${seed}`);
      const dbPath = join(root, 'msg', 'messages.db');
      mkdirSync(join(dbPath, '..'), { recursive: true });
      const store = new MsgStore(dbPath);

      try {
        const t0 = Date.parse('2026-12-01T08:00:00.000Z') + seed * HOUR;
        const movedIds: number[] = [];
        const stalledIds: number[] = [];
        const history: Record<string, readonly ChecklistProgressEvent[]> = {};

        // 15 moved stale (12h..31h) messages in TC inbox
        for (let i = 0; i < 15; i++) {
          const idx = (i + seed) % 15;
          const cellId = `CELL-MOVED-${seed}-${i}`;
          const isRaise = i % 2 === 0;
          const ageHours = 12 + (idx % 20);
          const createdAt = new Date(t0 - ageHours * HOUR).toISOString();
          const m = store.post(
            {
              from: `HAND-${(idx % 4) + 1}`,
              to: 'TC',
              kind: isRaise ? 'hand-raise' : 'steward-exception',
              intent: 'request',
              needsAck: true,
              body: isRaise
                ? `${RAISED_HAND_GLYPH} cell ${cellId} waiting (seed ${seed})`
                : `[steward-exception] cell ${cellId} waiting (seed ${seed})`,
              refs: [`cell:${cellId}`, isRaise ? 'hand:raise' : 'steward-exception'],
            },
            { dedupe: false },
          );
          setCreatedAt(store, m.id, createdAt);
          movedIds.push(m.id);
          history[cellId] = i % 3 === 0
            ? [{ at: new Date(t0 - 2 * HOUR).toISOString(), by: 'JUDGE-BUTLER', field: 'status', to: 'green' }]
            : [
                { at: new Date(Date.parse(createdAt) - HOUR).toISOString(), by: 'OP', field: 'add', to: {} },
                { at: new Date(Date.parse(createdAt) + 3 * HOUR).toISOString(), by: 'HAND-9', field: 'owner', to: { seat: 'HAND-9' } },
              ];
        }

        // 5 stalled stale (13h..31h) messages in TC inbox
        for (let i = 0; i < 5; i++) {
          const cellId = `CELL-STALLED-${seed}-${i}`;
          const isRaise = i % 2 === 0;
          const ageHours = 13 + i * 4;
          const createdAt = new Date(t0 - ageHours * HOUR).toISOString();
          const m = store.post(
            {
              from: `HAND-${(i % 3) + 5}`,
              to: 'TC',
              kind: isRaise ? 'hand-raise' : 'steward-exception',
              intent: 'request',
              needsAck: true,
              body: isRaise
                ? `${RAISED_HAND_GLYPH} cell ${cellId} stalled (seed ${seed})`
                : `[steward-exception] cell ${cellId} stalled (seed ${seed})`,
              refs: [`cell:${cellId}`, isRaise ? 'hand:raise' : 'steward-exception'],
            },
            { dedupe: false },
          );
          setCreatedAt(store, m.id, createdAt);
          stalledIds.push(m.id);
          history[cellId] = [
            { at: new Date(Date.parse(createdAt) - HOUR).toISOString(), by: 'OP', field: 'claim', to: 'TC' },
            { at: new Date(Date.parse(createdAt) + HOUR).toISOString(), by: 'OP', field: 'add', to: {} },
          ];
        }

        // Literal crown & crown-directive exclusion fixtures (stale 20h+)
        const crownGlyphMsg = store.post(
          {
            from: 'OP',
            to: 'TC',
            kind: 'hand-raise',
            intent: 'request',
            needsAck: true,
            body: `${CROWN_GLYPH} original royal order — never auto-expire (seed ${seed})`,
            refs: [`cell:CELL-CROWN-1-${seed}`, 'hand:raise'],
          },
          { dedupe: false },
        );
        setCreatedAt(store, crownGlyphMsg.id, new Date(t0 - 20 * HOUR).toISOString());

        const crownDirectiveMsg = store.post(
          {
            from: 'OP',
            to: 'TC',
            kind: 'steward-exception',
            intent: 'request',
            needsAck: true,
            crownDirective: `CROWN-DIR-${seed}`,
            body: `crown-directive pinned work (seed ${seed})`,
            refs: [`cell:CELL-CROWN-2-${seed}`, `crown-directive:${seed}`, 'steward-exception'],
          },
          { dedupe: false },
        );
        setCreatedAt(store, crownDirectiveMsg.id, new Date(t0 - 22 * HOUR).toISOString());

        const crownSenderMsg = store.post(
          {
            from: 'CEO',
            to: 'TC',
            kind: 'hand-raise',
            intent: 'request',
            needsAck: true,
            body: `${RAISED_HAND_GLYPH} CEO direct raise (seed ${seed})`,
            refs: [`cell:CELL-CROWN-3-${seed}`, 'hand:raise'],
          },
          { dedupe: false },
        );
        setCreatedAt(store, crownSenderMsg.id, new Date(t0 - 24 * HOUR).toISOString());

        const crownIds = [crownGlyphMsg.id, crownDirectiveMsg.id, crownSenderMsg.id];

        // 2 fresh (<12h) raises that must remain untouched
        const freshIds: number[] = [];
        for (const ageHours of [2, 11]) {
          const m = store.post(
            {
              from: 'HAND-8',
              to: 'TC',
              kind: 'hand-raise',
              intent: 'request',
              needsAck: true,
              body: `${RAISED_HAND_GLYPH} fresh ${ageHours}h raise (seed ${seed})`,
              refs: [`cell:CELL-FRESH-${seed}-${ageHours}`, 'hand:raise'],
            },
            { dedupe: false },
          );
          setCreatedAt(store, m.id, new Date(t0 - ageHours * HOUR).toISOString());
          freshIds.push(m.id);
        }

        const originalIds = [...movedIds, ...stalledIds, ...crownIds, ...freshIds];
        const sweeps: StaleExpireSweepReceipt[] = [];
        const body = createStaleExpireAgentBody({
          store,
          seat: 'TC',
          policy,
          lookupCell: (cellId, msg) => checklistCellProgress(cellId, msg, (cid) => history[cid] ?? []),
          onSweep: (receipt) => sweeps.push(receipt),
        });

        const card = makeSweepCard();
        const memory = fileAgentMemory(root, 'mail-stale-expire', 'OP');
        memory.setLevel('live', 'OP', 'sim: live');
        const ports: AgentPorts = { memory, post: () => null, beat: () => undefined, speak: () => undefined, llm: null };

        const runTick = async (atMs: number): Promise<TickReport> =>
          ctx.engine === 'graph'
            ? tickAgent(card, body, ports, new Date(atMs), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) })
            : tickAgent(card, body, ports, new Date(atMs));

        const rep1 = await runTick(t0);
        const rep2 = await runTick(t0 + 5 * MIN);
        const sweep = sweeps[0];

        if (!sweep) return fail('no-sweep', `seed ${seed}/${ctx.engine}: expire-stale did not run`);
        if (rep1.kpi !== 20 || rep2.kpi !== 0) return fail('kpi', `seed ${seed}/${ctx.engine}: kpi ${rep1.kpi} -> ${rep2.kpi} (want 20 -> 0)`);
        if (sweep.repliedAndAcked !== 15) return fail('replied-count', `seed ${seed}/${ctx.engine}: repliedAndAcked=${sweep.repliedAndAcked} (want 15)`);
        if (sweep.stewardCards !== 5) return fail('card-count', `seed ${seed}/${ctx.engine}: stewardCards=${sweep.stewardCards} (want 5)`);
        if (sweep.deleted !== 0) return fail('deleted-nonzero', `seed ${seed}/${ctx.engine}: deleted=${sweep.deleted} (want 0)`);
        if (sweep.excludedCrown !== 3) return fail('crown-excluded-count', `seed ${seed}/${ctx.engine}: excludedCrown=${sweep.excludedCrown} (want 3)`);
        if (sweep.skippedFresh !== 2) return fail('fresh-skipped-count', `seed ${seed}/${ctx.engine}: skippedFresh=${sweep.skippedFresh} (want 2)`);
        if (sweep.remainingStaleUnacked !== 0) return fail('remaining-nonzero', `seed ${seed}/${ctx.engine}: remaining=${sweep.remainingStaleUnacked} (want 0)`);
        if (sweeps.length !== 1) return fail('idempotent-retick', `seed ${seed}/${ctx.engine}: sweeps=${sweeps.length} (want 1)`);

        // Independent SQLite check: 0 deletions of source messages
        const missingOriginals = originalIds.filter((id) => store.getMessage(id) === null);
        if (missingOriginals.length !== 0) return fail('source-deleted', `missing source ids: ${JSON.stringify(missingOriginals)}`);

        // Moved: 1-line status reply + explicit ack 'done'
        for (const id of movedIds) {
          if (store.explicitAck('TC', id) !== 'done') return fail('moved-unacked', `moved #${id} not acked done`);
          const orig = store.getMessage(id)!;
          const replies = store.list(orig.from, 0, 200, { includeAcked: true }).filter((r) => r.replyTo === id);
          if (replies.length !== 1 || replies[0]!.body.includes('\n')) {
            return fail('moved-reply-shape', `moved #${id} replies=${replies.length}`);
          }
        }

        // Stalled: exactly 1 steward card to OP + explicit ack 'done'
        const opCards = store.list('OP', 0, 200, { includeAcked: true }).filter((m) => m.refs?.includes('steward-card'));
        if (opCards.length !== 5) return fail('steward-card-total', `OP steward cards=${opCards.length} (want 5)`);
        for (const id of stalledIds) {
          if (store.explicitAck('TC', id) !== 'done') return fail('stalled-unacked', `stalled #${id} not acked done`);
          const cardsForMail = opCards.filter((c) => c.refs?.includes(`stale-mail:${id}`));
          if (cardsForMail.length !== 1) return fail('stalled-card-one', `cards for #${id}=${cardsForMail.length} (want 1)`);
        }

        // Crown exclusions untouched
        for (const cid of crownIds) {
          if (store.explicitAck('TC', cid) !== null) return fail('crown-acked', `crown #${cid} was acked`);
          if (opCards.some((c) => c.refs?.includes(`stale-mail:${cid}`))) return fail('crown-carded', `crown #${cid} was carded`);
          const orig = store.getMessage(cid)!;
          const replies = store.list(orig.from, 0, 200, { includeAcked: true }).filter((r) => r.replyTo === cid);
          if (replies.length !== 0) return fail('crown-replied', `crown #${cid} received reply`);
        }

        // Fresh (<12h) untouched
        for (const fid of freshIds) {
          if (store.explicitAck('TC', fid) !== null) return fail('fresh-acked', `fresh #${fid} was acked`);
        }

        // Operational read: 0 TC unacked 12h+ non-crown messages
        const remainOperational = countRemainingStaleUnacked(store, 'TC', new Date(t0 + 5 * MIN), policy);
        if (remainOperational !== 0) return fail('operational-tc-stale-nonzero', `remain=${remainOperational} (want 0)`);

        const rawUnackedRows = store.db
          .query(
            `SELECT m.id, m.sender, m.kind, m.body, m.created_at
             FROM msg_messages m
             LEFT JOIN msg_message_acks a ON a.message_id = m.id AND a.recipient = 'TC'
             WHERE m.recipient = 'TC' AND a.message_id IS NULL`,
          )
          .all() as Array<{ id: number; sender: string; kind: string; body: string; created_at: string }>;
        const rawNonCrownStale = rawUnackedRows.filter((row) => {
          const age = t0 + 5 * MIN - Date.parse(row.created_at);
          if (age < 12 * HOUR) return false;
          if (row.sender === 'CEO' || row.body.includes(CROWN_GLYPH) || row.body.toLowerCase().includes('crown-directive')) return false;
          return row.kind === 'hand-raise' || row.kind === 'steward-exception';
        });
        if (rawNonCrownStale.length !== 0) {
          return fail('raw-sqlite-tc-stale-nonzero', `raw stale non-crown TC unacked: ${JSON.stringify(rawNonCrownStale)}`);
        }

        // Fault paths: read failure, write failures (reply/card/ack), concurrent overlap, restart mid-processing
        const faultDbPath = join(ctx.universeRoot, `mail-stale-fault-${ctx.engine}-s${seed}`, 'messages.db');
        mkdirSync(join(faultDbPath, '..'), { recursive: true });
        let faultStore = new MsgStore(faultDbPath);
        try {
          const staleAt = new Date(t0 - 16 * HOUR).toISOString();
          const fMoved = faultStore.post(
            { from: 'HAND-11', to: 'TC', kind: 'hand-raise', intent: 'request', needsAck: true, body: `${RAISED_HAND_GLYPH} fault moved`, refs: ['cell:CELL-FM', 'hand:raise'] },
            { dedupe: false },
          );
          const fStalled = faultStore.post(
            { from: 'HAND-12', to: 'TC', kind: 'steward-exception', intent: 'request', needsAck: true, body: '[steward-exception] fault stalled', refs: ['cell:CELL-FS', 'steward-exception'] },
            { dedupe: false },
          );
          setCreatedAt(faultStore, fMoved.id, staleAt);
          setCreatedAt(faultStore, fStalled.id, staleAt);

          // 1. Read failure injection
          const origList = faultStore.list.bind(faultStore);
          faultStore.list = () => { throw new Error('injected-read-io-error'); };
          const readFailRec = sweepCoordinatorStaleMail({ store: faultStore, seat: 'TC', now: new Date(t0), policy, lookupCell: () => null });
          faultStore.list = origList;
          if (!readFailRec.readFailed || readFailRec.items[0]?.outcome !== 'read-failed' || readFailRec.deleted !== 0) {
            return fail('fault-read-not-recorded', `readFailed=${readFailRec.readFailed}`);
          }

          // 2. Write failure injection (card post failure + ack failure)
          const origPost = faultStore.post.bind(faultStore);
          const origAck = faultStore.ackMessage.bind(faultStore);
          faultStore.post = ((input, opts) => {
            if (input.kind === 'steward-exception') throw new Error('injected-card-write-error');
            return origPost(input, opts);
          }) as typeof faultStore.post;
          faultStore.ackMessage = ((seatArg, idArg, stateArg) => {
            if (idArg === fMoved.id) throw new Error('injected-ack-write-error');
            return origAck(seatArg, idArg, stateArg);
          }) as typeof faultStore.ackMessage;

          const writeFailRec = sweepCoordinatorStaleMail({
            store: faultStore,
            seat: 'TC',
            now: new Date(t0),
            policy,
            lookupCell: (cid) => (cid === 'CELL-FM' ? { cellId: cid, moved: true, statusLine: 'ready' } : null),
          });
          faultStore.post = origPost;
          faultStore.ackMessage = origAck;
          if (writeFailRec.writeFailures !== 2 || writeFailRec.deleted !== 0 || !faultStore.getMessage(fMoved.id) || !faultStore.getMessage(fStalled.id)) {
            return fail('fault-write-not-recorded', `writeFailures=${writeFailRec.writeFailures}`);
          }

          // 3. Concurrent execution + mid-sweep crash/restart injection
          let concurrentRec: StaleExpireSweepReceipt | null = null;
          let injectedConcurrency = false;
          let injectedCrash = true;
          sweepCoordinatorStaleMail({
            store: faultStore,
            seat: 'TC',
            now: new Date(t0 + MIN),
            policy,
            lookupCell: (cid) => (cid === 'CELL-FM' ? { cellId: cid, moved: true, statusLine: 'ready' } : null),
            onBeforeMessageWrite(msg) {
              if (!injectedConcurrency && msg.id === fMoved.id) {
                injectedConcurrency = true;
                concurrentRec = sweepCoordinatorStaleMail({
                  store: faultStore,
                  seat: 'TC',
                  now: new Date(t0 + MIN),
                  policy,
                  lookupCell: (cid) => (cid === 'CELL-FM' ? { cellId: cid, moved: true, statusLine: 'ready' } : null),
                });
              } else if (injectedCrash && msg.id === fStalled.id) {
                injectedCrash = false;
                throw new Error('injected-mid-sweep-restart');
              }
            },
          });
          if (!concurrentRec || (concurrentRec as StaleExpireSweepReceipt).skippedConcurrent !== 1) {
            return fail('fault-concurrent-duplicate', `skippedConcurrent=${(concurrentRec as StaleExpireSweepReceipt | null)?.skippedConcurrent ?? 'none'}`);
          }

          // Simulate restart: close and reopen DB from disk, then rerun sweep
          faultStore.close();
          faultStore = new MsgStore(faultDbPath);
          const rerunRec = sweepCoordinatorStaleMail({
            store: faultStore,
            seat: 'TC',
            now: new Date(t0 + 2 * MIN),
            policy,
            lookupCell: (cid) => (cid === 'CELL-FM' ? { cellId: cid, moved: true, statusLine: 'ready' } : null),
          });
          const movedReplies = faultStore.list('HAND-11', 0, 20, { includeAcked: true }).filter((m) => m.replyTo === fMoved.id);
          const stalledCards = faultStore.list('OP', 0, 20, { includeAcked: true }).filter((m) => m.refs?.includes(`stale-mail:${fStalled.id}`));
          if (
            rerunRec.deleted !== 0 ||
            rerunRec.remainingStaleUnacked !== 0 ||
            movedReplies.length !== 1 ||
            stalledCards.length !== 1 ||
            faultStore.getMessage(fMoved.id) === null ||
            faultStore.getMessage(fStalled.id) === null
          ) {
            return fail('fault-restart-duplicate', `replies=${movedReplies.length} cards=${stalledCards.length} remain=${rerunRec.remainingStaleUnacked}`);
          }
        } finally {
          faultStore.close();
        }

        const timeMs = Math.round(performance.now() - startedAt);
        ctx.recorder.event('mail.stale_expire', {
          seed,
          engine: ctx.engine,
          repliedAndAcked: sweep.repliedAndAcked,
          stewardCards: sweep.stewardCards,
          deleted: sweep.deleted,
          excludedCrown: sweep.excludedCrown,
          skippedFresh: sweep.skippedFresh,
          remainOperational,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 20,
          completed: sweep.repliedAndAcked + sweep.stewardCards,
          hints: 0,
          calls: 2,
          costUsd: 0,
          timeMs,
        });

        return { ok: true };
      } finally {
        store.close();
      }
    },
  },
];
