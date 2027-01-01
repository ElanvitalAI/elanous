// «멈춰» ends every member of the team one chat started, and says who did not end. Real: work_together, its engines, the member's
// own task list, convene_organ, the organ's driver and engine, the store and the stage's reducer. Played: the words of the models
// and the bodies of the organ's Elans.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { globalAgentRegistry } from '../../../agent/registry.js';
import { conveneTurn, dispatchConveneOrgan, startConveneOrgan } from '../../../boot/daemon-tools/convene-organ.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import type { LiveElanHandle } from '../../../kit/elan-organ/live.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { appendOrganEvent, readOrganState, runOrganTick } from '../../../kit/elan-organ/store.js';
import { TEAM_RUN_PREFIX, teamRunOrgan } from '../../../kit/team-run/events.js';
import { saysStopTeam } from '../../../kit/team-run/policy.js';
import { stopTeamsOf, teamRunsOf } from '../../../kit/team-run/run.js';
import type { LLMProvider } from '../../../llm.js';
import { runLiveOrganCli, type LiveOrganMission } from '../../../loop-agent/v5/elan-cli.js';
import { SessionCache } from '../../../session/cache.js';
import { runWorkTogetherMember } from '../../../skills/tools/work-together-member.js';
import { dispatchWorkTogether } from '../../../skills/tools/work-together.js';
import { createArtifactsLedger } from '../../../work-canvas/artifacts-ledger.js';
import { foldStage, type StageLine, type StageState } from '../../../work-canvas/elan-stage.js';
import { elanStagePolicy } from '../../../work-canvas/elan-stage-policy.js';
import { workCanvasRuntime } from '../../../work-canvas/index.js';
import { createOrganEventStore } from '../../../work-canvas/organ-event-store.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { handleWorkCanvas } from '../../../work-canvas/work-canvas-api.js';
import { renderPwa, type RenderedPage } from '../desktop/overview-render.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const NAMES = ['alice', 'bob', 'carol'] as const;
const three = (goal: string) => JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'three' }, spec: {
  goal, bodies: { reader: { needs: { verbs: ['make'] } } }, failure: { retry: 0 },
  topology: { pattern: 'blackboard', tasks: ['first', 'second', 'third'], workers: NAMES.map(name => ({ name, body: 'reader' })), claimFor: '60s' },
} });
type Result = Record<string, unknown>;

/** Members whose model writes a first word and then thinks on, until it is stopped. A deaf one is a body elsewhere that does not
 *  answer the stop: it goes on for as long as the scene wants (a model that is deaf is left by the member's own body). */
