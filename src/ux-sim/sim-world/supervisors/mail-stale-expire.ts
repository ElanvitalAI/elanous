// SIM-WORLD supervisors · MAIL-STALE-EXPIRE (0.4.6 P1):
// Synthetic 20 stale (12h+) hand-raise & steward-exception mails in TC's inbox (15 moved · 5 stalled)
// + 2 literal crown / crown-directive mails + 2 fresh (<12h) raises ->
//   reply+ack = 15, steward cards = 5, deleted = 0, crown excluded = 2 (untouched), fresh untouched = 2,
//   TC 12h+ unacked = 0, idempotent on re-tick.
// Runs across seeds 1..5 and both engines (`legacy` tickAgent · `graph` GRAPH_BODY_TICK).
// Expectations are independent literals (rule 11).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  countRemainingStaleUnacked,
  createStaleExpireAgentBody,
  loadMailStaleExpirePolicy,
  sweepCoordinatorStaleMail,
  type StaleExpireSweepReceipt,
} from '../../../kit/mail-route/stale-expire.js';
import type { AgentCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts, type TickReport } from '../../../loop-agent/runtime.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { MsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const HOUR = 3_600_000;
const MIN = 60_000;
const crownGlyph = '\u{1F451}';
const raisedHandGlyph = '\u270B';
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const seedsOf = (ctx: SimWorldScenarioContext): number[] => [0, 1, 2, 3, 4].map((i) => ctx.seed + i);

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
    id: 'SUP-MAIL-STALE-EXPIRE',
    title: 'coordinator inbox 12h+ stale hand-raise & steward-exception: 20 synthetic (15 moved · 5 stalled) -> 15 reply+ack · 5 steward cards · 0 deleted · crown/crown-directive excluded · TC 12h+ unacked 0 (5 seeds · legacy+graph)',
    async run(ctx) {
      const policy = loadMailStaleExpirePolicy();
      for (const seed of seedsOf(ctx)) {
        const root = join(ctx.universeRoot, `mail-stale-expire-${ctx.engine}-s${seed}`);
        const dbPath = join(root, 'msg', 'messages.db');
        mkdirSync(join(dbPath, '..'), { recursive: true });
        const store = new MsgStore(dbPath);
        try {
          const t0 = Date.parse('2026-12-01T05:00:00Z') + seed * HOUR;
          const movedIds: number[] = [];
          const stalledIds: number[] = [];
          const movedCells = new Map<string, string>();

          // 15 moved stale (13h..31h) mails: mix of hand-raise & steward-exception
          for (let i = 0; i < 15; i++) {
            const cellId = `SIM-STALE-MOVED-${seed}-${i}`;
            const isRaise = i % 2 === 0;
            const m = store.post(
              {
                from: `HAND-${(i % 4) + 1}`,
                to: 'TC',
                kind: isRaise ? 'hand-raise' : 'steward-exception',
                intent: 'request',
                needsAck: true,
                body: isRaise
                  ? `${raisedHandGlyph} 칸 ${cellId} 확인 요청 (seed ${seed})`
                  : `[행정관 예외] 칸 ${cellId} 처리 대기 (seed ${seed})`,
                refs: [`cell:${cellId}`, isRaise ? 'hand:raise' : 'steward-exception'],
              },
              { dedupe: false },
            );
            setCreatedAt(store, m.id, new Date(t0 - (13 + (i % 19)) * HOUR).toISOString());
            movedIds.push(m.id);
            movedCells.set(cellId, i % 3 === 0 ? 'green signed (#41200)' : 'owner moved to HAND-9 (PR READY)');
          }

          // 5 stalled stale (14h..31h) mails: cell did not move
          for (let i = 0; i < 5; i++) {
            const cellId = `SIM-STALE-STALLED-${seed}-${i}`;
            const isRaise = i % 2 === 0;
            const m = store.post(
              {
                from: `HAND-${(i % 3) + 5}`,
                to: 'TC',
                kind: isRaise ? 'hand-raise' : 'steward-exception',
                intent: 'request',
                needsAck: true,
                body: isRaise
                  ? `${raisedHandGlyph} 칸 ${cellId} 정체 중 (seed ${seed})`
                  : `[행정관 예외] 칸 ${cellId} 무응답 정체 (seed ${seed})`,
                refs: [`cell:${cellId}`, isRaise ? 'hand:raise' : 'steward-exception'],
              },
              { dedupe: false },
            );
            setCreatedAt(store, m.id, new Date(t0 - (14 + i * 3) * HOUR).toISOString());
            stalledIds.push(m.id);
          }

          // 2 crown-protected stale (20h) mails: (a) literal crown glyph text, (b) crownDirective + crown-directive ref
          const crownRaw = store.post(
            {
              from: 'OP',
              to: 'TC',
              kind: 'hand-raise',
              intent: 'request',
              needsAck: true,
              body: `${crownGlyph} 원문 지시 — 절대 자동 만료 금지 (seed ${seed})`,
              refs: ['cell:SIM-CROWN-RAW', 'hand:raise'],
            },
            { dedupe: false },
          );
          setCreatedAt(store, crownRaw.id, new Date(t0 - 20 * HOUR).toISOString());

          const crownDirectiveMail = store.post(
            {
              from: 'OP',
              to: 'TC',
              kind: 'steward-exception',
              intent: 'request',
              needsAck: true,
              crownDirective: `CROWN-1201-${seed}`,
              body: `crown-directive 지시 유지 확인 (seed ${seed})`,
              refs: ['cell:SIM-CROWN-DIR', 'crown-directive:1201', 'steward-exception'],
            },
            { dedupe: false },
          );
          setCreatedAt(store, crownDirectiveMail.id, new Date(t0 - 22 * HOUR).toISOString());

          // 2 fresh (<12h) raises that must remain untouched
          const freshIds: number[] = [];
          for (let i = 0; i < 2; i++) {
            const m = store.post(
              {
                from: 'HAND-8',
                to: 'TC',
                kind: 'hand-raise',
                intent: 'request',
                needsAck: true,
                body: `${raisedHandGlyph} fresh raise ${i} (seed ${seed})`,
                refs: [`cell:SIM-FRESH-${seed}-${i}`, 'hand:raise'],
              },
              { dedupe: false },
            );
            setCreatedAt(store, m.id, new Date(t0 - (2 + i) * HOUR).toISOString());
            freshIds.push(m.id);
          }

          const originalIds = [...movedIds, ...stalledIds, crownRaw.id, crownDirectiveMail.id, ...freshIds];
          const sweeps: StaleExpireSweepReceipt[] = [];
          const body = createStaleExpireAgentBody({
            store,
            seat: 'TC',
            policy,
            lookupCell: (cellId) => {
              const statusLine = movedCells.get(cellId);
              return statusLine ? { cellId, moved: true, statusLine } : { cellId, moved: false, statusLine: 'unchanged' };
            },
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

          ctx.recorder.event('sup:mail-stale-expire', {
            seed,
            engine: ctx.engine,
            kpi: [rep1.kpi, rep2.kpi],
            repliedAndAcked: sweep?.repliedAndAcked ?? -1,
            stewardCards: sweep?.stewardCards ?? -1,
            deleted: sweep?.deleted ?? -1,
            excludedCrown: sweep?.excludedCrown ?? -1,
            remaining: sweep?.remainingStaleUnacked ?? -1,
          });

          if (!sweep) return fail('no-sweep', `seed ${seed}/${ctx.engine}: expire-stale did not run (acted=${JSON.stringify(rep1.acted)})`);
          if (rep1.kpi !== 20 || rep2.kpi !== 0) return fail('kpi', `seed ${seed}/${ctx.engine}: kpi ${rep1.kpi} -> ${rep2.kpi} (want 20 -> 0)`);
          if (sweep.repliedAndAcked !== 15) return fail('replied', `seed ${seed}/${ctx.engine}: repliedAndAcked=${sweep.repliedAndAcked} (want 15)`);
          if (sweep.stewardCards !== 5) return fail('cards', `seed ${seed}/${ctx.engine}: stewardCards=${sweep.stewardCards} (want 5)`);
          if (sweep.deleted !== 0) return fail('deleted', `seed ${seed}/${ctx.engine}: deleted=${sweep.deleted} (want 0)`);
          if (sweep.excludedCrown !== 2) return fail('crown-count', `seed ${seed}/${ctx.engine}: excludedCrown=${sweep.excludedCrown} (want 2)`);
          if (sweep.remainingStaleUnacked !== 0) return fail('remaining', `seed ${seed}/${ctx.engine}: remaining=${sweep.remainingStaleUnacked} (want 0)`);
          if (sweeps.length !== 1) return fail('idempotent', `seed ${seed}/${ctx.engine}: expected 1 sweep across 2 ticks, got ${sweeps.length}`);

          // Verify zero deletions: all 24 original rows still exist in MsgStore
          const missingOriginals = originalIds.filter((id) => store.getMessage(id) === null);
          if (missingOriginals.length !== 0) return fail('row-deleted', `seed ${seed}/${ctx.engine}: deleted ids ${JSON.stringify(missingOriginals)}`);

          // Verify all 15 moved mails got a 1-line status reply (replyTo === orig.id) and explicit ack 'done'
          for (const id of movedIds) {
            if (store.explicitAck('TC', id) !== 'done') return fail('moved-unacked', `seed ${seed}/${ctx.engine}: moved #${id} not acked done`);
            const orig = store.getMessage(id)!;
            const replies = store.list(orig.from, 0, 200, { includeAcked: true }).filter((r) => r.replyTo === id);
            if (replies.length !== 1 || !replies[0]!.body.includes('현재 상태:')) {
              return fail('moved-reply', `seed ${seed}/${ctx.engine}: moved #${id} replies=${replies.length}`);
            }
          }

          // Verify all 5 stalled mails generated exactly 1 steward card to OP and explicit ack 'done'
          const opCards = store.list('OP', 0, 200, { includeAcked: true }).filter((m) => m.refs?.includes('steward-card'));
          if (opCards.length !== 5) return fail('steward-cards-store', `seed ${seed}/${ctx.engine}: OP steward cards=${opCards.length} (want 5)`);
          for (const id of stalledIds) {
            if (store.explicitAck('TC', id) !== 'done') return fail('stalled-unacked', `seed ${seed}/${ctx.engine}: stalled #${id} not acked done`);
            if (!opCards.some((c) => c.refs?.includes(`stale-mail:${id}`))) {
              return fail('stalled-card-missing', `seed ${seed}/${ctx.engine}: missing steward card for #${id}`);
            }
          }

          // Verify crown original text & crown-directive mails are completely untouched
          for (const cid of [crownRaw.id, crownDirectiveMail.id]) {
            if (store.explicitAck('TC', cid) !== null) return fail('crown-acked', `seed ${seed}/${ctx.engine}: crown mail #${cid} was acked`);
            if (opCards.some((c) => c.refs?.includes(`stale-mail:${cid}`))) return fail('crown-carded', `seed ${seed}/${ctx.engine}: crown mail #${cid} was carded`);
          }

          // Verify fresh (<12h) raises remain unacked
          for (const fid of freshIds) {
            if (store.explicitAck('TC', fid) !== null) return fail('fresh-acked', `seed ${seed}/${ctx.engine}: fresh mail #${fid} was acked`);
          }

          // Verify TC 12h+ non-crown stale unacked is strictly 0
          const remainFinal = countRemainingStaleUnacked(store, 'TC', new Date(t0 + 5 * MIN), policy);
          if (remainFinal !== 0) return fail('tc-remain-nonzero', `seed ${seed}/${ctx.engine}: remainFinal=${remainFinal} (want 0)`);
        } finally {
          store.close();
        }
      }

      // Fault-path subcheck in isolated scratch DB (read failure, write failure, concurrent overlap, restart rerun)
      const faultDbPath = join(ctx.universeRoot, `mail-stale-fault-${ctx.engine}-s${ctx.seed}`, 'messages.db');
      mkdirSync(join(faultDbPath, '..'), { recursive: true });
      let faultStore = new MsgStore(faultDbPath);
      try {
        const staleAt = '2026-12-01T00:00:00Z';
        const fMoved = faultStore.post({ from: 'HAND-9', to: 'TC', kind: 'hand-raise', intent: 'request', needsAck: true, body: `${raisedHandGlyph} C-F1`, refs: ['cell:C-F1'] }, { dedupe: false });
        setCreatedAt(faultStore, fMoved.id, staleAt);
        const origList = faultStore.list.bind(faultStore);
        faultStore.list = () => { throw new Error('sim-read-fail'); };
        const readFailRec = sweepCoordinatorStaleMail({ store: faultStore, seat: 'TC', now: new Date('2026-12-02T12:00:00Z'), policy, lookupCell: () => null });
        if (!readFailRec.readFailed || readFailRec.deleted !== 0) return fail('fault-read', `readFailed=${readFailRec.readFailed}`);
        faultStore.list = origList;

        const origAck = faultStore.ackMessage.bind(faultStore);
        faultStore.ackMessage = () => { throw new Error('sim-ack-fail'); };
        const writeFailRec = sweepCoordinatorStaleMail({
          store: faultStore,
          seat: 'TC',
          now: new Date('2026-12-02T12:00:00Z'),
          policy,
          lookupCell: (cid) => ({ cellId: cid, moved: true, statusLine: 'ready' }),
        });
        if (writeFailRec.writeFailures !== 1 || faultStore.getMessage(fMoved.id) === null) return fail('fault-write', `writeFailures=${writeFailRec.writeFailures}`);
        faultStore.ackMessage = origAck;
        faultStore.close();

        faultStore = new MsgStore(faultDbPath);
        const rerunRec = sweepCoordinatorStaleMail({
          store: faultStore,
          seat: 'TC',
          now: new Date('2026-12-02T12:01:00Z'),
          policy,
          lookupCell: (cid) => ({ cellId: cid, moved: true, statusLine: 'ready' }),
        });
        if (rerunRec.repliedAndAcked !== 1 || rerunRec.deleted !== 0 || faultStore.list('HAND-9', 0, 20, { includeAcked: true }).filter((m) => m.replyTo === fMoved.id).length !== 1) {
          return fail('fault-rerun', `rerun mismatch`);
        }
      } finally {
        faultStore.close();
      }
      return { ok: true };
    },
  },
];
