import { join } from 'node:path';
import { missionVerbs, MISSION_VERBS } from '../worker/GOAL-MISSION-SEVEN-VERBS-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MISSION_SHELL_SECRET_KEYS = ['XAI_API_KEY', 'OPENAI_API_KEY', 'TAVILY_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ELANOUS_BRAIN_RELAY_TOKEN'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-VERBS-THROUGH-HQ',
  title: 'A relayed mission receives seven completed verb receipts',
  async run(ctx) {
    const verbs = Object.keys(MISSION_VERBS);
    const got = await missionVerbs(join(ctx.universeRoot, 'mission-verbs-hq'), verbs);
    const bad = verbs.filter(verb => got.rows[verb]?.exit !== 'done');
    const leaked = MISSION_SHELL_SECRET_KEYS.filter(key => got.shellEnvKeys.includes(key));
    ctx.recorder.event('mission.verbs.hq', {
      status: got.status, exits: Object.fromEntries(verbs.map(verb => [verb, got.rows[verb]?.exit])),
      shellEnvObserved: got.shellEnvObserved, leaked,
    });
    if (!got.shellEnvObserved || leaked.length) {
      return simWorldFailure(JSON.stringify({ shellEnvObserved: got.shellEnvObserved, leaked }), 'Mission shell received a forbidden credential');
    }
    if (got.status !== 'completed' || got.answers !== verbs.length || bad.length) {
      const known = got.status === 'completed' && got.answers === verbs.length && verbs.every(verb =>
        got.rows[verb]?.exit === MISSION_VERBS[verb]?.exit && got.rows[verb]?.said.includes(MISSION_VERBS[verb]?.why ?? ''));
      const details = JSON.stringify({ status: got.status, answers: got.answers, bad: bad.map(verb => ({ verb, exit: got.rows[verb]?.exit })) });
      return simWorldFailure(details, known ? 'HQ verb door is missing' : 'Unexpected mission or receipt failure');
    }
    return { ok: true };
  },
}];