function thinking(root: string, deaf?: (prompt: string) => boolean, silent?: (prompt: string) => boolean) {
  const doors: (() => void)[] = [];
  let begun = 0, asked = 0, elsewhere = 0;
  // Each member has its own places: a busy server must not decide how many of the six may start.
  const member: typeof runWorkTogetherMember = (args, opts) => {
    if (args.description === 'Synthesize member findings') return Promise.resolve({ ok: true, output: 'All three.' });
    if (deaf?.(String(args.prompt))) {
      opts.lifecycle?.started(); begun += 1; elsewhere += 1;
      return new Promise(resolve => { doors.push(() => { elsewhere -= 1; resolve({ ok: false, output: 'too late', why: 'too late' }); }); });
    }
    const provider: LLMProvider = {
      name: 'played', defaultModel: 'played', available: () => true,
      async *streamChat(_messages, options) {
        begun += 1;
        const signal = (options as { signal?: AbortSignal } | undefined)?.signal ?? opts.signal;
        if (!silent?.(String(args.prompt))) yield { type: 'text', delta: `{"answer":"I read ${join(root, 'notes/plan.md')} and /home/someone/other/secret.txt` };
        await new Promise<void>((resolve, reject) => {
          doors.push(resolve);
          signal?.addEventListener('abort', () => { asked += 1; reject(new Error('stopped')); }, { once: true });
          if (signal?.aborted) reject(new Error('stopped'));
        });
        yield { type: 'text', delta: ' well","shared":[]}' };
      },
      async *chat() {},
    };
    return runWorkTogetherMember(args, { ...opts, provider, allowDefaultBridge: false, sessionCache: new SessionCache(), resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }) });
  };
  return { member, open: () => { for (const go of doors.splice(0)) go(); }, begun: () => begun, asked: () => asked, elsewhere: () => elsewhere };
}
const until = async (what: string, seen: () => boolean) => {
  for (let i = 0; i < 1000 && !seen(); i++) await new Promise(resolve => setTimeout(resolve, 10)); // source: at most 10 s on a full server
  assert.ok(seen(), what);
};
const living = () => globalAgentRegistry.list().filter(task => task.state === 'running' || task.state === 'pending').length;
const stage = (lines: readonly StageLine[]): StageState => foldStage(lines, elanStagePolicy(workCanvasPolicy()));
const linesOf = (organ: string): StageLine[] => [...workCanvasRuntime(effectiveInstanceRoot()).store.all(organ) ?? []];
const statuses = (state: StageState): Record<string, string> => Object.fromEntries(state.order.filter(id => id !== state.captain).map(id => [state.tiles[id]!.name, state.tiles[id]!.status]));
const start = (chat: string, goal: string, root: string, member: typeof runWorkTogetherMember, signal?: AbortSignal): Promise<Result> =>
  dispatchWorkTogether({ document: three(goal), why: 'person-chose' }, { surface: 'chat', sessionId: chat, agentCwd: root, ...(signal ? { signal } : {}) }, undefined, undefined, member) as Promise<Result>;

async function sixWays(ctx: SimWorldScenarioContext): Promise<void> {
  const root = ctx.universeRoot, before = living();
  // Two chats, a team in each. The stop button of the first ends its three members and nobody else.
  // Bob has said nothing yet when the stop comes.
  const a = thinking(root, undefined, prompt => prompt.includes('"task":"second"')), b = thinking(root), button = new AbortController();
  const first = start('chat-a', 'Which way?', root, a.member, button.signal), second = start('chat-b', 'What else?', root, b.member);
  const early = (which: string) => (result: Result) => { over.push(`${which}: ${JSON.stringify(result)}`); }, over: string[] = [];
  void first.then(early('a')); void second.then(early('b'));
  await until('six members work', () => over.length > 0 || a.begun() === 3 && b.begun() === 3);
  assert.deepEqual(over, [], `a run ended before its six members worked: ${over.join(' ')}`);
  assert.equal(living() - before, 6);
  button.abort();
  const stopped = await first;
  assert.equal(living() - before, 3, 'only the three members of the other chat go on');
  assert.equal(b.asked(), 0, 'nobody asked the other chat to stop');
  assert.equal(stopped.stopped, true);
  assert.deepEqual([...stopped.ended as string[]].sort(), ['alice: first', 'bob: second', 'carol: third']);
  assert.deepEqual(stopped.left, []);
  assert.deepEqual(teamRunsOf('chat-a'), []);
  // A run that has ended is not stopped a second time.
  assert.deepEqual(await stopTeamsOf('chat-a', 'again'), []);
  assert.equal(a.asked(), 3, 'each member was asked once');
  b.open();
  const other = await second;
  assert.equal(other.ok, true, JSON.stringify(other));
  assert.deepEqual(await stopTeamsOf('chat-b', 'too late'), []);
  assert.equal(living(), before);

  // The lines, through the real store and the real reducer.
  const organ = teamRunOrgan(String(stopped.runId)), lines = linesOf(organ), shown = stage(lines);
  assert.deepEqual(statuses(shown), { alice: 'stopped', bob: 'stopped', carol: 'stopped' });
  assert.equal(shown.phase, 'dissolved');
  assert.equal(shown.summary, 'Stopped: 3 ended, none left.');
  const types = lines.map(line => String(line.type));
  for (const type of ['member.waiting', 'node.started', 'node.progress', 'team.stopped']) assert.ok(types.includes(type), `${type} in ${types.join(' ')}`);
  assert.equal(lines.filter(line => line.type === 'node.failed' && line.stopped === true).length, 3);
  const kept = JSON.stringify(lines);
  assert.ok(!kept.includes('ended in error'), `the words of the engine stand as words of a member: ${kept}`);
  assert.ok(!shown.effects.some(effect => effect.red), 'nothing went wrong');
  assert.ok(kept.includes('notes/plan.md') && !kept.includes(root) && !kept.includes('/home/someone'), kept);
  // Nothing visible changes: the runs stand in no list of organs, and are read by their number.
  const { store } = workCanvasRuntime(effectiveInstanceRoot());
  assert.ok(store.list().every(row => !row.organ.startsWith(TEAM_RUN_PREFIX)));
  assert.ok(store.list({ prefix: TEAM_RUN_PREFIX }).some(row => row.organ === organ));

  // One member does not hear the stop: it is named, not hidden, in the answer and in the lines. The words do it this time.
  const which = Math.floor(ctx.random() * NAMES.length), task = ['first', 'second', 'third'][which]!;
  const c = thinking(root, prompt => prompt.includes(`"task":"${task}"`));
  const third = start('chat-c', 'And now?', root, c.member);
  await until('three members work', () => c.begun() === 3);
  assert.ok(saysStopTeam('멈춰!') && !saysStopTeam('버스가 멈춰 있어'));
  const [said] = await stopTeamsOf('chat-c', 'The person wrote «stop».');
  const named = await third;
  assert.deepEqual(named.left, [`${NAMES[which]}: ${task}`]);
  assert.equal((named.ended as string[]).length, 2);
  assert.deepEqual(said?.left, named.left);
  assert.deepEqual([living() - before, c.elsewhere()], [0, 1], 'the named one is the one that still runs');
  const late = teamRunOrgan(String(named.runId));
  assert.equal(statuses(stage(linesOf(late)))[NAMES[which]!], 'running', 'the stage does not call it ended');
  c.open();
  await until('the named member ends', () => c.elsewhere() === 0);
  await until('and its line follows', () => statuses(stage(linesOf(late)))[NAMES[which]!] === 'stopped');
}

