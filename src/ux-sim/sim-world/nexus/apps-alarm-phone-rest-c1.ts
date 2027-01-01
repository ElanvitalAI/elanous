import assert from 'node:assert/strict';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-ALARM-PHONE-REST-C1',
  title: 'One stopped app rings once inside its period',
  async run(ctx) {
    try {
      return await withTrialDoor(ctx.universeRoot, async ({ door, sent, pass }) => {
        const stopped = { key: 'app-alarm:stopped:kitchen', kind: 'app_stopped', place: 'app:kitchen', url: '/app/apps/?app=kitchen', name: 'kitchen', answer: () => undefined };
        door.happened(stopped);
        await pass();
        const told = door.list().find(row => row.key === stopped.key);
        assert.ok(told, 'the stopped app stands in the list');
        assert.equal(told?.name, 'kitchen', 'the notice carries the name of the app');
        assert.equal(told?.url, '/app/apps/?app=kitchen', 'the first act opens the app');
        assert.equal(told?.answers, true, 'the second act takes it back from the list');
        assert.equal(sent.filter(row => row.payload.kind === 'app_stopped').length, 1, 'the phone is told once');
        door.happened(stopped);
        await pass();
        const stops = door.list().filter(row => row.kind === 'app_stopped');
        assert.equal(stops.length, 1, 'the same tag again changes the notice, it never makes a second one');
        assert.equal(stops[0]?.n, 2, 'the second stop is counted in the same notice');
        assert.equal(sent.filter(row => row.payload.kind === 'app_stopped').length, 1, 'a second failure within the period sends none');
        ctx.recorder.event('one-ring-inside-the-period', { app: 'kitchen', notices: 1, pushes: sent.length });
        return { ok: true } as const;
      }, { start: Date.parse('2026-12-28T03:00:00Z') });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
