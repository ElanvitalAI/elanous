import assert from 'node:assert/strict';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-ALARM-PHONE-REST-E1',
  title: 'Phone notices off keeps the event in the bell list',
  async run(ctx) {
    try {
      return await withTrialDoor(ctx.universeRoot, async ({ door, sent, pass }) => {
        const question = { key: 'approval:one', kind: 'approval', place: 'chat:one', url: '/app/chat/', name: 'Work' };
        door.happened(question);
        await pass();
        assert.equal(sent.length, 1, 'enabled phone receives the question');
        assert.equal(sent[0]?.payload.kind, 'approval', 'existing phone delivery remains');
        door.ledger.saveSettings({ ...door.settings(), phone: false });
        door.happened({ key: 'event:one', kind: 'answer_done', place: 'chat:two', url: '/app/chat/', name: 'Event' });
        await pass();
        assert.equal(door.list().some(row => row.key === 'event:one'), true, 'event remains in bell list');
        assert.equal(sent.length, 1, 'off phone receives no event');
        door.over(question.key);
        await Promise.resolve();
        assert.equal(sent.length, 1, 'off phone receives no withdrawal');
        ctx.recorder.event('phone-off', { inBell: true, additionalPushes: 0 });
        return { ok: true } as const;
      }, { start: Date.parse('2026-12-28T03:00:00Z') });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
