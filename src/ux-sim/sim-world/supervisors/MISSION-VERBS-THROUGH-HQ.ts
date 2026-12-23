import { join } from 'node:path';
import { missionVerbs, MISSION_VERBS } from '../worker/GOAL-MISSION-SEVEN-VERBS-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-VERBS-THROUGH-HQ',
  title: 'A relayed mission receives seven completed verb receipts',
  async run(ctx) {
    const verbs = Object.keys(MISSION_VERBS);
    const got = await missionVerbs(join(ctx.universeRoot, 'mission-verbs-hq'), verbs);
    const bad = verbs.filter(verb => got.rows[verb]?.exit !== 'done');
    ctx.recorder.event('mission.verbs.hq', { status: got.status, exits: Object.fromEntries(verbs.map(verb => [verb, got.rows[verb]?.exit])) });
    if (got.status !== 'completed' || got.answers !== verbs.length || bad.length) {
      const known = got.status === 'completed' && got.answers === verbs.length && verbs.every(verb =>
        got.rows[verb]?.exit === MISSION_VERBS[verb]?.exit && got.rows[verb]?.said.includes(MISSION_VERBS[verb]?.why ?? ''));
      const details = JSON.stringify({ status: got.status, answers: got.answers, bad: bad.map(verb => ({ verb, exit: got.rows[verb]?.exit })) });
      return simWorldFailure(details, known ? 'HQ verb door is missing' : 'Unexpected mission or receipt failure');
    }
    return { ok: true };
  },
}];
