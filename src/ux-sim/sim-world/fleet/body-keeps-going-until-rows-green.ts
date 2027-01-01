// BODY-KEEPS-GOING-UNTIL-ROWS-GREEN: a body that says done while a scene of its goal is red is asked again in the same session.
// The batch, the subagent driver, git and the scene command of the checkout are real; the model's reply and RUN-DOCTOR's are synthetic.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
import { askFirstLine, askRedTest } from '../../../worker/already-green.js';
import { GREEN_EVIDENCE_PERMISSION } from '../../../kit/failure-inbox/green-permission.js';
import { batchGoalFromRow, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';

const GOAL = `Make the part.\n\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify({ contract: 'goal-contract@1', edges: [], edges_none_reason: 'sim',
  core: [{ id: 'C1', claim: 'The part is finished', security4: 'none', proof: { kind: 'sim', ref: 'fleet/PART', status: 'new' } }],
  // 12-24: a row that names the command of the same scene held a finished body back as «missing»
  universe: [{ id: 'U1', universe: 'test', event: 'The scene runs in the test universe', proof: { kind: 'synthetic', ref: 'eln sim run fleet/PART --cell PART', status: 'new' } }] })}\n\`\`\`\n`;
/** REPAIR-ENDS-ON-ITS-TEST: a goal that repairs `src/part.test.ts`. Its contract made up a scene from its number, as every main repair's does. */
const REPAIR = GOAL.replaceAll('eln sim run fleet/PART --cell PART', 'supervisors/GOAL-FU-MAIN-SIM-PROOF').replaceAll('fleet/PART', 'supervisors/GOAL-FU-MAIN-SIM-PROOF') + askFirstLine('FU-MAIN-SIM', 'src/part.test.ts');
const TEST = "import { expect, test } from 'bun:test';\nimport { readFileSync } from 'node:fs';\ntest('the part is finished', () => { expect(readFileSync(`${import.meta.dir}/part.ts`, 'utf8')).toContain('finished'); });\n";
/** The scene command of the checkout: green when the part is finished, or no measurement on this server. */
const COMMAND = `import { readFileSync } from 'node:fs';
if (readFileSync('mode', 'utf8') === 'unmeasured') { console.log('setup: simkit: unavailable'); process.exit(1); }
const ok = readFileSync('src/part.ts', 'utf8').includes('finished'); console.log(ok ? 'GREEN' : 'FAIL PART: error the part is not finished'); process.exit(ok ? 0 : 1);`;

function checkout(root: string, mode: string) {
  const f = fixture(root, 'green');
  for (const d of ['bin', 'src/ux-sim/worlds/packs/fleet']) mkdirSync(join(f.repo, d), { recursive: true });
  f.put('bin/elanous.mjs', COMMAND); f.put('mode', mode); f.put('src/part.test.ts', TEST);
  f.put('src/ux-sim/worlds/packs/fleet/part.yaml', 'schema: 1\nworld: fleet\nscenarios:\n  - id: PART\n    module: src/ux-sim/sim-world/fleet/part.ts\n');
  f.git(f.repo, ['add', '.']); f.git(f.repo, ['commit', '-qm', 'scene']); f.git(f.repo, ['push', '-q', 'origin', 'main']);
  return f;
}

/** `turn` writes what the model does in its n-th answer. */
async function body(root: string, mode: string, turn: (n: number, cwd: string) => void, goal = GOAL) {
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
    const result = await runFleetBatch({ goals: [{ id: 'member', goal, isolationTags: ['verb:make'] }], kind: 'subagent', params: { repo, workdir },
      owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }), host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    const { state, summary = '', reason = '' } = result.envelopes[0]! as { state: string; summary?: string; reason?: string };
    return { state, sessions, answers: prompts.length, named: prompts.slice(1).filter(p => p.includes(goal === GOAL ? 'C1: The part is finished' : 'TEST: src/part.test.ts passes')).length, doctor: doctor.length,
      gaveUp: /gave up with work left.*(?:C1|TEST)/s.test(`${summary} ${reason}`), unmeasured: summary.includes('unmeasured: C1'), said: `${reason} ${summary}`.slice(-500) };
  } finally { store.close(); setTestStateRoot(previous ?? null); }
}

