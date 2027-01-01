// Done-when: A body cut off by its tool limit, or dead without a word, leaves a changed file; the next body starts from that file with another brain, at once.
// Done-when: The same goal is cut a third time → a repair item that names every cut, never a fourth body.
// Done-when: A checked blocker or a refused action is never handed on.
//
// CUT-BODY-GOES-ON (12-23). The real conductor nodes (place · harvest · autopsy), the real checkpoint and seed doors over git repos in the
// universe, and the real brain door choose here; only the body and the network hop are played by the scene.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cutOf } from '../../../kit/fleet-conductor/cut-body.js';
import { readBatchOutcome } from '../../../kit/fleet-conductor/batch-read.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { accountPinFor, loadFleetConductorPolicy, nodeAutopsy, nodeCards, nodeHarvest, nodePlace, readLedger, type BatchGoalRow, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor } from '../../../kit/fleet-conductor/mission-brain.js';
import { liveFetchCheckpoints, liveSeedResume } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, snapshotCheckpoint, spotCheckpointPolicyPath, type SpotCheckpointPolicy } from '../../../worker/spot-checkpoint.js';
import { BACKENDS, makeDoor } from '../supervisors/FAILED-GOAL-NEXT-BRAIN.js';
import type { SimWorldScenario } from '../types.js';
import { makeWorld } from './spot-work-checkpoint.js';
import { FOUND, childHarness, failedChild } from './child-gets-the-whole-context.js';
import { codeMemberScene } from './subagent-code-member.js';

const ID = 'GOAL-CUT-BODY-GOES-ON-PROOF', GOAL = 'CUT-CELL', EARLIER = 'fc-earlier', HOSTS = ['worker-a', 'worker-b'];
const WHO = { GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' };
const git = (cwd: string, args: readonly string[], env: Record<string, string> = {}) =>
  execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...WHO, ...env } }).trim();

/** One goal on two servers · each of `ends` ends one body that left one more file · null = its batch ends without an answer for it ·
 *  `shut` = how often the first server does not hand over its files · `dead` = its process is gone and nothing was written, the words the live read gives (batch-read.ts). */