/** What goes from one to another: a hand-over and a result that is sent back, as the engines do it. */
async function passedOn(ctx: SimWorldScenarioContext): Promise<void> {
  const run = async (chat: string, topology: unknown, answers: string[]) => {
    const result = await dispatchWorkTogether({ why: 'person-chose', document: JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'passed' }, spec: {
      goal: 'Say it', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } }, topology, failure: { retry: 0 } } }) },
    { surface: 'chat', sessionId: chat, agentCwd: ctx.universeRoot }, { check: async () => ({ status: 'passed', evidence: 'seen' }),
      launch: async ({ task }, _signal, lifecycle) => { if (task.taskId === 'one-answer-synthesis') return { ok: true, output: 'Said.' }; lifecycle?.started(); return { ok: true, output: answers.shift()! }; } });
    assert.equal(result.ok, true, JSON.stringify(result));
    const newest = workCanvasRuntime(effectiveInstanceRoot()).store.list({ prefix: TEAM_RUN_PREFIX }).find(row => row.title === (topology as { pattern: string }).pattern)!;
    return stage(linesOf(newest.organ));
  };
  const handed = await run('chat-d', { pattern: 'handoff', agents: [{ name: 'alice', body: 'maker', scope: 'first' }, { name: 'bob', body: 'checker', scope: 'second' }], first: 'alice', maxHandoffs: 2 },
    ['{"done":"one","open":"two","to":"bob","refusal":"not mine"}', '{"done":"both","open":"","result":"finished"}']);
  assert.deepEqual(statuses(handed), { alice: 'done', bob: 'done' });
  assert.ok(handed.effects.some(effect => effect.kind === 'handoff'));
  const returned = await run('chat-e', { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 },
    ['a try', '{"pass":false,"check":"tests","evidence":"private words"}', 'better', '{"pass":true}']);
  assert.deepEqual(statuses(returned), { make: 'done', verify: 'done' });
  assert.ok(returned.effects.some(effect => effect.kind === 'reject'), 'the return is drawn as a return');
  assert.equal(returned.phase, 'dissolved');
}

