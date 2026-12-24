// The cloud and relay are simulated; the mission store, worker and relay client are the shipped path.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';

export async function spotRelayMission(state: string) {
  const cwd = join(state, 'work'); mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' });
  git('init', '-q'); git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-qm', 'base', '--allow-empty');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const store = createMissionOutStore(state);
  const record = store.create({ agent: 'acp-hq-relay', cwd, prompt: 'Report the spot is ready.', deliverable: 'document', outputPath: join(state, 'internal'), targetOutputPath: join(state, 'result') });
  const before = { dir: process.env.ELANOUS_STATE_DIR, source: process.env.ELANOUS_STATE_DIR_SOURCE, url: process.env.ELANOUS_BRAIN_RELAY_URL };
  process.env.ELANOUS_STATE_DIR = state; process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit'; delete process.env.ELANOUS_BRAIN_RELAY_URL;
  let turns = 0;
  const fetchRelay = (async (input: unknown) => {
    if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
    turns++;
    return new Response([{ admitted: { ref: 'sim:relay' } }, { event: { type: 'text', delta: 'The spot is ready.' } }, { done: true }].map(x => JSON.stringify(x)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
  try {
    await runMissionOutWorker(state, record.missionId, undefined, { relay: {
      env: { PATH: process.env.PATH, HOME: state, ELANOUS_LLM_MODEL: 'hq:sim', ELANOUS_MISSION_RELAY_HOST: 'sim-spot' },
      slotsDir: join(state, 'slots'), relayPolicy: { ...RELAY_OFF, enabled: true, order: ['sim'], backends: { sim: { id: 'sim', route: 'sim', payer: 'sim', maxSessions: 1, enabled: true } } },
      relay: { token: () => 'sim-lease', fetch: fetchRelay },
    } });
    return { status: store.read(record.missionId)?.status, error: store.read(record.missionId)?.error, turns, answer: existsSync(record.targetOutputPath) ? readFileSync(record.targetOutputPath, 'utf8') : null };
  } finally {
    for (const [key, value] of Object.entries({ ELANOUS_STATE_DIR: before.dir, ELANOUS_STATE_DIR_SOURCE: before.source, ELANOUS_BRAIN_RELAY_URL: before.url })) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}