type End = string | null | { readonly dead: string; readonly empty?: true } | { readonly unreadable: string; readonly empty?: true } | { readonly unreadThen: string; readonly empty?: true } | { readonly said: object; readonly empty?: true };
const read = (end: { readonly dead: string }) => readBatchOutcome({ status: 0, stdout: `FLEET_BATCH_DIED\n${end.dead}` });
export async function run(universe: string, ends: readonly End[], path: 'capsule' | 'mission' | 'subagent' = 'capsule', prefers: 'capsule' | 'mission' = path === 'mission' ? path : 'capsule', other: Partial<GoalRow> = {}, shut = 0, drive?: (d: ConductorDeps, end: End) => void) {
  mkdirSync(universe, { recursive: true });
  const world = makeWorld(universe), policy = loadFleetConductorPolicy();
  const shipped = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
  const checkpoint: SpotCheckpointPolicy = { ...shipped, hq: { ...shipped.hq, store: join(universe, 'store') } };
  const start = Date.parse('2026-12-22T01:30:00Z'), dir = join(universe, 'loop-agents', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  if (path === 'subagent') assert.equal((await setOpsValue({ key: 'capsule-isolation.yaml#capsule.isolation.max_subagent_level', value: 3, by: 'OP', why: 'Synthetic opening' }, { stateRoot: universe })).ok, true);
  const goal: GoalRow = { id: GOAL, title: GOAL, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '',
    status: 'verified', attempts: 0, at: new Date(start).toISOString(), triedHosts: [], goal: path === 'subagent' ? 'Edit src/kit/a.ts; test: src/kit/a.test.ts.' : 'Edit.', ...other };
  // The fleet did other work before: in a fleet of one goal its single failure would be half of everything, a mass case that holds the goal.
  const before = { id: EARLIER, host: 'worker-z', state: 'harvested', failuresTold: true, at: new Date(start - 86_400_000).toISOString(), finishedAt: new Date(start - 86_000_000).toISOString(),
    goals: Array.from({ length: 40 }, (_, i) => `EARLIER-${i}`) };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [GOAL]: goal }, batches: { [EARLIER]: before }, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: prefers }, spot: { implement: prefers } }, limited: {} }));
  const door = makeDoor(universe, start, Date.parse('2026-12-26T21:58:00Z'));
  const bodies: { brain: string; text: string; host: string; mission?: true; kind?: string; base?: string }[] = [], mails: string[] = [];
  let out: ReturnType<ConductorPorts['readBatch']> = null, mission: ReturnType<NonNullable<ConductorPorts['readMission']>> = { status: 'running', id: 'm' }, batchReads = 0;
  const repo = (host: string) => host === HOSTS[0] ? world.spot : world.next;
  const never = () => { throw new Error('unexpected port'); };
  const door2 = { policy: checkpoint, storeAbs: checkpoint.hq.store, remoteRepo: '~/fleet-repo', url: repo, hqRepoAbs: world.hq };
  const ports: ConductorPorts = {
    boards: never, throughput: never, boardList: never, boardSet: never, brain: never, pregateStart: never, pregatePoll: never, prReady: never,
    prView: () => null, hosts: () => HOSTS, githubLogin: () => path !== 'mission', readMission: () => mission, missionBrain: (ask, relay) => missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe: () => null, relay }, ask),
    launchMission: (host, _b, text, launch) => { bodies.push({ brain: 'backend' in launch && launch.backend || launch.agent, text, host, mission: true }); return { ok: true, id: 'm' }; }, readBatch: () => { batchReads++; return out; }, missionAvailable: () => ({ door: 'native', why: 'sim' }), relayDoor: () => ({ door: 'none', why: 'sim' }),
    mail: (_key, _from, _to, body) => { mails.push(body); return true; },
    // a host that can take a subagent: its cores and memory are known
    ...(path === 'subagent' ? { batchHost: (hostname: string) => ({ hostname, cpus: 16, load1: 0, freeRamMb: 64_000, totalRamMb: 64_000 }) } : {}),
    launch: (host, _b, goals: readonly BatchGoalRow[], env, kind) => { bodies.push({ kind, brain: env.ELANOUS_LLM_MODEL ?? env.ELANOUS_LLM_PROVIDER ?? '', text: goals[0]!.goal, host, ...(goals[0]!.base ? { base: goals[0]!.base } : {}) }); return { ok: true, detail: 'launched' }; },
    accountPin: (host, spread) => accountPinFor(false, policy.placement.account, provider => ({ verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'sim' }), undefined,
      missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe: () => null, relay: () => ({ why: 'no relay' }) }, { host, native: true, relay: false, capsule: true, ...(spread?.busy.length ? { avoid: spread.busy } : {}) })),
    fetchCheckpoints: host => shut-- > 0 ? { ok: false, detail: 'connection timed out' } : liveFetchCheckpoints(host, { ...door2, objectsFromAbs: world.hq }),
    seedResume: (host, row) => liveSeedResume(host, row, door2),
    // What headquarters does before a launch: it reads the named base in its own repository, and a name it does not have goes back to the line.
    capsulePreflight: (_host, asked) => {
      const bases: Record<string, string> = {}, retry: Record<string, string> = {};
      for (const g of asked) if (g.base) {
        try { bases[g.id] = git(world.hq, ['rev-parse', '--verify', '--end-of-options', `${g.base}^{commit}`]); } catch { retry[g.id] = `headquarters does not have ${g.base}`; }
      }
      return { goals: {}, placement: null, bases, ...(Object.keys(retry).length ? { retry } : {}) };
    },
  };
  const at = (min: number): ConductorDeps => ({ now: new Date(start + min * 60_000), dir, runId: 'sim', ports, checkpoint,
    policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, forcedCapsule: prefers === 'capsule', ...(path === 'subagent' ? { subagentShare: 1 } : {}) } } });
  const base = git(world.spot, ['rev-parse', 'HEAD']);
  let files: string[] = [];
  const placed: number[] = [], late = shut > 0;
  const unreadReads: Array<{ status: string; cuts: GoalRow['cuts']; reports: number; portReads: number; silentTicks: number | undefined }> = [];
  nodePlace(at(0));
  for (const [n, end] of ends.entries()) {
    const body = bodies[n];
    if (!body) break;
    // The body does what its goal text says: start at the saved commit when one is named. Then it writes a file and is cut.
    const folder = join(universe, `body-${n}`);
    git(repo(body.host), ['worktree', 'add', '--detach', '-q', folder, base]);
    const from = /`git merge --ff-only ([0-9a-f]{40})`/.exec(body.text)?.[1];
    if (from) git(folder, ['merge', '-q', '--ff-only', from]);
    if (end === null || typeof end === 'string' || !end.empty) writeFileSync(join(folder, `part-${n}.ts`), `export const part = ${n};\n`);
    files = git(folder, ['ls-files', '--cached', '--others']).split('\n').filter(f => f.startsWith('part-')).sort();
    snapshotCheckpoint({ goalId: GOAL, baseSha: base, reason: 'ended unfinished', refPrefix: checkpoint.capsule.refPrefix, tmpIndex: join(universe, 'index'), git: (args, env) => git(folder, args, { ...env }) });
    if (end !== null && typeof end === 'object' && 'unreadThen' in end) {
      // The real transport decoder treats an SSH read failure as unreachable, not an end record.
      out = readBatchOutcome({ status: 255, stderr: 'simulated end-record read failure' });
      const priorReads = batchReads;
      nodeHarvest(at(n * 10 + 4)); nodeAutopsy(at(n * 10 + 4));
      const ledger = readLedger(at(n * 10 + 4)), waiting = ledger.goals[GOAL]!;
      unreadReads.push({ status: waiting.status, cuts: waiting.cuts, portReads: batchReads - priorReads, silentTicks: waiting.batch ? ledger.batches[waiting.batch]?.silentTicks : undefined, reports: failures(universe).filter(r => r.ref !== 'fleet:outcome' && JSON.stringify(r).includes(GOAL)).length });
    }
    const answer = end !== null && typeof end === 'object' && 'unreadThen' in end ? end.unreadThen : end;
    out = answer !== null && typeof answer === 'object' ? 'said' in answer ? JSON.stringify({ slots: 1, envelopes: [{ ...answer.said, id: GOAL }] }) : 'unreadable' in answer ? readBatchOutcome({ status: 0, stdout: `FLEET_BATCH_EXIT 1\n${answer.unreadable}` }) : read(answer) : JSON.stringify({ slots: 1, envelopes: answer === null ? [] : [{ id: GOAL, state: 'blocked', summary: answer }] });
    if (path === 'mission') mission = { status: 'failed', id: 'm', summary: String(end) };
    const turn = at(n * 10 + 5);
    if (drive) drive(turn, end); else nodeHarvest(turn);
    out = null; mission = { status: 'running', id: 'm' };
    if (readLedger(turn).goals[GOAL]?.status === 'autopsy') { nodeAutopsy(turn); nodeCards(turn); }
    nodePlace(at(n * 10 + 6));
    placed.push(bodies.length);
    if (late) { nodePlace(at(n * 10 + 7)); nodePlace(at(n * 10 + 9)); }
  }
  const seen = (kind: string): number => existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes(`"${kind}"`)).length : 0, events = seen('cut-body-goes-on');
  return { placed, unreadReads, none: seen('checkpoint-none'), given: seen('checkpoint-given-up'), bodies, files, mails, events, ship: Object.values(readLedger(at(99)).batches).find(b => b.id !== EARLIER)?.ship, goal: readLedger(at(99)).goals[GOAL]!,
    // every end of a body is counted in the inbox («fleet:outcome»); a repair is a case of its own
    repairs: failures(universe).filter(r => r.ref !== 'fleet:outcome' && JSON.stringify(r).includes(GOAL)).length };
}

