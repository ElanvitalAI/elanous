// BODY-KEEPS-GOING-UNTIL-ROWS-GREEN: a body that says done while a scene of its goal is red is asked again in the same session.
// The batch, the subagent driver, git and the scene command of the checkout are real; the model's reply and RUN-DOCTOR's are synthetic.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { createMissionOutStore, missionChildEnv, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { RELAY_OFF } from '../../../llm/brain-relay/policy.js';
import { elanousInvocation, spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { shellQuote } from '../../../task-agent/shell-quote.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { openRows } from '../../../worker/open-rows.js';
import { realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { fixture } from './body-types-elsewhere.js';
import { ownBrain } from './GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import type { SimWorldScenario } from '../types.js';

const GOAL = `Make the part.\n\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify({ contract: 'goal-contract@1', edges: [], edges_none_reason: 'sim',
  core: [{ id: 'C1', claim: 'The part is finished', security4: 'none', proof: { kind: 'sim', ref: 'fleet/PART', status: 'new' } }] })}\n\`\`\`\n`;
/** The scene command of the checkout: green when the part is finished, or no measurement on this server. */
const COMMAND = `import { readFileSync } from 'node:fs';
if (readFileSync('mode', 'utf8') === 'unmeasured') { console.log('setup: simkit: unavailable'); process.exit(1); }
const ok = readFileSync('src/part.ts', 'utf8').includes('finished'); console.log(ok ? 'GREEN' : 'FAIL PART: error the part is not finished'); process.exit(ok ? 0 : 1);`;

function checkout(root: string, mode: string) {
  const f = fixture(root, 'green');
  for (const d of ['bin', 'src/ux-sim/worlds/packs/fleet']) mkdirSync(join(f.repo, d), { recursive: true });
  f.put('bin/elanous.mjs', COMMAND); f.put('mode', mode);
  f.put('src/ux-sim/worlds/packs/fleet/part.yaml', 'schema: 1\nworld: fleet\nscenarios:\n  - id: PART\n    module: src/ux-sim/sim-world/fleet/part.ts\n');
  f.git(f.repo, ['add', '.']); f.git(f.repo, ['commit', '-qm', 'scene']); f.git(f.repo, ['push', '-q', 'origin', 'main']);
  return f;
}

/** `turn` writes what the model does in its n-th answer. */
async function body(root: string, mode: string, turn: (n: number, cwd: string) => void) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const { git, repo } = checkout(root, mode), store = new WorkerRegistryStore(':memory:'), prompts: string[] = [], doctor: string[] = [];
  let sessions = 0;
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), at => { sessions++; return {
      definition: { name: 'member', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, tools: [],
      provider: { ...testFakeLlmProvider, async *streamChat(messages) {
        prompts.push(JSON.stringify(messages.at(-1)));
        turn(prompts.length, at.cwd);
        yield { type: 'text' as const, delta: `Answer ${prompts.length}: the part is made.` };
      } },
    }; }, { ...realChildHarnessHost, git, prExists: () => true }, { rulesGatePolicy: null, afterDone: null, interruptionPoll: async () => null, env: { ...process.env, ELANOUS_CAPSULE_SHIP: 'hq' } },
    { read: () => undefined, askDoctor: async q => { doctor.push(q.tail); return 'Write the word.'; } });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'rows', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'member', goal: GOAL, isolationTags: ['verb:make'] }], kind: 'subagent', params: { repo, workdir },
      owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const { state, summary = '', reason = '' } = result.envelopes[0]! as { state: string; summary?: string; reason?: string };
    return { state, sessions, answers: prompts.length, named: prompts.slice(1).filter(p => p.includes('C1: The part is finished')).length, doctor: doctor.length,
      gaveUp: /gave up with work left.*C1/s.test(`${summary} ${reason}`), unmeasured: summary.includes('unmeasured: C1'), said: `${reason} ${summary}`.slice(-500) };
  } finally { store.close(); setTestStateRoot(previous ?? null); }
}

/** The real mission worker. Its body sends the final answer through the real `mission reply --done` in both turns; the scene is red after the first. */
async function mission(root: string) {
  const { repo, put } = checkout(root, 'scene'), store = createMissionOutStore(root), out = join(root, 'answer.md'), sent: (number | null)[] = [];
  const { missionId } = store.create({ agent: 'codex', prompt: GOAL, cwd: repo, outputPath: `${out}.tmp`, targetOutputPath: out });
  await runMissionOutWorker(root, missionId, async r => {
    const text = `answer ${sent.length + 1}`;
    put('src/part.ts', sent.length ? '// finished\n' : '// half\n');
    sent.push(spawnElanousSync(['mission', 'reply', '--mission', missionId, '--done', text],
      { stateDir: root, cwd: repo, env: missionChildEnv(root, missionId), encoding: 'utf8', timeout: 60_000 }).status);
    writeFileSync(r.outputPath, text);
    return { code: 0 };
  });
  const end = store.read(missionId);
  return [sent, end?.status, end?.result, store.replies(missionId).map(e => [e.text, e.done]), end?.error?.slice(0, 300) ?? null];
}

