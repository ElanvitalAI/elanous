// Done-when: A fresh spot completes an acp-hq-relay mission without a URL override.
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { prepareHqRelayMission, relayMissionWorkerEnv } from '../../../agent-mission/hq-relay-mission.js';
import { runRelayKitScene } from '../supervisors/GOAL-SPOT-RELAY-KIT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-RELAY-KIT',
  title: 'Fresh spot completes an acp-hq-relay turn without a URL override',
  async run(ctx) {
    const root = ctx.universeRoot!;
    const kit = await runRelayKitScene(root);
    if (!kit.fresh.hand || kit.noRelay.hand || kit.noRelay.relay !== 'missing-url') {
      return { ok: false, diff: 'Expected a ready spot and a held spot without an HQ advertisement' };
    }
    const spots = join(root, 'fresh', 'spots');
    const [host] = readdirSync(spots);
    const state = join(spots, host!);
    const cwd = join(state, 'work');
    mkdirSync(cwd);
    const git = (...args: string[]) => {
      const p = Bun.spawnSync(['git', ...args], { cwd, stderr: 'pipe' });
      if (!p.success) throw new Error(p.stderr.toString());
      return p.stdout.toString().trim();
    };
    git('init', '-q');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@spot.invalid', 'commit', '--allow-empty', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const store = createMissionOutStore(state);
    const record = store.create({ agent: 'acp-hq-relay', cwd, prompt: 'Write a greeting',
      outputPath: join(state, 'internal'), targetOutputPath: join(state, 'result') });
    const env = relayMissionWorkerEnv({ HOME: state, PATH: process.env.PATH, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit',
      ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_MISSION_RELAY_HOST: host });
    let turns = 0;
    const fetchRelay = (async (input, init) => {
      const url = new URL(String(input));
      if (url.origin !== 'http://relay.sim.invalid:7777' || new Headers(init?.headers).get('authorization') !== 'Bearer sim-lease') {
        return new Response(null, { status: 401 });
      }
      if (url.pathname === '/v1/brain/relay/close') return Response.json({ parkedEnded: 0 });
      const body = JSON.parse(String(init?.body));
      if (url.pathname !== '/v1/brain/relay' || body.backend !== 'claude') return new Response(null, { status: 400 });
      const event = ++turns === 1 ? { type: 'tool_call', id: 'edit', name: 'RunShell',
        args: { command: 'printf hello > greeting && git add greeting && git -c user.name=Sim -c user.email=sim@spot.invalid commit -qm greeting' } }
        : { type: 'text', delta: 'Greeting committed.' };
      return new Response([{ admitted: { ref: 'claude:sim' } }, { event }, { done: true }].map(row => JSON.stringify(row)).join('\n'),
        { headers: { 'content-type': 'application/x-ndjson' } });
    }) as typeof fetch;
    const previous = process.env.ELANOUS_STATE_DIR;
    try {
      process.env.ELANOUS_STATE_DIR = state;
      const mission = await prepareHqRelayMission(record, {
        env, slotsDir: join(state, 'slots'), relay: { token: () => 'sim-lease', fetch: fetchRelay },
      });
      try {
        const result = await mission.run(record, record.prompt);
        ctx.recorder.event('relay-mission', { turns, code: result.code });
        if (turns !== 2 || result.code !== 0 || mission.blocked) {
          return { ok: false, diff: result.stderr || 'Expected successful tool and final turns' };
        }
        if (git('show', 'HEAD:greeting') !== 'hello') return { ok: false, diff: 'Missing committed greeting' };
        return { ok: true };
      } finally { await mission.release(); }
    } finally {
      if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = previous;
    }
  },
}];
