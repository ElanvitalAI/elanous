import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { routeAtEntrance, type EntranceEnvelope, type EntranceOptions } from '../../../kit/mail-route/entrance.js';
import { appendQuestionKpi, loadQuestionPolicy, readQuestionKpi } from '../../../kit/mail-route/question-policy.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { dispatchMsgPost } from '../../../skills/tools/ops-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIL-AUTORULE-FALSE-POSITIVE',
  title: 'Deliver informational mail intact and measure auto-rule false positives',
  async run(ctx) {
    const directory = join(ctx.universeRoot, 'mail-autorule-false-positive');
    mkdirSync(directory, { recursive: true });
    const questionPolicy = loadQuestionPolicy();
    if (!questionPolicy.ok) throw new Error('Could not load the shipped question routing policy');
    const policy = questionPolicy.policy;
    const rule = 'coordinator-cell-pool-release';
    const target = 'OP';
    const body = 'Decision bundle: pool release is complete. The decision log includes “who owns which cell?”';
    const envelope = { from: 'SIM-ASKER', to: target, kind: 'info', body };
    const db = join(directory, 'messages.db');
    const posted = await dispatchMsgPost(envelope, {
      openStore: () => new MsgStore(db),
      questionPolicy,
      questionLedgerDir: directory,
    });
    ctx.recorder.event('mail.autorule.delivery', { recipient: posted.message?.to, policyBatched: Boolean(posted.policyBatched) });
    if (!posted.ok || posted.policyBatched || posted.message?.to !== target || posted.message.kind !== 'info' || posted.message.body !== body) {
      throw new Error('The informational decision bundle did not reach its original recipient intact');
    }

    const options: EntranceOptions = {
      questionPolicy, questionLedgerDir: directory, questionJev: null,
      classifyHand: null, cells: null, parentOf: null, upwardPolicy: null, upwardLadder: null, isLive: () => true,
    };
    for (const kind of ['info', 'question', 'request']) {
      const probe: EntranceEnvelope = {
        from: 'SIM-ASKER', to: target, body, kind, refs: [`policy-shape:${rule}`],
      };
      const moves = await routeAtEntrance(probe, options);
      ctx.recorder.event('mail.autorule.routing', { kind, recipient: probe.to, rule: moves[0]?.rule });
      if (kind === 'info') {
        if (moves.length || probe.to !== target || probe.body !== body) throw new Error('A structured ref redirected informational mail');
      } else if (moves.length !== 1 || moves[0]?.kind !== 'policy-batch' || moves[0]?.rule !== rule || probe.to !== policy.batch.to) {
        throw new Error(`The eligible ${kind} did not reach the policy batch`);
      }
    }

    const current = readQuestionKpi(directory, policy);
    if (!appendQuestionKpi(directory, policy.kpi.ledger, { at: current.at, action: 'enforce', rule, kind: 'info' })) {
      throw new Error('Could not seed a historical false positive');
    }
    const historical = readQuestionKpi(directory, policy);
    ctx.recorder.event('mail.autorule.kpi', { current, historical });
    if (current.enforced !== 2 || current.gaps !== 0 || current.autoRuleFalsePositives !== 0 ||
        current.autoRuleFalsePositivesPrevented !== 1 || historical.autoRuleFalsePositives !== 1) {
      throw new Error('The KPI did not distinguish enforced rules from prevented and historical false positives');
    }
    return { ok: true };
  },
}];
