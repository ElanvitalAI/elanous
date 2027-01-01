import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore } from '../../../agent-mission/mission-out.js';
import { prepareHqRelayMission } from '../../../agent-mission/hq-relay-mission.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-C8B3D6D8AD6DB3804385-4515-PROOF',
  title: 'A relay mission goes on in the same folder after two unfinished nudges',
  async run(ctx) {
    for (const hadShell of [true, false]) {
    const root = join(ctx.universeRoot, hadShell ? 'recovery-shell' : 'recovery-no-shell'), cwd = join(root, 'work');
    mkdirSync(cwd, { recursive: true });
    const git = (...args: string[]) => { const p = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' }); if (!p.success) throw new Error(p.stderr.toString()); return p.stdout.toString().trim(); };
    git('init', '-q');
    writeFileSync(join(cwd, 'base.txt'), 'base\n');
    git('add', 'base.txt');
    git('-c', 'user.email=sim@example.invalid', '-c', 'user.name=Sim', 'commit', '-qm', 'base');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const base = git('rev-parse', 'HEAD');
    const store = createMissionOutStore(root);
    const record = store.create({ agent: 'acp-hq-relay', cwd, prompt: 'Implement one useful piece and commit it.', outputPath: join(root, 'internal'), targetOutputPath: join(root, 'result') });
    const policy = { ...RELAY_OFF, enabled: true, order: ['claude'], backends: { claude: { id: 'claude', route: 'claude', payer: 'claude-code', maxSessions: 1, enabled: true } } };
    const requests: any[] = [];
    const fetch = (async (input: any, init: any) => {
      if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
      const request = JSON.parse(String(init.body));
      if (String(input).endsWith('/ship-mission')) return Response.json({ head: request.expectedHead, url: 'https://example.invalid/pr/1' });
      requests.push(request);
      const n = requests.length;
      const finishTurn = hadShell ? 5 : 4;
      const event = hadShell && n === 1 ? { type: 'tool_call', id: 'read', name: 'RunShell', args: { command: 'cat base.txt' } }
        : n < finishTurn ? { type: 'text', delta: 'I cannot finish everything in this turn.' }
        : n === finishTurn ? { type: 'tool_call', id: 'finish-piece', name: 'RunShell', args: { command: "printf 'piece\\n' > piece.txt && git add piece.txt && git -c user.email=sim@example.invalid -c user.name=Sim commit -qm piece" } }
        : { type: 'text', delta: 'One piece committed.' };
      return new Response([JSON.stringify({ admitted: { ref: 'claude:sim' } }), JSON.stringify({ event }), JSON.stringify({ done: true })].join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
    }) as typeof globalThis.fetch;
    let branch = '';
    const mission = await prepareHqRelayMission(record, { localBranch: value => { branch = value; }, env: { PATH: process.env.PATH, HOME: root, ELANOUS_LLM_MODEL: 'hq:claude', ELANOUS_MISSION_RELAY_HOST: 'sim' }, slotsDir: join(root, 'slots'), relayPolicy: policy, relay: { url: () => 'http://hq.invalid', token: () => 'sim', fetch } });
    let end: Awaited<ReturnType<typeof mission.run>>;
    try {
      end = await mission.run(record, record.prompt);
      if (end.code === 0) await mission.publish();
    } finally { await mission.release(); }
    const finishIndex = hadShell ? 4 : 3;
    if (end.code !== 0 || !branch || requests.length !== finishIndex + 2 || git('rev-list', '--count', `${base}..HEAD`) !== '1' || git('show', 'HEAD:piece.txt') !== 'piece') return simWorldFailure(`C1: ${hadShell ? 'shell' : 'no-shell'} same-folder recovery must commit one piece; code=${end.code}, requests=${requests.length}, error=${end.stderr}`);
    if (!JSON.stringify(requests[finishIndex]?.messages).includes('one useful piece')) return simWorldFailure('C1: recovery asks the same session for one useful piece');
    ctx.recorder.event('recovery:piece-committed', { hadShell, requests: requests.length });
    }
    return { ok: true };
  },
}];