/** The same at a server without a login: HQ's session thinks, and its tool calls send both final answers from this folder. */
async function relayed(root: string) {
  const { repo } = checkout(root, 'scene'), store = createMissionOutStore(root), out = join(root, 'answer.md'), prompts: string[] = [];
  const { missionId } = store.create({ agent: 'acp-hq-relay', keepsWork: true, deliverable: 'code', prompt: GOAL, cwd: repo, outputPath: `${out}.tmp`, targetOutputPath: out });
  const makes = (text: string, part: string) => {
    const eln = elanousInvocation(['--config-dir', root, 'mission', 'reply', '--mission', missionId, '--done', text], { stateDir: root });
    return { type: 'tool_call', id: text, name: 'RunShell', args: { command: `echo '// ${part}' > src/part.ts && ${[eln.command, ...eln.args].map(shellQuote).join(' ')}` } };
  };
  const says = (text: string) => ({ type: 'text', delta: text });
  const turns = [makes('answer 1', 'half'), says('answer 1'), makes('answer 2', 'finished'), says('answer 2')];
  let n = 0;
  const hq = (async (input: unknown, init?: RequestInit) => {
    if (String(input).endsWith('/close')) return Response.json({ parkedEnded: 0 });
    prompts.push(String(init?.body));
    return new Response([{ admitted: { ref: 'sim-model' } }, { event: turns[n++] ?? says('nothing left') }, { done: true }].map(row => JSON.stringify(row)).join('\n'), { headers: { 'content-type': 'application/x-ndjson' } });
  }) as typeof fetch;
  await runMissionOutWorker(root, missionId, undefined, { relay: { env: { PATH: process.env.PATH!, HOME: root, ELANOUS_LLM_MODEL: 'hq:sim', ELANOUS_MISSION_RELAY_HOST: 'sim-spot' },
    relayPolicy: { ...RELAY_OFF, enabled: true, order: ['sim'], backends: { sim: { id: 'sim', enabled: true, route: 'sim', payer: 'sim', maxSessions: 1 } } },
    slotsDir: join(root, 'slots'), relay: { url: () => 'http://hq.invalid', token: () => 'sim', fetch: hq } } });
  const end = store.read(missionId);
  return [n, prompts.filter(p => p.includes('Do these lines now')).length > 0, end?.status, end?.result, store.replies(missionId).map(e => [e.text, e.done]), end?.error?.slice(0, 300) ?? null];
}

/** What a server could not measure is measured again at the next ask, also with the folder unchanged. */
async function measuredAgain(root: string) {
  const { repo } = checkout(root, 'scene'), ask = (r: { code: number | null; out: string }) => openRows({ goal: GOAL, checkout: repo, reply: '', signal: new AbortController().signal, run: async () => r });
  return [(await ask({ code: null, out: 'timed out' }))[0]?.unmeasured, (await ask({ code: 0, out: 'GREEN' })).length];
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-KEEPS-GOING-UNTIL-ROWS-GREEN',
  title: 'A body that says done while a scene of its goal is red goes on in the same session until it is green, or its rows stop moving',
  run: ctx => ownBrain(async () => {
    const at = (name: string) => join(ctx.universeRoot, name), write = (cwd: string, text: string) => writeFileSync(join(cwd, 'src/part.ts'), text);
    const half = (cwd: string) => write(cwd, 'export const part = 2;\n'), whole = (cwd: string) => write(cwd, 'export const part = 2; // finished\n');
    const goesOn = await body(at('goes-on'), 'scene', (n, cwd) => n === 1 ? half(cwd) : whole(cwd));
    const stuck = await body(at('stuck'), 'scene', (n, cwd) => { if (n === 1) half(cwd); });
    const unmeasured = await body(at('unmeasured'), 'unmeasured', (_n, cwd) => half(cwd));
    const money = await body(at('money'), 'scene', (_n, cwd) => { half(cwd); throw new Error('402 payment required: the money limit of this account is reached'); });
    const door = await mission(at('mission')), relay = await relayed(at('relay')), again = await measuredAgain(at('again'));
    ctx.recorder.event('body-keeps-going', { goesOn, stuck, unmeasured, money, door, relay, again });
    const seen = (r: typeof goesOn) => [r.state === 'done', r.sessions, r.answers, r.named, r.doctor, r.gaveUp, r.unmeasured];
    const got = { goesOn: seen(goesOn), stuck: seen(stuck), unmeasured: seen(unmeasured), money: [money.state === 'done', money.named, money.doctor], door, relay, again };
    // done · sessions · answers · asks that name the row · questions to RUN-DOCTOR · gave up · named as unmeasured
    const want = { goesOn: [true, 1, 2, 1, 0, false, false], stuck: [false, 1, 4, 3, 1, true, false], unmeasured: [true, 1, 1, 0, 0, false, true], money: [false, 0, 0],
      door: [[0, 0], 'completed', 'answer 2', [['answer 1', false], ['answer 2', true]], null], relay: [4, true, 'completed', 'answer 2', [['answer 1', false], ['answer 2', true]], null], again: [true, 0] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a body ended with a red row, or was asked when it should not be', diff: JSON.stringify({ got, want, said: [goesOn.said, stuck.said, unmeasured.said, money.said] }) };
  }),
}];