/** The real mission worker. Its body sends the final answer through the real `mission reply --done` in both turns; the scene is red after the first. */
async function mission(root: string, goal = GOAL) {
  const { repo, put } = checkout(root, 'scene'), store = createMissionOutStore(root), out = join(root, 'answer.md'), sent: (number | null)[] = [];
  const { missionId } = store.create({ agent: 'codex', prompt: goal, cwd: repo, outputPath: `${out}.tmp`, targetOutputPath: out });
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
export async function relayed(root: string, answers?: readonly (readonly [part: string, said: string])[]) {
  const { repo } = checkout(root, 'scene'), store = createMissionOutStore(root), out = join(root, 'answer.md'), prompts: string[] = [];
  const { missionId } = store.create({ agent: 'acp-hq-relay', keepsWork: true, deliverable: 'code', prompt: GOAL, cwd: repo, outputPath: `${out}.tmp`, targetOutputPath: out });
  const makes = (text: string, part: string) => {
    const eln = elanousInvocation(['--config-dir', root, 'mission', 'reply', '--mission', missionId, '--done', text], { stateDir: root });
    return { type: 'tool_call', id: text, name: 'RunShell', args: { command: `echo '// ${part}' > src/part.ts && ${[eln.command, ...eln.args].map(shellQuote).join(' ')}` } };
  };
  const says = (text: string) => ({ type: 'text', delta: text });
  const turns = answers ? answers.flatMap(([part, said], i) => [{ type: 'tool_call', id: `t${i}`, name: 'RunShell', args: { command: `echo '// ${part}' > src/part.ts` } }, says(said)])
    : [makes('answer 1', 'half'), says('answer 1'), makes('answer 2', 'finished'), says('answer 2')];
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
  if (answers) return [n / 2, end?.status, end?.result?.replaceAll('\n', ' ') ?? null, end?.error?.slice(0, 160) ?? null] as const;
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
}, {
  id: 'REPAIR-ENDS-ON-ITS-TEST',
  title: 'A repair of one failing test ends when that test passes on its last change, not when the scene it wrote is green',
  run: ctx => ownBrain(async () => {
    const at = (name: string) => join(ctx.universeRoot, name), write = (cwd: string, name: string, text: string) => writeFileSync(join(cwd, name), text);
    // Its first answer brings a new file and says done, as 8 of 39 repairs did on 12-24. The test is red, so it is asked again and repairs the part.
    const own = (cwd: string) => write(cwd, 'src/own-scene.ts', 'export const green = true;\n');
    const goesOn = await body(at('goes-on'), 'scene', (n, cwd) => n === 1 ? own(cwd) : write(cwd, 'src/part.ts', '// finished\n'), REPAIR);
    const stuck = await body(at('stuck'), 'scene', (n, cwd) => { if (n === 1) own(cwd); }, REPAIR);
    const door = await mission(at('mission'), REPAIR);
    const { repo, put } = checkout(at('rows'), 'scene'), rows = (goal: string, run?: Parameters<typeof openRows>[0]['run']) => openRows({ goal, checkout: repo, reply: '', signal: new AbortController().signal, ...(run ? { run } : {}) });
    const says = async (code: number | null, out: string) => (await rows(REPAIR, async () => ({ code, out }))).map(r => [r.id, !!r.unmeasured]);
    const silent = await says(null, 'timed out'), none = await says(0, ' 0 pass\n 0 fail\n');
    put('src/part.ts', '// finished\n'); let runs = 0;
    const counted = async (goal: string) => { runs = 0; await rows(goal, async () => { runs += 1; return { code: 0, out: ' 1 pass\n 0 fail\n' }; }); return runs; };
    const got = { goesOn: [goesOn.state, goesOn.sessions, goesOn.answers, goesOn.named], stuck: [stuck.state === 'done', stuck.named, stuck.gaveUp], door, silent, none,
      real: (await rows(REPAIR)).length, runs: [await counted(REPAIR), await counted(`${REPAIR}\nsrc/part.test.ts is unsteady on 0123.`)] };
    ctx.recorder.event('repair-ends', got);
    const want = { goesOn: ['done', 1, 2, 1], stuck: [false, 3, true], door: [[0, 0], 'completed', 'answer 2', [['answer 1', false], ['answer 2', true]], null], silent: [['TEST', false]], none: [['TEST', false]], real: 0, runs: [1, 3] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a repair ended with its own test red, or could not end with it green', diff: JSON.stringify({ got, want, said: [goesOn.said, stuck.said] }) }
  }),
}, {
  id: 'REPAIR-ALL-ITS-TESTS',
  title: 'Every test a repair names has to pass; a removed one, or one that main never had, is no pass',
  run: async ctx => {
    const { repo, put, git } = checkout(join(ctx.universeRoot, 'repair'), 'scene');
    const lib = 'apps/pwa/node_modules/lib';
    for (const d of [lib, 'src/deep']) mkdirSync(join(repo, d), { recursive: true });
    put('src/deep/other.test.ts', TEST.replace('/part.ts', '/../part.ts')); put('.gitignore', 'node_modules\n');
    // A test of the app that needs the app's own packages, as `react` is for ChatInput.test.tsx.
    put('apps/pwa/package.json', '{"name":"app","version":"1.0.0"}\n'); put('apps/pwa/bun.lock', '{"lockfileVersion":1,"workspaces":{"":{"name":"app"}},"packages":{}}\n');
    put(`${lib}/package.json`, '{"name":"lib","version":"1.0.0","main":"index.js"}\n'); put(`${lib}/index.js`, 'module.exports = 7;\n');
    put('apps/pwa/app.test.ts', "import { expect, test } from 'bun:test';\nimport lib from 'lib';\ntest('the app', () => { expect(lib as unknown).toBe(7); });\n");
    // A scene that a failure names is asked like a test file: main has PART, its half-green twin is no pass, and it knows no other.
    put('bin/elanous.mjs', "const [, , , , s] = process.argv; if (s === 'fleet/PART') console.log('GREEN fleet:PART · 1 scene × 5 seed (both) · pass 5/5 · 9ms'); else if (s === 'fleet/PART-HALF') console.log('GREEN fleet:PART-HALF · 1 scene × 5 seed (both) · pass 4/5 · 9ms'); else process.exit(1);\n");
    git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'more']); git(repo, ['push', '-q', 'origin', 'HEAD:main']); git(repo, ['fetch', '-q', 'origin']);
    // The goal leaves HQ as the conductor writes it.
    const goal = (task: string) => batchGoalFromRow({ id: 'FU-MAIN-SIM', kind: 'main-red', external: true, why: 'failure-inbox sim', done: GREEN_EVIDENCE_PERMISSION, goal: `Task: ${task}` } as GoalRow, `Task: ${task}\nNever skip, delete or loosen a test.\n`, null);
    const two = 'Resolve src/part.test.ts and other.test.ts', sent = [two, 'Resolve the failure in src/part.test.ts'].map(t => goal(t).redTest ?? null);
    const rows = async (task: string) => (await openRows({ goal: goal(task).goal, checkout: repo, reply: '', signal: new AbortController().signal })).map(r => [r.id, /deleted/.test(r.reason) ? 'deleted' : r.unmeasured ? 'unmeasured' : 'red']);
    const red = await rows(two);
    put('src/part.ts', '// finished\n'); const green = await rows(two);
    const never = await rows('Resolve the failure in src/never.test.ts');
    rmSync(join(repo, 'src/part.test.ts')); const gone = await rows('Resolve the failure in src/part.test.ts'), committed = (git(repo, ['commit', '-qam', 'drop it']), await rows('Resolve the failure in src/part.test.ts'));
    const allowed = await rows('Delete the obsolete test src/part.test.ts');
    const app = await askRedTest({ repo, file: 'apps/pwa/app.test.ts', goal: 'FU-MAIN-SIM', most: 120 });
    const scenes: unknown[] = [];
    for (const s of ['PART', 'PART-HALF', 'PART-NEW']) {
      const a = await askRedTest({ repo, file: `scene:fleet/${s}`, goal: 'FU-MAIN-SIM', most: 120 }), end = await openRows({ goal: `Repair it.${askFirstLine('FU-MAIN-SIM', `scene:fleet/${s}`)}`, checkout: repo, reply: '', signal: new AbortController().signal });
      scenes.push([a.word, / pr=none test-green [a-f0-9]{40} 5 pass 0 fail$/u.test(a.said), end.map(r => r.reason.split(':')[0])]);
    }
    const got = { sent, red, green, never, gone, committed, allowed, app: app.word, scenes };
    ctx.recorder.event('repair-all', { ...got, said: app.said });
    const want = { sent: [null, 'src/part.test.ts'], red: [['TEST1', 'red'], ['TEST2', 'red']], green: [], never: [['TEST', 'unmeasured']], gone: [['TEST', 'deleted']], committed: [['TEST', 'deleted']], allowed: [], app: 'green', scenes: [['green', true, []], ['not-green', false, ['red fleet/PART-HALF']], ['not-green', false, ['red fleet/PART-NEW']]] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'a named test was not measured, or a removed one counted as repaired', diff: JSON.stringify({ got, want, said: app.said }) }
  },
}];
