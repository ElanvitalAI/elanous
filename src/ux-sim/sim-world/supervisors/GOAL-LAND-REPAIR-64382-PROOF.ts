import { handleNotices } from '../../../notices/notices-api.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { simWorldScenarios as reminderScenes } from '../nexus/ASK-ME-AGAIN-LATER.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64382-PROOF',
  title: 'The reminder API keeps both existing journeys',
  async run(ctx) {
    const journeys = await reminderScenes[0]!.run(ctx);
    if (!journeys.ok) return journeys;
    return withTrialDoor(ctx.universeRoot, async ({ door }) => {
      door.happened({ key: 'proof', kind: 'approval', place: 'chat:proof', url: '/app/chat/', name: 'question' });
      const until = Date.now() + 3_600_000; // source: #64382
      const later = (time: number) => handleNotices(new Request('https://home.example/v1/notices/later', {
        method: 'POST', headers: { authorization: 'Bearer owner-key' }, body: JSON.stringify({ key: 'proof', until: time }),
      }), { bearerToken: 'owner-key' });
      const first = await later(until);
      const changed = await later(until + 1);
      if (first.status !== 200 || changed.status !== 409 || door.waiting() !== 0 || door.list().find(row => row.key === 'proof')?.over !== false)
        return simWorldFailure('a deferred question remains unanswered and cannot be moved', JSON.stringify({ first: first.status, status: changed.status, waiting: door.waiting() }));
      const statuses = await Promise.all([later(until), later(until), later(until)]).then(rows => rows.map(row => row.status));
      if (statuses.join(',') !== '200,200,409') return simWorldFailure('the existing request cap is enforced', JSON.stringify(statuses));
      return { ok: true } as const;
    });
  },
}];
