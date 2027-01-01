import assert from 'node:assert/strict';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APPS-ALARM-PHONE-REST-U1',
  title: 'The keeper stops an app twice and a job fails, both through the real door',
  async run(ctx) {
    try {
      return await withTrialDoor(ctx.universeRoot, async ({ door, sent, pass }) => {
        const stopped = { key: 'app-alarm:stopped:kitchen', kind: 'app_stopped', place: 'app:kitchen', url: '/app/apps/?app=kitchen', name: 'kitchen', answer: () => undefined };
        door.happened(stopped); // the keeper stops the app
        await pass();
        const told = door.list().find(row => row.key === stopped.key);
        assert.ok(told, 'the stopped app stands in the list');
        assert.equal(told?.name, 'kitchen', 'the notice carries the name of the app');
        assert.equal(told?.url, '/app/apps/?app=kitchen', 'the first act opens the app');
        assert.equal(told?.answers, true, 'the second act takes it back from the list');
        assert.equal(sent.filter(row => row.payload.kind === 'app_stopped').length, 1, 'the phone is told the app was stopped');
        door.happened(stopped); // the keeper stops it a second time within the period
        await pass();
        const stops = door.list().filter(row => row.kind === 'app_stopped');
        assert.equal(stops.length, 1, 'the same tag again changes the notice, it never makes a second one');
        assert.equal(stops[0]?.n, 2, 'the second stop is counted in the same notice');
        const stoppedPhoneNotices = sent.filter(row => row.payload.kind === 'app_stopped' && row.to.includes('phone')).length;
        door.happened({ key: 'app-alarm:job:kitchen', kind: 'app_job_failed', place: 'app:kitchen', url: '/app/apps/?app=kitchen', name: 'kitchen', answer: () => undefined }); // a job of the app fails
        await pass();
        const failed = door.list().find(row => row.key === 'app-alarm:job:kitchen');
        assert.ok(failed, 'the failed job stands in the list');
        assert.equal(failed?.name, 'kitchen', 'the job notice carries the name of the app');
        assert.equal(failed?.answers, true, 'the job notice can also be taken back');
        assert.equal(door.list().length, 2, 'two events are two notices, no more');
        assert.ok(sent.some(row => row.payload.kind === 'app_job_failed'), 'the phone is told the job failed');
        assert.equal(sent.filter(row => row.payload.kind === 'app_job_failed' && row.to.includes('phone')).length, 1, 'the failed job sends one notice to the keeper phone');
        assert.equal(stoppedPhoneNotices, 1, 'two stops within the period send one stopped-app notice to the keeper phone');
        ctx.recorder.event('keeper-stops-twice-job-fails', { app: 'kitchen', notices: 2, pushes: sent.length });
        return { ok: true } as const;
      }, { start: Date.parse('2026-12-28T03:00:00Z') });
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
  },
}];