/** An organ of three Elans, stopped in the middle. `deaf` = the Elan that does not end when it is asked to. */
async function organStops(ctx: SimWorldScenarioContext, chat: string, deaf: number | null): Promise<void> {
  const root = join(ctx.universeRoot, chat), organ = 'weekly-rnd-rollup';
  mkdirSync(root, { recursive: true });
  const shipped = loadOrgans().find(row => row.spec?.level === 'live')!, task = shipped.spec!.members.find(member => member.kind === 'task')!;
  const fixture = { ...shipped, name: organ, spec: { ...shipped.spec!, id: organ, form: { ...shipped.spec!.form, unitsAtLeast: 1 },
    members: [...shipped.spec!.members.filter(member => member.kind !== 'task'), { ...task, max: 3 }] } };
  const policy = workCanvasPolicy(), store = createOrganEventStore({ dir: join(root, 'stage'), policy, ledger: createArtifactsLedger(join(root, 'artifacts'), policy) });
  const running = new Set<string>(), stops: string[] = [], reports: string[] = [], ends: (() => void)[] = [];
  let count = 0;
  const begin = async (): Promise<LiveElanHandle> => {
    const index = count++, elan = `elan-${index}`;
    running.add(elan);
    let end!: (value: Awaited<LiveElanHandle['done']>) => void;
    const done = new Promise<Awaited<LiveElanHandle['done']>>(resolve => { end = resolve; });
    const finish = () => { running.delete(elan); end({ verdict: 'failed', reason: 'stopped: chat', artifacts: [] }); };
    if (index === deaf) ends.push(finish);
    return { elan, done, stop() { stops.push(elan); if (index !== deaf) setTimeout(finish, 20); } }; // source: a member ends a moment after it was asked
  };
  const button = new AbortController();
  const wrapped: typeof startConveneOrgan = (args, project, _ports, from) => startConveneOrgan(args, project, { load: () => [fixture], stateRoot: () => root,
    run: (id: string, mission: LiveOrganMission) => runLiveOrganCli(id, undefined, null, true, mission, { stateRoot: root, load: () => [fixture],
      decompose: async (_root, spec, goal) => ({ spec, record: {}, units: ['one', 'two', 'three'].map(unit => ({ id: unit, role: task.role, title: unit, goal, files: [`${unit}.md`], checks: [] })) }),
      post: async (ref, body) => !('error' in store.append(ref, body.events, body)),
      deps: async spec => ({ now: () => new Date(), sleep: ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, 60_000)).unref()), // source: the driver's own tick; only a stop or an end wakes it earlier
        emit: line => appendOrganEvent(root, line), recoverState: () => readOrganState(root, organ),
        tick: (facts, now, deps) => runOrganTick(spec, root, facts, now, deps, deps.ownerGeneration, deps.ownerPhase),
        brainOf: () => ({ declared: null, grade: null, route: 'played', family: 'played', channel: 'native', model: 'played', skipped: [] }),
        brainReport: (_brain, result) => { if (!result.ok) reports.push(result.error); return null; },
        door: { async open(_need, _brain, spawn) { const handle = await spawn(); return 'refused' in handle ? handle : { body: `elan:${handle.elan}`, handle }; }, release() {} },
        start: begin }) }) }, from);
  const call = conveneTurn.run({ project: undefined, member: false }, () => dispatchConveneOrgan({ organ, mission: 'Report' }, { cwd: root, signal: button.signal, sessionId: chat }, wrapped)) as Promise<Result>;
  await until('three Elans work', () => running.size === 3);
  button.abort();
  const result = await call;
  assert.equal(result.status, 'stopped');
  assert.equal(stops.length, 3, 'each Elan was asked once');
  assert.equal((result.left as string[]).length, deaf === null ? 0 : 1, JSON.stringify(result));
  assert.equal((result.ended as string[]).length, deaf === null ? 3 : 2);
  assert.equal(running.size, (result.left as string[]).length, 'the named ones are the ones that still run');
  const lines = () => [...store.all(String(result.stageRef)) ?? []] as StageLine[];
  await until('the stage hears it', () => lines().some(line => line.type === 'team.stopped'));
  if (deaf !== null) {
    assert.ok(!lines().some(line => line.type === 'organ.dissolved'), 'an organ with an Elan that runs is not called over');
    assert.throws(() => wrapped({ organ, mission: 'Again' }, undefined, undefined, chat), /still ending/);
    for (const end of ends) end();
  }
  await until('the organ is free again', () => readOrganState(root, organ)?.phase === 'dormant');
  await until('its last line is written', () => lines().at(-1)?.type === 'memory.saved');
  const shown = stage(lines());
  assert.deepEqual(shown.order.filter(id => id !== shown.captain).map(id => shown.tiles[id]!.status), ['stopped', 'stopped', 'stopped']);
  assert.equal(count, 3, 'no Elan was started after the stop');
  assert.deepEqual(reports, [], 'a stop is no failure of a brain');
  assert.deepEqual(teamRunsOf(chat), []);
}

