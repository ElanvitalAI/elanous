// Done when: the prescription commitment, deadline and verification condition are persisted in the ledger.
// Done when: an overdue unfulfilled prescription automatically invokes DSP or the run doctor.
// Done when: posting mail alone does not mark the prescription complete.
import { join } from 'node:path';
import { CommitmentLedger } from '../../../commitment/ledger.js';
import { loadHygienePolicy, sweepHygiene } from '../../../commitment/hygiene.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { loadIncidentPolicy, raise } from '../../../kit/incident/index.js';
import { armMessageFollowUp } from '../../../msg/msg-follow-up.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { evaluateWaker, listWakers, type SelfTimerDeps } from '../../../msg/self-timer-watch.js';
import { dispatchMsgPost } from '../../../skills/tools/ops-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OP-PRESCRIPTION-UNFULFILLED',
  title: 'OP prescriptions persist as commitments and overdue work triggers recovery',
  async run(ctx) {
    let clock = Date.now();
    const ledger = new CommitmentLedger({ root: join(ctx.universeRoot, 'commitments'), now: () => new Date(clock) });
    const notices: string[] = [];
    const timer: SelfTimerDeps = {
      root: join(ctx.universeRoot, 'wakers'), ledger, now: () => new Date(clock),
      probes: { mailReplied: async () => false, prMerged: async () => false, reviewArrived: async () => false, fileExists: async () => false },
      postNotice: async (seat, body) => { notices.push(`${seat}:${body}`); return 1; },
    };
    const body = 'Assign a hand, update the RES address book, and resume the blocked hand';
    const posted = await dispatchMsgPost({ from: 'OP', to: 'TC', body, intent: 'request', watch: 'pr-merged:12345' }, {
      openStore: () => new MsgStore(join(ctx.universeRoot, 'messages.db')),
      followUp: (message, pr, _deps, watch) => armMessageFollowUp(message, pr, { ledger, timer, launch: async () => {} }, watch),
    });
    if (!posted.ok || !posted.message || !posted.followUp || 'error' in posted.followUp) {
      return { ok: false, diff: `message dispatch failed: ${JSON.stringify(posted)}` };
    }
    const entry = ledger.listOpen('OP')[0];
    const waker = listWakers('OP', timer)[0];
    ctx.recorder.event('prescription.ledger', { message: posted.message.body, entry: entry ?? null, waker: waker ?? null });
    const contentRecorded = entry?.text === body;
    const checkAt = entry?.checkAt ? Date.parse(entry.checkAt) : NaN;
    const contractRecorded = entry?.assignee === 'TC' && checkAt >= clock + 7_200_000 && checkAt <= clock + 7_205_000 && entry.doneWhen === 'pr-merged:12345';
    const persisted = contentRecorded && contractRecorded;
    const openAfterMail = entry?.status === 'open';
    clock += 121 * 60_000;
    const expiry = waker ? await evaluateWaker('OP', waker.id, timer) : null;
    const policy = loadHygienePolicy();
    if (!policy) throw new Error('commitment hygiene policy unavailable');
    const incidentPolicy = loadIncidentPolicy().policy;
    if (!incidentPolicy) throw new Error('incident policy unavailable');
    const nudgeRecipients: string[] = [];
    const incidentIo = { stateRoot: ctx.universeRoot, policy: incidentPolicy };
    const sweep = () => sweepHygiene('OP', { ledger, policy, nowMs: clock,
      post: m => { nudgeRecipients.push(m.to); return 1; },
      raise: i => raise(incidentIo, i, new Date(clock)).outcome,
    });
    const firstSweep = sweep();
    clock += 121 * 60_000;
    const secondSweep = sweep();
    const cases = readCases(ctx.universeRoot, incidentPolicy.domain);
    const actions = cases.filter(c => c.id === 'commitment-overdue:OP:TC')
      .flatMap(c => c.history.filter(h => !h.note && h.state === 'acting' && (h.by === 'DSP' || h.by === 'RUN-DOCTOR')));
    ctx.recorder.event('prescription.overdue', { expiry, notices, firstSweep, secondSweep, nudgeRecipients, cases, actions, status: ledger.listOpen('OP')[0]?.status ?? null });
    const recovery = actions.length > 0;
    ctx.recorder.event('prescription.checks', { persisted, recovery, openAfterMail });
    if (!contentRecorded) return { ok: false, diff: 'prescription commitment content is not recorded in the ledger', reason: 'prescription commitment content is not recorded in the ledger' };
    if (!contractRecorded) return { ok: false, diff: 'prescription owner, deadline, or verification condition is not recorded', reason: 'prescription owner, deadline, or verification condition is not recorded' };
    if (!recovery) return { ok: false, diff: 'overdue prescription does not invoke DSP or run doctor', reason: 'overdue prescription does not invoke DSP or run doctor' };
    if (!openAfterMail) return { ok: false, diff: 'mail alone marked the prescription complete', reason: 'mail alone marked the prescription complete' };
    return { ok: true };
  },
}];

if (import.meta.main && process.env.NODE_ENV === 'test') {
  const { test, expect } = await import('bun:test');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { createSimWorldRecorder } = await import('../recorder.js');
  test('records the prescription, expiry and mail-only observations', async () => {
    const root = mkdtempSync(join(tmpdir(), 'op-prescription-scene-'));
    try {
      const recorded = new Map<string, Readonly<Record<string, unknown>>>();
      const recorder = createSimWorldRecorder({ dir: root, world: 'ops/OP-PRESCRIPTION-UNFULFILLED', scenario: 'OP-PRESCRIPTION-UNFULFILLED', engine: 'legacy', seed: 1 });
      await simWorldScenarios[0]!.run({
        world: 'ops/OP-PRESCRIPTION-UNFULFILLED', scenarioId: 'OP-PRESCRIPTION-UNFULFILLED', seed: 1,
        engine: 'legacy', universeRoot: root, random: () => 0.5,
        device: () => { throw new Error('unexpected device'); },
        recorder: { ...recorder, event: (kind, data = {}) => { recorded.set(kind, data); recorder.event(kind, data); } },
        readProduct: () => { throw new Error('Unexpected product read'); },
      });
      expect(recorded.get('prescription.ledger')?.message).toStartWith('Assign a hand, update the RES address book, and resume the blocked hand');
      expect(recorded.get('prescription.overdue')?.expiry).toMatchObject({ outcome: 'expired', waker: { status: 'expired' } });
      expect(recorded.get('prescription.checks')).toMatchObject({ openAfterMail: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
