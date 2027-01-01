// URGENT-QUESTION-BREAKS-THROUGH — partial evidence: at night an owner question rings only when it ends before the morning.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { DecisionCardService } from '../../../decisions/decision-cards.js';
import { decisionNotices } from '../../../notices/decision-notices.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'URGENT-QUESTION-BREAKS-THROUGH',
  title: 'Quiet hours hold owner questions that can wait for the morning',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'urgent-question-notices');
    mkdirSync(dir, { recursive: true });
    const start = Date.parse('2026-12-28T15:00:00Z');
    const ledger = new DecisionLedger({ stateDir: dir, now: () => new Date(start), pointToBus: () => undefined, resolveVersion: () => ({ released: '0', dev: '0', codename: null }) });
    return withTrialDoor(dir, async trial => {
      trial.door.ledger.saveSettings({ computer: true, phone: true, quiet: { on: true, from: '23:00', to: '08:00' } });
      trial.beat({ zone: 'Asia/Seoul' });
      const asks = (key: string, end: string) => trial.door.happened({ key, kind: 'owner_decision', place: key, url: '/app/home/', name: 'private', only: 'phone', deadline: Date.parse(end) });
      asks('decision-1', '2026-12-28T16:00:00Z'); asks('decision-2', '2026-12-29T00:00:00Z'); // 01:00 and 09:00 in Seoul
      const rang = () => trial.sent.map(one => one.payload.tag).join(' ');
      await trial.pass();
      if (rang() !== 'decision-1') return simWorldFailure('night expected the question that ends', `night expected decision-1, saw «${rang()}»`);
      await trial.pass(8 * 3_600_000);
      if (rang() !== 'decision-1 decision-2') return simWorldFailure('morning expected the other question', `morning expected decision-1 decision-2, saw «${rang()}»`);
      trial.door.ledger.saveSettings({ computer: true, phone: true, quiet: { on: false, from: '23:00', to: '08:00' } });
      // Use a second, synchronized trial so the decision cards and the notice door share the same clock.
      const dir2 = join(ctx.universeRoot, 'urgent-question-cards');
      mkdirSync(dir2, { recursive: true });
      let at = start;
      const cardsLedger = new DecisionLedger({ stateDir: dir2, now: () => new Date(at), pointToBus: () => undefined, resolveVersion: () => ({ released: '0', dev: '0', codename: null }) });
      const result = await withTrialDoor(dir2, async t => {
        const service = new DecisionCardService({ ledger: cardsLedger, transport: decisionNotices(cardsLedger, () => new Date(at)), ownerIds: [], signer: null, now: () => new Date(at) });
        await service.tick();
        at += 1000; await t.pass(1000);
        const raise = (category: 'money' | 'security' | 'scope', hours: number) => cardsLedger.raise({ title: 'private question', category, scqa: { s: 's', c: 'c' }, options: [{ key: 'a', label: 'A', consequence: 'a' }, { key: 'b', label: 'B', consequence: 'b' }], recommendation: { option: 'a', why: 'w' }, raisedBy: { agent: 'sim' }, refs: ['tier:first_class', 'to:owner'], dueAt: new Date(at + hours * 3_600_000).toISOString() });
        const money = raise('money', 1), security = raise('security', 1), scope = raise('scope', 1), later = raise('money', 3), expired = raise('money', 0);
        await service.tick(); await t.pass();
        const urgency = (id: string) => t.sent.find(one => one.payload.tag === `decision-${id}`)?.payload.data?.urgent;
        if (urgency(money.id) !== true || urgency(security.id) !== true) return 'eligible questions expected urgent';
        for (const entry of [money, security, scope, later, expired]) if (!t.sent.some(one => one.payload.tag === `decision-${entry.id}`)) return 'expected decision notice was not delivered';
        if (urgency(scope.id) !== undefined || urgency(later.id) !== undefined || urgency(expired.id) !== undefined) return 'ineligible decisions expected normal';
        t.door.happened({ key: 'work-1', kind: 'task_done', place: 'x', url: '/app/', name: 'private' });
        await t.pass();
        const work = t.sent.find(one => one.payload.tag === 'work-1');
        if (!work || work.payload.data?.urgent !== undefined) return 'finished work expected normal delivery';
        t.door.happened({ key: `decision-${money.id}`, kind: 'event_rule_asks', place: 'x', url: '/app/', name: 'private', deadline: at + 3_600_000 });
        await t.pass();
        const rule = t.sent.find(one => one.payload.kind === 'event_rule_asks');
        if (!rule || rule.payload.data?.urgent !== undefined) return 'rule notice expected normal delivery';
        if (JSON.stringify(t.sent).includes('private question')) return 'notice leaked private question';
        return undefined;
      }, { start, decisionLedger: cardsLedger });
      if (result) return simWorldFailure(result, result);
      ctx.recorder.event('quiet-owner-question', { beforeMorning: 1, afterMorning: 1 });
      return { ok: true };
    }, { start, decisionLedger: ledger });
  },
}];