/** The one line of the chat, on the real page against the real routes, while a real team works. The clock is set ahead, so that nobody waits. */
async function oneLine(ctx: SimWorldScenarioContext): Promise<void> {
  const root = ctx.universeRoot, pages: RenderedPage[] = [], opened: unknown[] = [];
  const AHEAD_MS = 20_000; // source: more than line.show_after_ms and less than line.quiet_after_ms of graphs/policies/team-run.yaml
  let ahead = 0;
  const RealDate = Date;
  const service = async (path: string, method: string, body: unknown, signal?: AbortSignal | null): Promise<unknown> => {
    const { store, ledger, policy } = workCanvasRuntime(effectiveInstanceRoot());
    const answer = await handleWorkCanvas(new Request(`http://device${path}`, { method, ...(signal ? { signal } : {}), ...(method === 'POST' && body ? { body: JSON.stringify(body) } : {}) }),
      { authorize: () => true, store, ledger, policy, graphRunsDir: join(root, 'graph-runs') });
    if (!answer?.ok) throw new Error(`${method} ${path}: ${answer?.status}`);
    return answer.json();
  };
  const page = async (chat: string): Promise<RenderedPage> => {
    const client = { fetchJson: (path: string, init?: RequestInit) => service(path, init?.method ?? 'GET', init?.body, init?.signal) };
    const shown = await renderPwa('../../../../apps/pwa/src/components/chat/TeamLine.tsx', 'TeamLine', () => ({}),
      { client, sessionId: chat, busy: true, stopSentences: { current: [] }, shown: null, onShow: (organ: unknown) => { opened.push(organ); } }, { sessionId: chat });
    pages.push(shown);
    return shown;
  };
  const line = (of: RenderedPage) => of.doc.querySelector('[data-el="chat.team"]');
  const settle = async (of: RenderedPage, what: string, seen: () => boolean) => {
    for (let i = 0; i < 300 && !seen(); i++) await of.act(() => new Promise(resolve => setTimeout(resolve, 20))); // source: at most 6 s on a full server
    assert.ok(seen(), `${what}: ${of.doc.body.textContent}`);
  };
  globalThis.Date = class extends RealDate {
    constructor(...at: unknown[]) { super(...((at.length ? at : [RealDate.now() + ahead]) as [number])); }
    static override now() { return RealDate.now() + ahead; }
  } as DateConstructor;
  try {
    // Twenty short questions start nobody: no run is kept for the chat, and there is no line.
    const quiet = await page('chat-short');
    for (let i = 0; i < 20; i++) await quiet.act(() => new Promise(resolve => setTimeout(resolve, 1)));
    assert.equal(line(quiet), null);
    assert.equal(workCanvasRuntime(effectiveInstanceRoot()).store.list({ chat: 'chat-short' }).length, 0);

    // Three work. A team that is over at once gets no line; one that goes on gets the counts of the record.
    const crew = thinking(root), run = start('chat-line', 'Which way?', root, crew.member), here = await page('chat-line');
    await until('three members work', () => crew.begun() === 3);
    await here.act(() => new Promise(resolve => setTimeout(resolve, 50)));
    assert.equal(line(here), null, 'no line in the first seconds');
    ahead = AHEAD_MS;
    await settle(here, 'the line comes', () => line(here) !== null);
    const { store } = workCanvasRuntime(effectiveInstanceRoot()), organ = store.list({ chat: 'chat-line' })[0]!.organ;
    assert.equal(line(here)!.getAttribute('data-team'), organ);
    assert.equal(line(here)!.querySelector('[role="status"]')!.textContent, ` · ${Object.values(statuses(stage(linesOf(organ)))).filter(status => status === 'running').length} at work`);
    assert.equal(here.doc.querySelectorAll('[data-elanous-elan-stage]').length, 0, 'the chat stays the chat');
    assert.deepEqual(opened, []);
    await here.act(() => (here.doc.querySelector('[data-el="chat.team.show"]') as HTMLElement).click());
    assert.deepEqual(opened, [organ], 'the stage opens on the press');
    // «Stop» on the line: all three end, and the line says so.
    await here.act(() => (here.doc.querySelector('[data-el="chat.team.stop"]') as HTMLElement).click());
    const stopped = await run;
    assert.deepEqual([(stopped.ended as string[]).length, stopped.left], [3, []]);
    await settle(here, 'the result line', () => line(here)?.getAttribute('data-state') === 'stopped');
    assert.equal(here.doc.querySelector('[data-el="chat.team.stop"]'), null);
    // A chat that opens afterwards does not bring the old run back, and the routes know nothing of a run that is over.
    assert.equal(line(await page('chat-line')), null);
    await assert.rejects(service(`/v1/organs/${organ}/stop`, 'POST', null), /404/);
  } finally { globalThis.Date = RealDate; for (const one of pages.reverse()) await one.close(); }
}

