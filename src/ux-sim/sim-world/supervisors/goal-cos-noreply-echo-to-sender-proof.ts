// GOAL-COS-NOREPLY-ECHO-TO-SENDER-PROOF — COS reassigns unanswered alerts when recipient is unavailable (TC) or ack fails (HAND-CC) without echoing to OP
import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readIntake } from '../../../kit/cos-capacity/live.js';
import { readIncidents } from '../../../kit/incident/index.js';
import { recordReadbackFailuresConcurrent } from '../../../nexus/api/readback-incident-fold.js';
import { capacityGraphStep, runCapacitySupervisor } from '../../../kit/cos-capacity/supervisor.js';
import { liveIncidentIo, postIncidentMail } from '../../../kit/incident/live.js';
import { UNANSWERED_REF } from '../../../kit/mail-door/prescription-mail.js';
import { loadOwnerBodyPolicy, proxyKeys } from '../../../kit/owner-body/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createMailQueueBody, liveMailQueueDeps } from '../../../loop-agent/v3/mail-queue-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { buildFederationLadder } from '../../../msg/hand-raise-ladder.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-COS-NOREPLY-ECHO-TO-SENDER-PROOF',
    title: 'COS reassigns unanswered alerts when recipient is unavailable (TC) or ack fails (HAND-CC) without echoing to OP',
    async run(ctx) {
      const root = ctx.universeRoot;
      const storePath = join(root, 'msg', 'messages.db');
      mkdirSync(join(root, 'msg'), { recursive: true });
      const baseMs = Date.parse('2026-12-18T13:15:00.000Z') + ctx.seed * 60_000;
      let now = new Date(baseMs);
      const open = () => new MsgStore(storePath, { now: () => now, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });

      // Mark DSP as live/ticking so owner-body resolves HAND-CC-1 -> DSP; TC remains observe-only.
      mkdirSync(join(root, 'loop-agents', 'dsp'), { recursive: true });
      writeFileSync(join(root, 'loop-agents', 'dsp', 'last-tick.json'), JSON.stringify({ at: now.toISOString() }));

      const deadline = new Date(baseMs + 60 * 60_000);
      let tcAskId = 0;
      let handAskId = 0;
      {
        const s = open();
        try {
          tcAskId = s.post({
            from: 'OP', to: 'TC', kind: 'request', intent: 'request', needsAck: true,
            deadlineAt: deadline.toISOString(), body: 'Diagnose pipeline bottleneck',
          }, { dedupe: false }).id;
          handAskId = s.post({
            from: 'OP', to: 'HAND-CC-1', kind: 'request', intent: 'request', needsAck: true,
            deadlineAt: deadline.toISOString(), body: 'Apply fix to cell',
          }, { dedupe: false }).id;
          // Explicit ack failure receipt for HAND-CC-1
          s.db.query(`INSERT INTO msg_receipts (message_id, recipient, state, source, at) VALUES (?, ?, 'rejected', 'cli', ?)`)
            .run(handAskId, 'HAND-CC-1', now.toISOString());
        } finally {
          s.close();
        }
      }

      // Advance past deadline and run real steward-mail (COS) tick
      now = new Date(deadline.getTime() + 5 * 60_000);
      writeFileSync(join(root, 'loop-agents', 'dsp', 'last-tick.json'), JSON.stringify({ at: now.toISOString() }));

      const card = loadCard('steward-mail');
      const env = { stateRoot: root, card };
      const ladder = buildFederationLadder({ spaces: [{ coordinator: 'OP', seats: ['OP', 'COS', 'TC', 'DSP', 'HAND-CC-1', 'CLAUDE-OP-PROXY'] }] });
      const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), beat: () => undefined, post: () => 1 };
      const live = liveMailQueueDeps(env, { storePath, ladder });
      const runCosTick = async () => {
        const body = createMailQueueBody(env, {
          ...live,
          stewardTick: async () => null,
          jev: async () => null,
          recommend: async () => null,
          pointer: () => null,
          crownItems: () => [],
          routing: () => null,
          calibration: () => null,
          clock: () => now.getTime(),
        });
        return supervisorTick(card, body, ports, now);
      };

      await runCosTick();
      // E1: repeated tick must be idempotent (no duplicate reassignments)
      now = new Date(now.getTime() + 60_000);
      await runCosTick();

      const s = open();
      let opEchoes = 0;
      let dspReassigned = 0;
      let proxyReassigned = 0;
      try {
        opEchoes = s.list('OP', 0, 100, { includeAcked: true })
          .filter(m => m.refs?.includes(UNANSWERED_REF)).length;
        dspReassigned = s.list('DSP', 0, 100, { includeAcked: true })
          .filter(m => m.refs?.includes('cos:unanswered:reassign') && m.refs?.includes(`msg:${handAskId}`)).length;
        proxyReassigned = s.list('CLAUDE-OP-PROXY', 0, 100, { includeAcked: true })
          .filter(m => m.refs?.includes('cos:unanswered:reassign') && m.refs?.includes(`msg:${tcAskId}`)).length;
      } finally {
        s.close();
      }

      if (opEchoes !== 0) {
        return simWorldFailure('echoed-to-sender', `expected 0 OP unanswered echoes, got ${opEchoes}`);
      }
      if (dspReassigned !== 1) {
        return simWorldFailure('hand-cc-not-reassigned', `expected 1 DSP reassignment for HAND-CC-1, got ${dspReassigned}`);
      }
      if (proxyReassigned !== 1) {
        return simWorldFailure('tc-not-reassigned', `expected 1 CLAUDE-OP-PROXY reassignment for TC, got ${proxyReassigned}`);
      }
      const pKeys = proxyKeys(root, loadOwnerBodyPolicy());
      assert.equal(pKeys.size, 1, 'proxy-requests.jsonl must record 1 proxy request for TC');

      // Establish parent readback incidents in the same universe, using the real mail door.
      const foldMail = open();
      const foldIo = liveIncidentIo(root, Object.assign(
        (key: string, to: string, body: string, meta?: Parameters<typeof postIncidentMail>[1]['meta']) =>
          postIncidentMail(foldMail, { from: 'WATCH', key, to, body, ...(meta ? { meta } : {}) }).id,
        { from: 'WATCH' },
      ), { now: () => now });
      assert.ok(foldIo);
      try {
        const initialFold = await recordReadbackFailuresConcurrent(foldIo, [
          { action: 'wake', target: 'HAND-A', owner: 'OP', by: 'WATCH', detail: 'First failure' },
          { action: 'wake', target: 'HAND-B', owner: 'OP', by: 'WATCH', detail: 'Different target' },
        ], now);
        assert.equal(initialFold.openedCount, 2, 'parent incidents exist before W2');
      } finally { foldMail.close(); }

      // Backlog observation checks:
      // 1) intakeSender carries real sender ('WATCH'), not 'INCIDENT'
      // 2) ownerless ORG-SENSOR intake row gets SLA due so inspection is non-zero
      const msgStore = open();
      try {
        const io = liveIncidentIo(
          root,
          Object.assign(
            (key: string, to: string, body: string, meta?: Parameters<typeof postIncidentMail>[1]['meta']) =>
              postIncidentMail(msgStore, { from: 'WATCH', key, to, body, ...(meta ? { meta } : {}) }).id,
            { from: 'WATCH' },
          ),
          { now: () => now },
        );
        assert.ok(io?.notify, 'liveIncidentIo must initialize');
        io.notify({
          kind: 'mail',
          to: 'OP',
          role: 'owner',
          key: 'no-such-incident-kind:1',
          body: 'synthetic ownerless signal',
          dedupeKey: `ownerless-proof-${ctx.seed}`,
          mailKind: 'event',
          actionRequired: false,
          threadRef: 'incident:no-such-incident-kind:1',
        });
      } finally {
        msgStore.close();
      }

      const intakeRows = readIntake(root);
      assert.equal(intakeRows.length, 1);
      assert.equal(intakeRows[0]?.sender, 'WATCH');
      assert.equal(intakeRows[0]?.owner, 'ORG-SENSOR');
      assert.ok(intakeRows[0]?.due !== undefined, 'ORG-SENSOR intake row must have a due SLA');

      const due = intakeRows[0]!.due!;
      assert.equal(runCapacitySupervisor(root, 'verify', due - 1).missing, 0, 'no missed response before deadline');
      let deliveredWithoutResponse = -1;
      const delivery = open();
      try {
        const original = delivery.findByProvenanceKey(`ownerless-proof-${ctx.seed}`);
        assert.ok(original, 'ownerless sensor delivery exists');
        delivery.recordReceipt({ messageId: original.id, recipient: 'ORG-SENSOR', state: 'delivered', source: 'cli' });
        const inspectAfterDelivery = runCapacitySupervisor(root, 'verify', due);
        deliveredWithoutResponse = inspectAfterDelivery.missing;
        assert.equal(inspectAfterDelivery.missing, 1, 'delivery alone is not a sensor response');
        now = new Date(due + 1);
        delivery.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', intent: 'info', body: 'Late sensor response', replyTo: original.id, result: { state: 'done', summary: 'Handled' } });
      } finally { delivery.close(); }
      const inspectAfterSla = runCapacitySupervisor(root, 'verify', due + 1);
      assert.equal(inspectAfterSla.missing, 1, 'late sensor response does not erase the missed deadline');
      assert.deepEqual([deliveredWithoutResponse, inspectAfterSla.missing], [1, 1], 'delivery only and late response both remain detectable');
      const timelyRoot = join(root, 'timely-sensor');
      let timelyNow = new Date(baseMs);
      const timelyStore = new MsgStore(join(timelyRoot, 'msg', 'messages.db'), { now: () => timelyNow, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
      try {
        const io = liveIncidentIo(timelyRoot, Object.assign(
          (key: string, to: string, body: string, meta?: Parameters<typeof postIncidentMail>[1]['meta']) => postIncidentMail(timelyStore, { from: 'WATCH', key, to, body, meta }).id,
          { from: 'WATCH' },
        ), { now: () => timelyNow });
        assert.ok(io?.notify);
        io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: 'unknown-timely:1', body: 'ownerless timely', dedupeKey: 'timely-sensor', mailKind: 'event', actionRequired: false, threadRef: 'incident:unknown-timely:1' });
        const timelyRow = readIntake(timelyRoot)[0]!;
        const original = timelyStore.findByProvenanceKey('timely-sensor');
        assert.ok(original);
        assert.ok(timelyRow.due !== undefined);
        timelyNow = new Date(timelyRow.due - 1);
        timelyStore.post({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', intent: 'info', body: 'Received', replyTo: original.id }, { dedupe: false });
        assert.equal(runCapacitySupervisor(timelyRoot, 'verify', timelyRow.due).missing, 1, 'unstructured reply is not a handling result');
        timelyStore.append({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', intent: 'info', body: 'Timely response', replyTo: original.id, result: { state: 'done', summary: 'Handled' } });
        assert.equal(runCapacitySupervisor(timelyRoot, 'verify', timelyRow.due).missing, 0, 'timely sensor response satisfies its deadline');
      } finally { timelyStore.close(); }
      for (const response of ['receipt', 'assignment'] as const) {
        const responseRoot = join(root, `handling-${response}`);
        let responseNow = new Date(baseMs);
        const responseStore = new MsgStore(join(responseRoot, 'msg', 'messages.db'), { now: () => responseNow, addressBook: null, cosDoor: null, batonDir: null, incidentStateRoot: null });
        try {
          const io = liveIncidentIo(responseRoot, (key, to, body, meta) => postIncidentMail(responseStore, { key, from: 'WATCH', to, body, meta }), { now: () => responseNow });
          assert.ok(io?.notify);
          io.notify({ kind: 'mail', to: 'OP', role: 'owner', key: `unknown-${response}:1`, body: 'ownerless handling', dedupeKey: response, mailKind: 'request', actionRequired: true, threadRef: `incident:unknown-${response}:1` });
          const row = readIntake(responseRoot)[0];
          const original = responseStore.findByProvenanceKey(response);
          assert.ok(row?.due !== undefined && original);
          responseNow = new Date(row.due - 1);
          if (response === 'receipt') {
            assert.equal(responseStore.recordReceipt({ messageId: original.id, recipient: 'ORG-SENSOR', state: 'done', source: 'cli', evidence: 'Handled' }).recorded, true);
          } else {
            responseStore.post({ from: 'ORG-SENSOR', to: 'WATCH', kind: 'reply', verb: 'decide', body: 'GUARDIAN will handle this', replyTo: original.id, refs: ['hand-owner:GUARDIAN', `hand-deadline:${new Date(row.due + 60_000).toISOString()}`] }, { dedupe: false });
          }
          assert.equal(runCapacitySupervisor(responseRoot, 'verify', row.due).missing, 0, `timely ${response} handles ownerless intake`);
        } finally { responseStore.close(); }
      }
      capacityGraphStep(root, 'verify');
      assert.ok(existsSync(join(root, 'cos', 'inspection.json')), 'cos/inspection.json must be written');
      const inspection = JSON.parse(readFileSync(join(root, 'cos', 'inspection.json'), 'utf8')) as { missing?: number };
      assert.ok(typeof inspection.missing === 'number', 'inspection.json must contain numeric missing count');

      // Re-run both parent paths after W2 against the same incident and message stores.
      await runCosTick();
      const afterMail = open();
      try {
        const afterIo = liveIncidentIo(root, Object.assign(
          (key: string, to: string, body: string, meta?: Parameters<typeof postIncidentMail>[1]['meta']) =>
            postIncidentMail(afterMail, { from: 'WATCH', key, to, body, ...(meta ? { meta } : {}) }).id,
          { from: 'WATCH' },
        ), { now: () => now });
        assert.ok(afterIo);
        const repeatedFold = await recordReadbackFailuresConcurrent(afterIo, [
          { action: 'wake', target: 'hand-a', owner: 'OP', by: 'WATCH', detail: 'Repeated failure' },
        ], now);
        const afterOp = afterMail.list('OP', 0, 100, { includeAcked: true }).filter(m => m.refs?.includes(UNANSWERED_REF)).length;
        const afterDsp = afterMail.list('DSP', 0, 100, { includeAcked: true }).filter(m => m.refs?.includes('cos:unanswered:reassign') && m.refs?.includes(`msg:${handAskId}`)).length;
        const afterProxy = afterMail.list('CLAUDE-OP-PROXY', 0, 100, { includeAcked: true }).filter(m => m.refs?.includes('cos:unanswered:reassign') && m.refs?.includes(`msg:${tcAskId}`)).length;
        const afterFold = readIncidents(afterIo).filter(i => i.key.startsWith('readback:wake:')).map(i => [i.key, i.meta.count]).sort();
        assert.deepEqual([afterOp, afterDsp, afterProxy, proxyKeys(root, loadOwnerBodyPolicy()).size, repeatedFold.openedCount, repeatedFold.mergedCount, afterFold], [0, 1, 1, 1, 0, 1, [['readback:wake:HAND-A', 2], ['readback:wake:HAND-B', 1]]], 'parent COS and readback fold survive W2 in the same universe');
      } finally { afterMail.close(); }

      ctx.recorder.event('simkit.metric', {
        tasks: 3,
        completed: 3,
        hints: 0,
        calls: 2,
        costUsd: 0,
        timeMs: 6000,
      });
      ctx.recorder.event('cos.noreply.proof', {
        opEchoes,
        dspReassigned,
        proxyReassigned,
        intakeSender: intakeRows[0]?.sender,
        orgSensorMissing: inspectAfterSla.missing,
      });
      return { ok: true };
    },
  },
];
