import { join } from 'node:path';
import { HandMissionWrapper, defaultPilotHandPair, type FederationMailItem, type HandMissionWrapPorts, type HandWorkerSnapshot } from '../../../agent-mission/hand-mission-wrap.js';
import { createMissionOutStore, type MissionAgent, type MissionReplyMessageFields } from '../../../agent-mission/mission-out.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-MISSION-WRAP-PILOT',
  title: 'Mission-wrapped hands consume mail with ordered receipts',
  async run(ctx) {
    const equal = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('hand-mission-wrap.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const make = (seat: string, agent: MissionAgent, suffix: string, host = 'local') => {
      const inbox: FederationMailItem[] = [];
      const acks: number[] = [];
      const sent: Array<{ mission: string; text: string; fields: MissionReplyMessageFields; sequence: number }> = [];
      const replies: Array<{ from: string; to: string; replyTo: number; body: string; kind: string }> = [];
      let worker: HandWorkerSnapshot = { state: 'idle', hostHealthy: true };
      let sequence = 0;
      let readFails = false;
      let writeFails = false;
      let duplicateSequence = false;
      const ports: HandMissionWrapPorts = {
        fetchMail: (target, after) => { if (readFails) throw new Error('injected read failure'); return inbox.filter(m => m.to === target && m.id > after); },
        ackMail: (_target, id) => { acks.push(id); },
        postReply: msg => { replies.push(msg); return 9001; },
        workerState: () => worker,
        sendMissionReply: (mission, text, fields) => {
          if (writeFails) return { accepted: false, reason: 'injected write failure' };
          if (!duplicateSequence || sequence === 0) sequence += 1;
          sent.push({ mission, text, fields, sequence }); return { accepted: true, sequence };
        },
        respawnMission: () => ({ missionId: 'mission-resumed' }),
      };
      const options = { seatId: seat, agent, host, missionId: 'mission-original', statePath: join(ctx.universeRoot, `${suffix}.json`), ports };
      const add = (id: number, body = 'work', kind: FederationMailItem['kind'] = 'request') => inbox.push({ id, from: 'dispatch', to: seat, kind, body, priority: 'P1', deadline: 'tomorrow', createdAt: 'synthetic' });
      return { acks, sent, replies, options, add, worker: (v: HandWorkerSnapshot) => { worker = v; }, readFailure: (v: boolean) => { readFails = v; }, writeFailure: (v: boolean) => { writeFails = v; }, duplicateSequence: () => { duplicateSequence = true; } };
    };
    try {
      equal('pilot pair', defaultPilotHandPair(), [{ seatId: 'pilot-agy-1', agent: 'agy', host: 'local' }, { seatId: 'pilot-claude-1', agent: 'claude', host: 'local' }]);
      const h = make('pilot-agy-1', 'agy', 'main');
      let wrap = new HandMissionWrapper(h.options);
      h.add(1); h.worker({ state: 'working' });
      const mid = await wrap.tick(0);
      equal('mid-turn', [mid.workerState, mid.deferredReason, mid.pendingCount, h.acks], ['working', 'mid-turn-working', 1, []]);
      h.worker({ state: 'idle' });
      const accepted = await wrap.tick(1);
      equal('accepted receipt', [accepted.workerState, accepted.delivered], ['idle', [{ mailId: 1, sequence: 1 }]]);
      equal('mission reply target and acceptance sequence', [h.sent[0]?.mission, h.sent[0]?.sequence], ['mission-original', 1]);
      equal('mission reply fields', h.sent[0]?.fields, { kind: 'request', deadline: 'tomorrow', priority: 'P1', replyTo: 1, who: 'pilot-agy-1', what: 'dispatch#1', lineType: 'ask', source: 'federation-mail:pilot-agy-1' });
      equal('reply confirmation', await wrap.confirmReply({ mailId: 1, sequence: 1, replyBody: 'done' }), { ok: true, replyMsgId: 9001 });
      equal('reply path and parent identity', h.replies, [{ from: 'pilot-agy-1', to: 'dispatch', replyTo: 1, body: 'done', kind: 'reply' }]);
      h.add(2, 'information', 'status'); h.add(3);
      h.worker({ state: 'needs-approval' });
      const approval = await wrap.tick(2);
      equal('info vs request and approval', [approval.autoConsumed, approval.deferredReason, h.acks], [1, 'needs-approval', [1, 2]]);
      h.worker({ state: 'idle' });
      equal('approval clears', (await wrap.tick(3)).delivered, [{ mailId: 3, sequence: 2 }]);
      h.worker({ state: 'stalled' });
      const stalled = await wrap.tick(4);
      equal('stall crash', [stalled.workerState, stalled.respawned, stalled.pendingCount, stalled.inFlightCount], ['stalled', true, 1, 0]);
      wrap = new HandMissionWrapper(h.options);
      h.worker({ state: 'idle' });
      equal('parent restart rail', (await wrap.tick(5)).delivered, [{ mailId: 3, sequence: 3 }]);
      equal('stale sequence refused', (await wrap.confirmReply({ mailId: 3, sequence: 2, replyBody: 'stale' })).ok, false);
      equal('resumed reply', (await wrap.confirmReply({ mailId: 3, sequence: 3, replyBody: 'done' })).ok, true);
      const snapshot = wrap.snapshotState();
      equal('restart no omissions or duplicates', [snapshot.consumedIds, snapshot.lastAcceptedSequence, h.acks], [[1, 2, 3], 3, [1, 2, 3]]);
      let emptyReplyError = '';
      try { await createMissionOutStore(ctx.universeRoot).reply('synthetic-mission', ''); } catch (error) { emptyReplyError = (error as Error).message; }
      equal('real mission reply rejects empty input', emptyReplyError, 'reply 본문이 비었습니다');
      const cliAgents: MissionAgent[] = ['agy', 'claude', 'codex'];
      for (const agent of cliAgents) {
        const c = make(`pilot-${agent}-1`, agent, `cli-${agent}`); c.add(1, '');
        const w = new HandMissionWrapper(c.options);
        equal(`three-cli ${agent}`, (await w.tick(0)).delivered, [{ mailId: 1, sequence: 1 }]);
        equal(`three-cli field ${agent}`, c.sent[0]?.fields.agent ?? null, agent === 'agy' ? null : agent);
        equal(`empty input ${agent}`, c.sent[0]?.text, '');
      }
      const failure = make('pilot-claude-1', 'claude', 'failure'); failure.add(1, 'x'.repeat(65536));
      const fw = new HandMissionWrapper(failure.options); failure.readFailure(true);
      let readError = ''; try { await fw.tick(0); } catch (e) { readError = (e as Error).message; }
      equal('mail read failure', [readError, failure.acks], ['injected read failure', []]);
      failure.readFailure(false); failure.writeFailure(true);
      const rejected = await fw.tick(1);
      equal('mission write failure', [rejected.pendingCount, rejected.deferredReason, failure.acks], [1, 'mission-reply-rejected:injected write failure', []]);
      failure.writeFailure(false);
      equal('retry large input', [(await fw.tick(2)).delivered, failure.sent[0]?.text.length], [[{ mailId: 1, sequence: 1 }], 65536]);
      equal('failure retry consumption receipt', [(await fw.confirmReply({ mailId: 1, sequence: 1, replyBody: 'done' })).ok, failure.acks, fw.snapshotState().consumedIds], [true, [1], [1]]);
      const remote = make('remote', 'agy', 'remote', 'sim-host-a'); remote.add(1); remote.worker({ state: 'idle', hostHealthy: false });
      const rw = new HandMissionWrapper(remote.options);
      equal('remote host down', [(await rw.tick(0)).deferredReason, remote.acks], ['remote-host-unhealthy:sim-host-a', []]);
      remote.worker({ state: 'idle', hostHealthy: true });
      equal('remote host recovered', (await rw.tick(1)).delivered, [{ mailId: 1, sequence: 1 }]);
      const concurrent = ['agy', 'claude', 'codex'].map((agent, i) => {
        const x = make(`seat-${i}`, agent as MissionAgent, `concurrent-${i}`);
        for (let id = 1; id <= 8; id++) x.add(id);
        return { x, w: new HandMissionWrapper(x.options) };
      });
      await Promise.all(concurrent.map(async ({ x, w }) => {
        const deliveries = [...(await w.tick(0)).delivered, ...(await w.tick(1)).delivered];
        equal(`burst ${x.options.seatId}`, deliveries, [{ mailId: 1, sequence: 1 }, { mailId: 2, sequence: 2 }, { mailId: 3, sequence: 3 }, { mailId: 4, sequence: 4 }, { mailId: 5, sequence: 5 }, { mailId: 6, sequence: 6 }, { mailId: 7, sequence: 7 }, { mailId: 8, sequence: 8 }]);
        for (const d of deliveries) await w.confirmReply({ mailId: d.mailId, sequence: d.sequence, replyBody: 'done' });
        equal(`concurrent consumption ${x.options.seatId}`, x.acks, [1, 2, 3, 4, 5, 6, 7, 8]);
      }));
      const compact = make('pilot-claude-1', 'claude', 'compact'); compact.add(1);
      const cw = new HandMissionWrapper(compact.options);
      await cw.tick(0); cw.handleContextCompact();
      equal('context compaction', [cw.snapshotState().metrics.compactionsSurvived, (await cw.confirmReply({ mailId: 1, sequence: 1, replyBody: 'done' })).ok, compact.replies[0]?.from], [1, true, 'pilot-claude-1']);
      const human = make('pilot-agy-1', 'agy', 'human'); human.add(1); human.worker({ state: 'idle', humanActive: true });
      const hw = new HandMissionWrapper(human.options);
      equal('human intervention', [(await hw.tick(0)).deferredReason, human.acks], ['human-active', []]);
      human.worker({ state: 'idle', humanActive: false });
      equal('human release', (await hw.tick(1)).delivered, [{ mailId: 1, sequence: 1 }]);
      const longevity = make('pilot-agy-1', 'agy', 'longevity');
      const lw = new HandMissionWrapper(longevity.options);
      // Synthetic longevity uses a logical clock; live throughput is a separate observation.
      for (let hour = 0; hour < 24; hour++) {
        longevity.add(hour * 2 + 1, 'status', 'status'); longevity.add(hour * 2 + 2);
        const report = await lw.tick(hour * 3600000);
        for (const delivery of report.delivered) await lw.confirmReply({ mailId: delivery.mailId, sequence: delivery.sequence, replyBody: 'done', nowMs: hour * 3600000 });
      }
      const completed = lw.snapshotState().metrics.completedReplies;
      ctx.recorder.event('hand-mission-wrap.longevity', { workload: '24 status + 24 request', clock: 'logical', completedRequests: completed });
      equal('synthetic longevity only', [longevity.acks.length, lw.snapshotState().pending.length, lw.snapshotState().inFlight.length, completed], [48, 0, 0, 24]);
      const duplicate = make('duplicate', 'agy', 'duplicate'); duplicate.add(1); duplicate.add(2); duplicate.duplicateSequence();
      const dw = new HandMissionWrapper(duplicate.options);
      equal('duplicate acceptance sequence must not be delivered', (await dw.tick(0)).delivered, [{ mailId: 1, sequence: 1 }]);
      return { ok: true };
    } catch (error) {
      const reason = (error as Error).message;
      return { ok: false, reason, diff: reason };
    }
  },
}];
