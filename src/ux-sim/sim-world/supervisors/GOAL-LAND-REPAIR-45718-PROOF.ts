// GOAL-LAND-REPAIR-45718-PROOF (ELAN-TALK-RESPONSE-RULES r2 · review core must #2·#3·#4).
// The talk contract scene (GOAL-ELAN-TALK-RESPONSE-RULES-PROOF) proves the routing rules; this scene proves the TICK: the real
// `eln loop agent <id> tick` body (runCoordinatorTickCli · cli.ts is a thin wrapper) on an isolated stateRoot, only the outside
// stubbed (agent ports · voice llm · gh list · speakers). Three doors:
//   ① v2 card (train-manager): a person's talk mail at the head of the inbox → the tick answers it (a real reply_to row through the
//      real own-inbox pass) and the automatic tick does NOT run (no supervisor tick record · the automatic mail still waits) ·
//      last-tick.json = talk served.
//      The next tick (nothing to talk) runs the body.
//   ② listed v3 (bottleneck-doctor · no goal.yaml): the same talk-first turn before the listed walk (must #2 · the card-less door).
//   ③ the inbox pass throws after the automatic tick ran → the tick result stays (best-effort mail · must #4).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBody as createTrainManagerBody } from '../../../loop-agent/bodies/train-manager.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { liveOwnInboxPass } from '../../../loop-agent/own-inbox-pass.js';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { readLedger } from '../../../land-graph/land-graph.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { ELAN_TALK_SURFACE } from '../../../policy/rules.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as talkScenarios } from './GOAL-ELAN-TALK-RESPONSE-RULES-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45718-PROOF',
  title: 'The real loop-agent tick serves a person\'s talk before the automatic turn, on every door, and keeps a tick when mail fails',
  async run(ctx) {
    const fail = (reason: string, diff: unknown) => ({ ok: false as const, reason, diff: JSON.stringify(diff) });
    const contract = await talkScenarios[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'contract'), recorder: { ...ctx.recorder, event: () => {} } });
    if (!contract.ok) return contract;

    const root = join(ctx.universeRoot, 'tick');
    const now = new Date('2026-12-12T00:00:00Z');
    const dbPath = join(root, 'mail.db');
    const open = () => new MsgStore(dbPath, { now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
    const say = (to: string, body: string) => { const s = open(); try { return s.post({ from: 'CROWN', to, body, kind: 'request', intent: 'request', refs: [ELAN_TALK_SURFACE], origin: { kind: 'human', seat: 'CROWN' } }, { dedupe: false }).id; } finally { s.close(); } };
    const auto = (to: string) => { const s = open(); try { s.post({ from: 'OP', to, body: '자동 점검', kind: 'request' }, { dedupe: false }); } finally { s.close(); } };
    const lastTick = (id: string) => JSON.parse(readFileSync(join(root, 'loop-agents', id, 'last-tick.json'), 'utf8'));
    let prList = 0;
    const printed: string[] = [];
    const openInbox = () => {
      const store = open();
      return { store, close: () => store.close() };
    };
    const base: Partial<CoordinatorTickPorts> = {
      stateRoot: root, now,
      agentPorts: async (card) => ({ memory: fileAgentMemory(root, card.id, card.supervisor),
        llm: { complete: async () => ({ text: JSON.stringify({ reply: '착지 열차 정상입니다', actions: [{ cmd: 'note', text: 'x' }] }), model: 'stub' }) },
        post: () => 1, beat: () => {}, close: () => {} }) as never,
      loadBody: async (_id, env) => createTrainManagerBody(env, { readLedger: () => readLedger(root), listPrs: async () => { prList += 1; return []; }, policy: () => null, post: () => null }),
      nodeRunners: () => ({ 'risk-report.respond': async () => 'ok' as const }),
      replacedTab: () => null,
      inboxPass: (id, o) => liveOwnInboxPass(id, { ...o, openStore: openInbox }),
      flushSpeakers: async () => {},
      staleSec: () => undefined,
      mail: () => {},
      print: (_v, _json, text) => { printed.push(text); },
      setExitCode: () => {},
      talkStore: () => open(),
    };
    const tick = async (id: string, ports: Partial<CoordinatorTickPorts>) => {
      const prev = process.env.ELANOUS_STATE_DIR;
      process.env.ELANOUS_STATE_DIR = root;
      try { return await runCoordinatorTickCli({ id }, ports) as Record<string, unknown> | undefined; }
      finally { if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev; }
    };

    // ① v2 card door
    auto('TRAIN-MANAGER');
    const asked = say('TRAIN-MANAGER', '착지 열차 지금 어때?');
    const served = await tick('train-manager', base);
    const onDisk = lastTick('train-manager');
    const s = open();
    const reply = s.list('CROWN', 0, 50).find(m => m.from === 'TRAIN-MANAGER' && m.replyTo === asked);
    s.close();
    ctx.recorder.event('card.talk-first', { served, onDisk, prList, reply: reply?.body });
    if (served?.talk !== 'served' || onDisk.talk !== 'served' || onDisk.automatic !== 'deferred') return fail('card door: the talk mail must take the tick (last-tick.json talk served · automatic deferred)', { served, onDisk });
    // the automatic turn did not run: no supervisor tick record (level) on disk, and the automatic mail still waits
    const waiting = (() => { const w = open(); try { return w.list('TRAIN-MANAGER', 0, 50).filter(m => m.from === 'OP' && !w.list('OP', 0, 50).some(r => r.replyTo === m.id)).length; } finally { w.close(); } })();
    if ('level' in onDisk || waiting !== 1) return fail('card door: the automatic tick must be deferred while a person waits', { onDisk, waiting });
    const before = prList;
    if (!reply) return fail('card door: the person gets a reply_to answer from the real inbox pass', { asked });
    if (reply.body.includes('note')) return fail('a talk answer carries words only — no voice actions', reply.body);
    const next = await tick('train-manager', base);
    if (!next || !('level' in next) || prList === before) return fail('card door: with no talk waiting the next tick runs the automatic body', { next, prList, before });

    // ③ the inbox pass throws after the automatic tick ran
    const thrown = await tick('train-manager', { ...base, inboxPass: async () => { throw new Error('inbox store locked'); } });
    const keep = lastTick('train-manager');
    ctx.recorder.event('card.inbox-throws', { thrown, keep });
    if (!thrown || !('level' in thrown) || thrown.error || !('level' in keep)) return fail('an inbox failure must not turn the tick into a failure (best-effort mail)', { thrown, keep });

    // ② listed v3 door (bottleneck-doctor has agent.yaml only)
    const doctor = 'BOTTLENECK-DOCTOR';
    auto(doctor);
    const questionId = say(doctor, '병목 어디야?');
    let automatic = 0;
    const inboxAgents: string[] = [];
    const listed = await tick('bottleneck-doctor', {
      ...base,
      loadCard: () => null,
      talkStore: open,
      inboxPass: (id, options) => liveOwnInboxPass(id, {
        ...options,
        openStore: () => {
          inboxAgents.push(id);
          return openInbox();
        },
      }),
      listedVoice: () => async () => ({ reply: '부하 정상', refs: [], folded: false }),
      listedRunners: { 'bottleneck-doctor.diagnose': async () => { automatic++; throw new Error('unexpected automatic turn'); } } });
    const listedDisk = lastTick('bottleneck-doctor');
    const mail = open();
    try {
      const answers = mail.list('CROWN', 0, 50).filter(m => m.from === doctor && m.replyTo === questionId);
      ctx.recorder.event('listed.talk-first', { listed, listedDisk, automatic, answers: answers.length });
      if (inboxAgents.length !== 1 || inboxAgents[0] !== 'bottleneck-doctor')
        return fail('listed door: the live inbox pass must open the isolated mailbox once', { inboxAgents, questionId, answers });
      if (answers.length !== 1 || !answers[0]?.body.includes('부하 정상') || mail.list('OP', 0, 50).some(m => m.from === doctor))
        return fail('listed door: only the human mail gets a linked answer', { questionId, answers });
      if (automatic || listed?.talk !== 'served' || listedDisk.talk !== 'served' || listedDisk.automatic !== 'deferred' || 'nodes' in listedDisk)
        return fail('listed door: automatic body must not run', { automatic, listed, listedDisk });
    } finally { mail.close(); }
    return { ok: true };
  },
}];