/** The scene brings its own models: a simulated run, or a test before this one in the same process, may have put the common fake in every place. */
const FAKE = ['ELANOUS_LLM_MODE', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER', 'ELANOUS_UX_SIM_RUN_ID', 'ELANOUS_SIM_UNIVERSE'] as const;
const inOwnUniverse = async (ctx: SimWorldScenarioContext, work: () => Promise<void>): Promise<{ ok: true }> => {
  const state = process.env.ELANOUS_STATE_DIR, folder = getElanousConfigDirOverride();
  const fake = FAKE.map(key => process.env[key]);
  for (const key of FAKE) delete process.env[key];
  process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
  setElanousConfigDir(ctx.universeRoot);
  try { await work(); return { ok: true }; }
  finally {
    FAKE.forEach((key, i) => { if (fake[i] !== undefined) process.env[key] = fake[i]; });
    if (state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = state;
    if (folder) setElanousConfigDir(folder); else resetElanousConfigDir();
  }
};
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'STOP-ENDS-THE-WHOLE-TEAM', title: 'The stop of one chat ends the members of its own team and names who did not end', run: ctx => inOwnUniverse(ctx, async () => { await sixWays(ctx); await passedOn(ctx); }) },
  { id: 'TEAM-HAS-ONE-LINE-IN-THE-CHAT', title: 'A team at work is one line in the chat; its stage opens on a press only, and its stop is true', run: ctx => inOwnUniverse(ctx, () => oneLine(ctx)) },
  { id: 'STOP-ENDS-THE-ELANS-OF-AN-ORGAN', title: 'The stop of one chat ends the Elans of the organ it convened', run: ctx => inOwnUniverse(ctx, async () => { await organStops(ctx, 'organ-a', null); await organStops(ctx, 'organ-b', Math.floor(ctx.random() * 3)); }) },
];