const TOOLS = 'incomplete blocked · tool budget spent · turns 40';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'A body cut by its tool limit or by death is followed at once by another brain that starts from its files, at most twice',
  async run(ctx) {
    for (const [name, end] of [['tools', TOOLS], ['silent', null], ['died', { dead: '' }]] as const) {
      const r = await run(join(ctx.universeRoot, name), [end, 'incomplete blocked · blocked on access: gh said 403']);
      ctx.recorder.event(`cut-${name}`, { brains: r.bodies.map(b => b.brain), files: r.files, status: r.goal.status });
      assert.equal(r.bodies.length, 2, `${name}: the next body did not start at once`);
      assert.deepEqual(r.files, ['part-0.ts', 'part-1.ts'], `${name}: the next body did not start from the saved file`);
      assert.notEqual(r.bodies[1]!.brain, r.bodies[0]!.brain, `${name}: the same brain was sent again`);
      // the second body was refused: nobody goes on with that
      assert.deepEqual([r.goal.status, r.events, r.repairs], ['carded', 1, 0], `${name}: a refused end was handed on`);
    }
    // WORK-LEFT-OTHER-BODY: «blocked» with only work left. A subagent is followed by a child harness that is told why, a child harness by another brain.
    const GAVE_UP = 'incomplete blocked · gave up with work left: implementation remains incomplete. · turns 11';
    const NO_DELIVERY = "incomplete blocked · CODE validation failed: Error: ENOENT: no such file or directory, open 'code-deliverable.json' · turns 7";
    for (const [name, end, first, prefers] of [['gave-up', GAVE_UP, 'capsule'], ['light-gave-up', GAVE_UP, 'subagent'], ['light-no-delivery', NO_DELIVERY, 'subagent'],
      ['light-mission-preferred', GAVE_UP, 'subagent', 'mission']] as const) {
      const r = await run(join(ctx.universeRoot, name), [end, 'incomplete blocked · blocked on decision: a person decides'], first, prefers);
      ctx.recorder.event(name, { bodies: r.bodies.map(b => [b.kind, b.brain]), files: r.files, status: r.goal.status });
      assert.deepEqual(r.bodies.map(b => b.kind), [first === 'subagent' ? 'subagent' : 'child-harness', 'child-harness'], `${name}: the wrong body went on`);
      assert.deepEqual([r.files, r.events, r.goal.status], [['part-0.ts', 'part-1.ts'], 1, 'carded'], `${name}: the work was not taken over once`);
      if (first === 'subagent') assert.ok(r.bodies[1]!.text.includes(end.slice(0, 60)), `${name}: the child harness was not told what stopped the subagent`);
      assert.notEqual(r.bodies[1]!.brain, r.bodies[0]!.brain, `${name}: the same brain was sent again`);
    }
    // CHILD-GETS-THE-WHOLE-CONTEXT: the next body reads all the last one said, not only the end the ledger keeps.
    const told = (end: string) => `incomplete blocked · FIRST WORDS · ${'what I found out. '.repeat(80)}· ${end.slice('incomplete blocked · '.length)}`;
    for (const [path, SAID] of [['capsule', told(GAVE_UP)], ['mission', told(TOOLS)]] as const) {
      const r = await run(join(ctx.universeRoot, `told-${path}`), [SAID, 'incomplete blocked · blocked on decision: a person decides'], path);
      ctx.recorder.event(`told-${path}`, { bodies: r.bodies.length, told: r.bodies[1]?.text.includes('FIRST WORDS') });
      assert.ok(r.bodies[1]?.text.includes(SAID), `${path}: the next body was not told how the last one ended`);
    }
    // The real child: its summary names one line of a longer answer, and the next real child still reads all of it.
    for (const graph of [true, false]) {
      const said = await failedChild(join(ctx.universeRoot, `said-${graph}`), graph);
      assert.ok(said.state === 'failed' && !said.summary.includes('SECOND') && (graph || !said.summary.includes('FIRST')), said.summary);
      const r = await run(join(ctx.universeRoot, `told-real-${graph}`), [{ said }, 'incomplete blocked · blocked on decision: a person decides']);
      assert.equal(r.bodies.length, 2, `the unmodified failed child (graph ${graph}) was not re-placed: ${said.summary}`);
      const second = await childHarness(join(ctx.universeRoot, `second-${graph}`), r.bodies[1]!.text, { out: '{}' }, graph ? { deliverable: 'code' } : { runtime: 'eln' });
      const ff = second.args.indexOf('--feature-file');
      const delivered = [second.goalFile ?? '', ff >= 0 && existsSync(second.args[ff + 1]!) ? readFileSync(second.args[ff + 1]!, 'utf8') : '', ...second.args].join('\n');
      ctx.recorder.event('told-real', { graph, bodies: r.bodies.length });
      for (const line of FOUND.split('\n')) assert.ok(delivered.includes(line), `the second child was not told «${line}» (graph ${graph}): ${delivered.slice(0, 400)}`);
    }
    // The real child fails in the middle of a longer answer. Nothing of what it hands over is touched: the conductor reads it, and the child
    // harness that goes on is a real process too. All of the answer (start, middle, end) stands in what that process was started with.
    const SAID_ALL = ['FIRST: the reader opens the wrong file', ...Array.from({ length: 60 }, (_, i) => `I looked at part ${i} and it is right`),
      'MIDDLE: src/a.ts line 12 is the cause', ...Array.from({ length: 60 }, (_, i) => `I tried way ${i} and the test stayed red`), 'END: only the second test is still red'].join('\n');
    for (const [name, graph, detail, reply] of [
      ['graph', true, `implement-abort=brain-call-failed: LLM API 429: usage limit\n${SAID_ALL}`, ''],
      ['agent', false, '', `${SAID_ALL}\nCHILD_HARNESS_END budget the tool budget is spent`]] as const) {
      const first = await failedChild(join(ctx.universeRoot, `said-${name}`), graph, detail, reply, 'gate-failed');
      assert.ok(first.state === 'failed' && !first.summary.includes('MIDDLE'), `${name}: ${first.state} · ${first.summary}`);
      const r = await run(join(ctx.universeRoot, `told-real-${name}`), [{ said: first }, 'incomplete blocked · blocked on decision: a person decides']);
      assert.deepEqual(r.bodies.map(b => b.kind), ['child-harness', 'child-harness'], `${name}: nobody went on after ${first.summary}`);
      const next = await childHarness(join(ctx.universeRoot, `next-${name}`), r.bodies[1]!.text, { out: '{}' }, graph ? { deliverable: 'code' } : { runtime: 'eln' });
      const given = [...next.args, next.goalFile ?? ''].join('\n');
      ctx.recorder.event('told-real', { name, answer: SAID_ALL.length, given: given.length });
      const lost = SAID_ALL.split('\n').filter(line => !given.includes(line));
      assert.deepEqual(lost, [], `${name}: the next child was started without ${lost.length} lines of the last answer`);
    }
    // Only a new goal starts in a subagent, so only a new goal is followed by the child harness: a repair of an open pull request, a triage
    // and a goal bound to one mission brain are never given to a subagent, also where one could start and is preferred.
    for (const [name, other] of [['light-repair', { kind: 'land-repair' }], ['light-triage', { triage: [] }], ['light-mission', { missionAgent: 'codex' }]] as [string, Partial<GoalRow>][]) {
      const r = await run(join(ctx.universeRoot, name), [], 'subagent', 'capsule', other);
      ctx.recorder.event(name, { bodies: r.bodies.map(b => b.mission ? 'mission' : b.kind), status: r.goal.status });
      assert.ok(!r.bodies.some(b => b.kind === 'subagent'), `${name}: it was given to a subagent`);
    }
    // The same words around a refusal are nobody's to retry.
    assert.equal(cutOf('incomplete blocked · gave up with work left: permission denied on the folder · turns 3'), null);
    // A missing file that is not the delivery is a missing part of the work, and a person reads it.
    assert.equal(cutOf("incomplete blocked · CODE validation failed: Error: ENOENT: no such file or directory, open 'src/part.ts' · turns 3"), null);
    // Three bodies that give up are the end: no fourth one starts, and the repair item names all three.
    const gaveUp = await run(join(ctx.universeRoot, 'gave-up-thrice'), [GAVE_UP, GAVE_UP, GAVE_UP, GAVE_UP]);
    assert.deepEqual([gaveUp.bodies.length, gaveUp.goal.status, gaveUp.repairs, gaveUp.goal.why.match(/gave up: [^(]+ \(/g)?.length], [3, 'carded', 1, 3], gaveUp.goal.why);
    const thrice = await run(join(ctx.universeRoot, 'thrice'), [TOOLS, { dead: '' }, TOOLS, TOOLS]);
    ctx.recorder.event('cut-thrice', { bodies: thrice.bodies.length, why: thrice.goal.why, repairs: thrice.repairs });
    assert.deepEqual([thrice.bodies.length, thrice.files.length, thrice.goal.status, thrice.repairs], [3, 3, 'carded', 1]);
    assert.match(thrice.goal.why, /cut 3 times, needs a repair: tool limit: .* · body died.* · tool limit: /);
    // A server that has no disk left is the server's fault: no brain is blamed and no try is spent, and the next server goes on from the files.
    const DISK = 'ENOSPC: no space left on device';
    for (const [name, end] of [['full', { dead: DISK }], ['full-said', `incomplete blocked · ${DISK}`]] as const) {
      const full = await run(join(ctx.universeRoot, name), [end, 'incomplete blocked · blocked on access: gh said 403']);
      assert.deepEqual([full.events, full.goal.triedBrains, full.goal.infraRequeues, full.goal.attempts], [0, undefined, 1, 0], `${name}: the brain was blamed`);
      assert.deepEqual([full.bodies.map(b => b.host).sort(), full.files], [[...HOSTS], ['part-0.ts', 'part-1.ts']], `${name}: the work was lost with the server`);
    }
    // The failed server does not hand the files over at once: nobody starts without them. It answers a minute later and the next body has them,
    // or it stays silent past the wait and the goal starts over, said in the ledger.
    for (const [name, end] of [['shut', { dead: DISK }], ['shut-said', `incomplete blocked · ${DISK}`]] as const) for (const [times, files, given] of [[2, ['part-0.ts', 'part-1.ts'], 0], [9, ['part-1.ts'], 1]] as const) {
      const r = await run(join(ctx.universeRoot, `${name}-${times}`), [end, 'incomplete blocked · blocked on access: gh said 403'], 'capsule', 'capsule', {}, times);
      assert.deepEqual([r.placed[0], r.bodies.length, r.files, r.given], [1, 2, files, given], `${name} ${times}: the next body did not wait for the files of the failed server`);
    }
    // The failed server answers and holds nothing of this goal: its body wrote nothing, so the goal starts over at once and the ledger says why.
    const bare = await run(join(ctx.universeRoot, 'bare'), [{ dead: DISK, empty: true }, 'incomplete blocked · blocked on access: gh said 403']);
    assert.deepEqual([bare.placed[0], bare.files, bare.none, bare.given], [2, ['part-1.ts'], 1, 0], 'a goal without files waited, or nobody said so');
    // A mission has its own way to go on, also one whose work HQ delivers.
    const mission = await run(join(ctx.universeRoot, 'mission'), [TOOLS], 'mission');
    assert.deepEqual([mission.bodies[0]!.mission, mission.ship, mission.events], [true, true, 0], 'a mission was handed on here');
    // The real body driver on a server that cannot push: its process ends in the middle, and the unfinished file is saved where HQ takes it from.
    const body = await codeMemberScene(join(ctx.universeRoot, 'body'), 'ship-cut');
    assert.equal(body.ok, true, `the cut body saved nothing: ${JSON.stringify(body)}`);
    assert.equal(cutOf(String(body.summary)), 'body died', String(body.summary));
    // One word for each kind of cut, and the ends that stay with a person.
    assert.deepEqual(['stopped: goal timeout: wallclock-cap: 90 min', 'failed node rework (agent): LLM API 401: {"code":401}', 'agent exited with code 1: max turns',
      'the body is blocked on decision: a person decides', 'subagent result not exported, security files changed: a.ts', 'implement-abort=no-diff'].map(cutOf),
    ['goal timeout', 'brain limit', 'max turns', null, null, null]);
    return { ok: true };
  },
}];
