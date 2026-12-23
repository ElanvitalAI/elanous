// MISSION-BODY-OVER-THE-RELAY — a server without any login runs a mission body: HQ's session thinks, the work is made here, and the fleet delivers it.
// Fake device = the relay's answers. Real code = the fleet batch, the mission body, the mission worker with its relay loop, git and the delivery check.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { RELAY_OFF, type RelayPolicy } from '../../../llm/brain-relay/policy.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createMissionFleetDriver } from '../../../worker/fleet-mission.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { ownBrain } from './GOAL-ENDLESS-BODY-STOPS-PROOF.js';

const backend = (id: string) => ({ id, enabled: true, route: id, payer: id, maxSessions: 1 });
const relayPolicy: RelayPolicy = { ...RELAY_OFF, enabled: true, order: ['first', 'second'], backends: { first: backend('first'), second: backend('second') } };

/** `works` = the relayed session makes the change. Otherwise it only talks, and the member has to end without a word from another subscription. */
async function member(root: string, works: boolean) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const origin = join(root, 'origin.git'), repo = join(root, 'repo'); mkdirSync(origin, { recursive: true });
  git(origin, 'init', '-q', '--bare', '-b', 'main'); git(root, 'clone', '-q', origin, repo);
  writeFileSync(join(repo, 'part'), 'base\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base'); git(repo, 'push', '-q', 'origin', 'HEAD:main'); git(repo, 'fetch', '-q', 'origin');
  const base = git(repo, 'rev-parse', 'HEAD'), store = new WorkerRegistryStore(':memory:'), asked: string[][] = [], prompts: string[] = [], thought: string[] = [], sent: string[] = [];
  try {
    const driver = createMissionFleetDriver(realChildHarnessHost, { rulesGatePolicy: null, afterDone: null, salvagePushPolicy: null }, async (body, args) => {
      const missions = createMissionOutStore(join(root, 'state'));
      if (args[1] === 'status') { const r = missions.read(args[2]!)!; return { status: r.status === 'completed' ? 'done' : r.status, answeredModel: r.answeredModel, tried: r.tried, error: r.error, ...(r.status === 'completed' ? { body: readFileSync(r.targetOutputPath, 'utf8') } : {}) }; }
      asked.push([...args]);
      const at = (flag: string) => args[args.indexOf(flag) + 1]!, said = readFileSync(at('--prompt-file'), 'utf8'), n = prompts.push(said), artifacts = body.workdir.body!.artifactsDir;
      const record = missions.create({ agent: 'acp-hq-relay', cwd: body.cwd, prompt: said, deliverable: at('--deliverable'), ...(args.includes('--keep-work') ? { keepsWork: true as const } : {}), outputPath: join(root, `inner-${n}`), targetOutputPath: at('--out') });
      const receipt = `h=$(git rev-parse HEAD); echo "{\\"kind\\":\\"CODE\\",\\"branch\\":\\"member\\",\\"base\\":\\"${base}\\",\\"head\\":\\"$h\\",\\"files\\":[\\"part\\"],\\"tests\\":{\\"head\\":\\"$h\\",\\"command\\":\\"grep done part\\",\\"exitCode\\":0,\\"receipt\\":\\"1\\"}}" > '${artifacts}/code-deliverable.json'`;
      // The first mission commits and forgets the receipt; the next one finds the commit in the folder and writes it.
      const command = n === 1 ? 'echo done > part && git -c user.name=Sim -c user.email=sim@example.invalid -c commit.gpgsign=false commit -qam part' : receipt;
      const answer = (async (input: unknown, init?: RequestInit) => {
        if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
        if (String(input).endsWith('/ship-mission')) { sent.push('ship'); return Response.json({ url: 'https://hq.invalid/pull/1', head: base }); }
        const request = JSON.parse(String(init?.body)) as { backend: string; messages: unknown[] }; thought.push(request.backend);
        const event = works && request.messages.length === 1 ? { type: 'tool_call', id: 't', name: 'RunShell', args: { command } } : { type: 'text', delta: 'CHILD_HARNESS_END done part' };
        return new Response([{ admitted: { ref: `model-of-${request.backend}` } }, { event }, { done: true }].map(row => JSON.stringify(row)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
      }) as typeof fetch;
      await runMissionOutWorker(join(root, 'state'), record.missionId, undefined, { relay: { env: { PATH: process.env.PATH!, HOME: root, ELANOUS_LLM_MODEL: body.workdir.env.ELANOUS_LLM_MODEL!, ELANOUS_MISSION_RELAY_HOST: 'sim-spot' }, relayPolicy, slotsDir: join(root, 'slots'),
        relay: { url: () => 'http://hq.invalid', token: () => 'sim', fetch: answer } } });
      return { missionId: record.missionId };
    }, 10);
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'member', repo }), universe: 'sim', stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await ownBrain(async () => runFleetBatch({ goals: [{ id: 'member', goal: 'Make the part.', files: ['part'], verb: 'make', deliverable: 'code', base, branch: 'member', brainEnv: { ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_LLM_MODEL: 'hq:first' } }],
      kind: 'mission', params: { repo, workdir }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, bodyKinds: await loadBatchBodyKinds(), sleep: () => Bun.sleep(1) }));
    const envelope = result.envelopes[0]!;
    return { state: envelope.state, summary: envelope.summary, left: envelope.left, code: envelope.code, answeredBy: envelope.answeredBy, asked: asked.map(a => a.filter(x => x.startsWith('--') || !x.includes('/')).join(' ')), again: prompts[1], thought: [...new Set(thought)], sent,
      made: git(origin, 'for-each-ref', '--format=%(refname:short)').split('\n').includes('member') ? git(origin, 'show', 'member:part') : null };
  } finally { store.close(); setTestStateRoot(previous ?? null); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MISSION-BODY-OVER-THE-RELAY',
  title: 'A mission body works on a server without a login: HQ thinks, and the fleet delivers the commit',
  async run({ universeRoot }) {
    const run = 'mission run --agent acp-hq-relay --keep-work --deliverable code --prompt-file --out --json';
    const r = await member(join(universeRoot, 'works'), true);
    if (r.state !== 'done' || r.made !== 'done' || JSON.stringify(r.asked) !== JSON.stringify([run, run]) || !/An earlier mission did part of this in your folder/.test(r.again ?? '') || r.left.length)
      return simWorldFailure('the mission body did not deliver over the relay', JSON.stringify(r));
    // The receipt names the relay and the model that answered; the mission itself sent nothing to HQ.
    if (JSON.stringify(r.answeredBy) !== '[{"provider":"acp:hq","model":"model-of-first"}]' || r.sent.length) return simWorldFailure('the receipt does not say who answered, or the mission opened its own pull request', JSON.stringify(r));
    // A session that makes nothing ends the member. Another subscription is the caller's choice, not the mission's.
    const none = await member(join(universeRoot, 'talks'), false);
    return none.state !== 'done' && none.made === null && JSON.stringify(none.thought) === '["first"]' ? { ok: true } : simWorldFailure('a mission that made nothing counted, or another subscription was used', JSON.stringify(none));
  },
}];
