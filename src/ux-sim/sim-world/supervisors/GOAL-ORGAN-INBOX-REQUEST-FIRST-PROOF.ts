// SCENE-AUTHOR-9A663E5804C80A9DD33AB93B — Every liaison-map owner processes needs-ack requests before candidates in reserved wall time and replies to requesters
// Proves ORGAN-INBOX-REQUEST-FIRST through synthetic events at the real entry points:
//   - runCoordinatorTickCli (src/loop-agent/tick-cli.ts) for DSP under tight wall budget with 40 candidates
//   - reportThenMail (src/kit/tick-clock/report-then-mail.ts, #54029 @81857c45) + liveOwnInboxPass for GUARDIAN
//   - liveOwnInboxPass (src/loop-agent/own-inbox-pass.ts) for info-mail fold, no-request no-reserve, and overdue late reply
//   - overdueAsks (src/kit/mail-door/prescription-mail.ts) for COS unreplied alert check
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportThenMail } from '../../../kit/tick-clock/report-then-mail.js';
import { overdueAsks, readPrescriptionMailPolicy } from '../../../kit/mail-door/prescription-mail.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { liveOwnInboxPass, type OwnInboxPassReport } from '../../../loop-agent/own-inbox-pass.js';
import type { AgentBody } from '../../../loop-agent/runtime.js';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { defaultMsgStorePath, MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome =>
  simWorldFailure(typeof diff === 'string' ? diff : JSON.stringify(diff), reason);

const replyCountFor = (store: MsgStore, msgId: number, from: string, to: string): number =>
  store.listThread(msgId).filter(r => r.replyTo === msgId && r.from === from && r.to === to).length;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-ORGAN-INBOX-REQUEST-FIRST-PROOF',
    title: 'Every liaison-map owner processes needs-ack requests before candidates in reserved wall time and replies to requesters',
    async run(ctx) {
      try {
        const policy = readPrescriptionMailPolicy();
        if (!policy) return fail('prescription-policy-missing', 'readPrescriptionMailPolicy returned null');

        const root = join(ctx.universeRoot, 'organ-inbox-request-first');
        const stateRoot = join(root, 'state');
        mkdirSync(join(root, 'msg'), { recursive: true });
        mkdirSync(stateRoot, { recursive: true });
        const store = new MsgStore(defaultMsgStorePath(root), {
          addressBook: null,
          cosDoor: null,
          batonDir: null,
          incidentStateRoot: null,
        });

        try {
          const baseNow = new Date();
          const deadline = new Date(baseNow.getTime() + 30 * 60_000);

          // ── C2a: reportThenMail (#54029 @81857c45) always writes inbox on GUARDIAN's tick report ──
          const emptyWrites: Array<Record<string, unknown>> = [];
          const emptyInbox: OwnInboxPassReport = {
            read: 0, answered: 0, seen: 0, bus: [], failed: [],
            hands: { open: 0, resolved: [], escalated: [], failed: [] },
            fold: { run: '', scanned: 0, info: 0, answered: 0, questions: 0, notes: [], seen: 0, handsClosed: 0 },
            busRead: 0, busAcked: [],
          };
          await reportThenMail({}, {
            startedMs: baseNow.getTime(),
            endPolicy: 'end',
            policies: { end: 10 },
            clock: () => baseNow.getTime(),
            write: async r => { emptyWrites.push(structuredClone(r) as Record<string, unknown>); },
            mail: async () => emptyInbox,
          });
          if (emptyWrites.length !== 2 || !('inbox' in emptyWrites[1]!)) {
            return fail('guardian-empty-inbox-omitted', emptyWrites);
          }

          const unavailWrites: Array<Record<string, unknown>> = [];
          await reportThenMail({}, {
            startedMs: baseNow.getTime(),
            endPolicy: 'end',
            policies: { end: 10 },
            clock: () => baseNow.getTime(),
            write: async r => { unavailWrites.push(structuredClone(r) as Record<string, unknown>); },
            mail: async () => null,
          });
          const unavailInbox = unavailWrites[1]?.inbox as { skipped?: string } | undefined;
          if (unavailInbox?.skipped !== 'unavailable') {
            return fail('guardian-unavailable-inbox', unavailWrites);
          }

          // ── C2b + U1 (GUARDIAN): OP posts --intent request --needs-ack to GUARDIAN under tight budget ──
          const guardianReq = store.post({
            from: 'OP',
            to: 'GUARDIAN',
            kind: 'request',
            intent: 'request',
            needsAck: true,
            deadlineAt: deadline.toISOString(),
            body: 'sim: report host capacity status',
          }, { dedupe: false });

          const guardianWrites: Array<Record<string, unknown>> = [];
          const guardianReport: Record<string, unknown> = { level: 'ok', changes: [] };
          await reportThenMail(guardianReport, {
            startedMs: baseNow.getTime(),
            endPolicy: 'pulse_mail_end_sec',
            policies: { pulse_mail_end_sec: 5 },
            clock: () => Date.now(),
            write: async r => { guardianWrites.push(structuredClone(r) as Record<string, unknown>); },
            mail: () => liveOwnInboxPass('guardian', {
              stateRoot,
              now: baseNow,
              fallback: { address: 'GUARDIAN', l0: 'OP' },
              openStore: () => ({ store, close() {} }),
              voice: async m => ({ reply: `guardian capacity ok · 근거 msg:${m.id}`, refs: [`msg:${m.id}`], folded: false }),
            }),
          });
          const gReplies = replyCountFor(store, guardianReq.id, 'GUARDIAN', 'OP');
          const gInbox = guardianReport.inbox as { answered?: number } | undefined;
          ctx.recorder.event('guardian.tick', { answered: gInbox?.answered ?? null, replies: gReplies });
          if (gReplies !== 1 || gInbox?.answered !== 1) {
            return fail('guardian-request-reply-mismatch', { guardianReport, gReplies });
          }

          // ── E1a: info mail (no intent) keeps today's fold/absorb path ──
          const oldAt = new Date(baseNow.getTime() - 10 * 3_600_000).toISOString();
          const infoMail = store.post({
            from: 'TC',
            to: 'DSP',
            kind: 'info',
            needsAck: false,
            body: 'sim: routine status fyi',
          }, { dedupe: false });
          store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(oldAt, infoMail.id);

          // ── E1c: overdue request (past deadline & lookback) still gets a late reply ──
          const overdueAt = new Date(baseNow.getTime() - 8 * 3_600_000).toISOString();
          const overdueDeadline = new Date(baseNow.getTime() - 7 * 3_600_000).toISOString();
          const overdueReq = store.post({
            from: 'OP',
            to: 'DSP',
            kind: 'request',
            intent: 'request',
            needsAck: true,
            deadlineAt: overdueDeadline,
            body: 'sim: overdue prescription check',
          }, { dedupe: false });
          store.db.query('UPDATE msg_messages SET created_at = ? WHERE id = ?').run(overdueAt, overdueReq.id);

          const foldPass = await liveOwnInboxPass('dsp', {
            stateRoot,
            now: baseNow,
            fallback: { address: 'DSP', l0: 'OP' },
            openStore: () => ({ store, close() {} }),
            voice: async m => ({ reply: `dsp late reply · 근거 msg:${m.id}`, refs: [`msg:${m.id}`], folded: false }),
          });
          const infoReplies = replyCountFor(store, infoMail.id, 'DSP', 'TC');
          const overdueReplies = replyCountFor(store, overdueReq.id, 'DSP', 'OP');
          ctx.recorder.event('inbox.fold-and-overdue', {
            foldInfo: foldPass?.fold.info ?? 0,
            infoReplies,
            overdueReplies,
          });
          if ((foldPass?.fold.info ?? 0) < 1 || infoReplies !== 0) {
            return fail('info-mail-fold-broken', { foldPass, infoReplies });
          }
          if (overdueReplies < 1) {
            return fail('overdue-request-dropped', { foldPass, overdueReplies });
          }

          // ── C1 + U1 (DSP): OP posts --intent request --needs-ack while DSP tick has 40 candidates and tight wall budget ──
          const dspReq = store.post({
            from: 'OP',
            to: 'DSP',
            kind: 'request',
            intent: 'request',
            needsAck: true,
            deadlineAt: deadline.toISOString(),
            body: 'sim: confirm dispatch slot allocation',
          }, { dedupe: false });

          const subjects40 = Array.from({ length: 40 }, (_, i) => ({
            id: `cell-${i + 1}`,
            kind: 'cell',
            summary: `sim candidate ${i + 1}`,
          }));

          const sleepMs = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
          const makeDspBody = (): AgentBody => ({
            observe: async () => ({
              kpi: 0,
              subjects: subjects40,
              facts: [],
            }),
            plan: (obs) => obs.subjects.map(s => ({
              action: 'assign',
              target: s.id,
              why: 'sim candidate',
            })),
            actions: {
              assign: {
                describe: 'sim assign',
                run: async () => {
                  await sleepMs(15);
                  return { ok: true, line: 'acted' };
                },
              },
            },
          });

          const dspHome = join(stateRoot, 'loop-agents', 'dsp');
          const baseCard = loadCard('dsp');
          const dspCard = {
            ...baseCard,
            rights: { ...baseCard.rights, maxPerTick: 40, actions: [...new Set([...baseCard.rights.actions, 'assign'])] },
            policies: { ...(baseCard.policies ?? {}), tick_wall_budget_sec: 1, tick_finish_reserve_sec: 0 },
          };

          const runDspTick = async () => {
            const tickNow = new Date(Date.now() - 800); // ~200ms remaining in 1s tight wall budget (< 40 * 15ms = 600ms)
            const ports: Partial<CoordinatorTickPorts> = {
              stateRoot,
              now: tickNow,
              loadCard: () => dspCard,
              agentPorts: async (card) => ({
                memory: fileAgentMemory(stateRoot, card.id, card.supervisor),
                llm: null,
                post: () => null,
                beat: () => {},
                close: () => {},
              }),
              loadBody: async () => makeDspBody(),
              nodeRunners: () => ({}),
              replacedTab: () => null,
              inboxPass: async (id, opts) => liveOwnInboxPass(id, {
                ...opts,
                openStore: () => ({ store, close() {} }),
                voice: async m => ({ reply: `dsp confirmed · 근거 msg:${m.id}`, refs: [`msg:${m.id}`], folded: false }),
              }),
              flushSpeakers: async () => {},
              staleSec: () => undefined,
              mail: () => {},
              print: () => {},
              setExitCode: () => {},
            };
            const prev = process.env.ELANOUS_STATE_DIR;
            process.env.ELANOUS_STATE_DIR = stateRoot;
            try {
              await runCoordinatorTickCli({ id: 'dsp' }, ports);
            } finally {
              if (prev === undefined) delete process.env.ELANOUS_STATE_DIR;
              else process.env.ELANOUS_STATE_DIR = prev;
            }
            return JSON.parse(readFileSync(join(dspHome, 'last-tick.json'), 'utf8')) as {
              acted?: string[];
              inbox?: { skipped?: string; answered?: number };
            };
          };

          const dspTick = await runDspTick();
          const dspReplies = replyCountFor(store, dspReq.id, 'DSP', 'OP');
          ctx.recorder.event('dsp.tight-budget-tick', {
            inbox: dspTick.inbox ?? null,
            actedCount: dspTick.acted?.length ?? 0,
            dspReplies,
          });
          if (dspTick.inbox?.skipped === 'no-wall-room' || dspReplies < 1) {
            return fail('dsp-inbox-skipped-no-wall-room', { inbox: dspTick.inbox ?? null, dspReplies, acted: dspTick.acted?.length ?? null });
          }
          if (dspReplies !== 1 || dspTick.inbox?.answered !== 1) {
            return fail('dsp-request-reply-mismatch', { inbox: dspTick.inbox ?? null, dspReplies });
          }
          if ((dspTick.acted?.length ?? 40) >= 40) {
            return fail('dsp-candidates-not-trimmed', { acted: dspTick.acted?.length ?? 0 });
          }

          // ── U1: COS raises no unreplied alert after deadline ──
          const afterDeadline = new Date(deadline.getTime() + 60_000);
          const unreplied = overdueAsks(store.db, policy, afterDeadline)
            .filter(a => a.id === dspReq.id || a.id === guardianReq.id);
          ctx.recorder.event('cos.unreplied', { count: unreplied.length });
          if (unreplied.length !== 0) {
            return fail('cos-unreplied-alert', unreplied);
          }

          return { ok: true };
        } finally {
          store.close();
        }
      } catch (e) {
        return fail('exception', e instanceof Error ? e.stack ?? e.message : String(e));
      }
    },
  },
];
