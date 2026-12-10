import { readFileSync } from 'node:fs';
import { loadVerbCatalog, type VerbEntry } from '../../../graph-runner/verb-catalog.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { openCliWorkerTab } from '../../../els/cli-worker-tab.js';
import { createElsCore } from '../../../els/core.js';
import { emptyJournal } from '../../../els/space.js';
import { tabBadge } from '../../../els/tab-badge.js';
import { createUnifiedWorkerRegistry } from '../../../els/worker-registry.js';
import type { CliWorkerSession, WorkerSessionEvent } from '../../../agent-mission/cli-worker-session.js';
import { classifyHand, deadlineCardBody, readHandStallPolicy, stallStep } from '../../../kit/hand-stall/index.js';
import type { BodyFact } from '../../../worker/fleet-pool.js';
import { env, flushPool, poolWorld } from '../worker/fleet-pool.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { handTabSceneId, type HandTabFault } from './verb-on-hand-tab-contract.js';

const minuteMs = 60_000;
const noop = async () => {};
const fail = (reason: string, evidence: unknown): SimWorldScenarioOutcome => ({
  ok: false, reason, diff: JSON.stringify(evidence),
});

async function withTab(
  ctx: SimWorldScenarioContext,
  send: CliWorkerSession['send'],
  run: (tab: Awaited<ReturnType<typeof openCliWorkerTab>>, emit: (event: WorkerSessionEvent) => void,
    journal: () => ReturnType<typeof emptyJournal>) => Promise<SimWorldScenarioOutcome>,
): Promise<SimWorldScenarioOutcome> {
  let journal = emptyJournal();
  const core = createElsCore({
    load: () => journal,
    save: next => { journal = next; },
    spawn: () => { throw new Error('Unexpected PTY spawn'); },
    mailBadges: () => new Map(),
  });
  const registry = createUnifiedWorkerRegistry();
  const listeners = new Set<(event: WorkerSessionEvent) => void>();
  core.start();
  try {
    const tab = await openCliWorkerTab({
      core, registry, owner: ctx.scenarioId, ws: 'sim', cwd: ctx.universeRoot, title: ctx.scenarioId,
      session: {
        engine: 'claude', send,
        steer: async () => { throw new Error('Unexpected steer'); },
        answer: async () => { throw new Error('Unexpected approval answer'); },
        interrupt: noop, close: noop,
        onEvent: listener => {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
      },
    });
    return await run(tab, event => {
      ctx.recorder.event('hand-tab.input', event);
      for (const listener of listeners) listener(event);
    }, () => journal);
  } finally {
    registry.dispose();
  }
}

async function baseline(ctx: SimWorldScenarioContext, verb: VerbEntry): Promise<SimWorldScenarioOutcome> {
  const evidence = { verb: verb.verb, ask: `Run the ${verb.verb} fixture` };
  const recipeOutcomes: Readonly<Record<string, string>> = {
    watch: 'done', research: 'done', prepare: 'gate', gate: 'pass', review: 'pass', done: 'done',
  };
  const reply = (outcome: string) => ({ ok: true, outcome, result: evidence, evidence, undo: {} });
  let graph: Awaited<ReturnType<typeof runGraph>> | undefined;
  return withTab(ctx, async ask => {
    graph = await runGraph(verb.path, {
      quiet: true, routeGraphEvents: false,
      input: { ask, context: {}, prior: {} },
      deps: {
        root: ctx.universeRoot,
        // Fake the external recipe results. Keep the shipped unit and outcome routing in the runner.
        async runBash(_command, options) {
          const contextFile = options.env?.ELANOUS_GRAPH_CONTEXT;
          if (!contextFile) throw new Error('Missing recipe context');
          const { nodeId } = JSON.parse(readFileSync(contextFile, 'utf8')) as { nodeId: string };
          const outcome = recipeOutcomes[nodeId];
          if (!outcome) throw new Error(`Unexpected recipe node: ${nodeId}`);
          return { stdout: JSON.stringify(reply(outcome)), stderr: '', exitCode: 0 };
        },
        inProcessHandlers: {
          'ta-decide': () => reply('done'),
          'ta-make': () => reply('done'),
          'ta-execute': () => reply('done'),
          'ta-remember': () => reply('done'),
        },
      },
    });
  }, async (tab, emit, journal) => {
    const receipt = await tab.deliver('send', {
      id: ctx.scenarioId, from: 'operator', to: tab.pane, kind: 'request', priority: 'normal', body: evidence.ask,
    });
    if (receipt.ok && graph?.status === 'done' && graph.path.at(-1) === 'done') emit({ kind: 'state', state: 'done' });
    const observed = { receipt, status: graph?.status, path: graph?.path, reason: graph?.reason,
      tab: tab.state(), pane: journal().panes.find(pane => pane.id === tab.pane)?.state };
    ctx.recorder.event('hand-tab.verb', observed);
    return observed.tab === 'done' && observed.pane === 'done'
      ? { ok: true } : fail('The shipped verb did not complete on the tab', observed);
  });
}

async function tabDeath(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const tabs: BodyFact[] = ['primary', 'replacement'].map(id => ({
    id, host: `${ctx.scenarioId}/${id}`, kind: 'hand-tab', universe: 'test', online: true, freeSlots: 1,
  }));
  const world = poolWorld({ bodies: tabs.slice(0, 1) });
  world.pool.launch(env(1, { payer: null, universe: 'test', interactive: true, bodies: ['hand-tab'] }));
  const first = world.pending[0];
  if (!first) return fail('The initial tab did not start', world.pool.snapshot());
  ctx.recorder.event('hand-tab.death', { body: first.body.id });
  world.vanish(attempt => attempt === first); // Process death without a delivery or an offline host signal.
  world.join(tabs[1]!);
  world.advance(world.policy.leaseTtlS); // The scheduler reclaims on the first tick strictly after expiry.
  world.pool.tick();
  const before = world.pool.snapshot();
  world.advance(1);
  ctx.recorder.event('hand-tab.lease-expired', { elapsedSeconds: world.policy.leaseTtlS + 1 });
  world.pool.tick();
  await flushPool();
  const replacement = world.pending[0];
  const completed = await world.finish();
  first.resolve({ ok: true, output: 'Late result from the expired tab' });
  await flushPool();
  world.pool.tick();
  const after = world.pool.snapshot();
  const observed = { before, after, completed, replacement: replacement?.body.id, notices: world.notes };
  ctx.recorder.event('hand-tab.redispatch', observed);
  return before.reclaimed === 0 && before.redispatched === 0 && first.ctx.signal.aborted
    && replacement?.body.id === tabs[1]!.id && completed === 1 && after.reclaimed === 1 && after.redispatched === 1
    && world.notes.length === 1 && world.notes[0]?.ok && world.notes[0].attempts === 2
    ? { ok: true } : fail('Lease expiry did not cause exactly one successful redispatch', observed);
}

async function approvalWait(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  return withTab(ctx, noop, async (tab, emit, journal) => {
    const policy = readHandStallPolicy();
    const started = minuteMs;
    const approval = { mailId: 1, seat: ctx.scenarioId, command: 'publish release', reason: 'Operator confirmation required', atMs: started };
    emit({ kind: 'state', state: 'needs-approval' });
    const now = started + (policy.ladder.approval?.card_min ?? 0) * minuteMs;
    const pane = journal().panes.find(p => p.id === tab.pane);
    const badge = pane && tabBadge(pane, 0).label;
    const hand = classifyHand({ seat: approval.seat, address: tab.pane, activity: pane?.state, approval }, now, policy);
    const step = hand && stallStep(hand, now, policy, {});
    const card = hand && step?.action === 'deadline-card' ? deadlineCardBody(hand, now, policy) : null;
    const observed = { badge, hand: hand?.kind, step, card, state: tab.state() };
    ctx.recorder.event('hand-tab.approval-card', observed);
    return badge === '[? needs-approval]' && tab.state() === 'needs-approval' && hand?.kind === 'approval'
      && step?.to === policy.ladder.approval?.owner && card?.includes(`#${approval.mailId}`)
      ? { ok: true } : fail('The blocked tab did not have an addressed approval card', observed);
  });
}

async function frozenScreen(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  return withTab(ctx, noop, async (tab, emit, journal) => {
    const policy = readHandStallPolicy();
    const started = minuteMs;
    emit({ kind: 'state', state: 'working' });
    const frame = {
      seat: ctx.scenarioId, address: tab.pane, activity: journal().panes.find(p => p.id === tab.pane)?.state,
      screen: 'Rendering report…', lastOutputAtMs: started,
    };
    const sample = (at: number) => {
      ctx.recorder.event('hand-tab.screen-sample', { ...frame, at });
      return classifyHand(frame, at, policy);
    };
    const before = sample(started);
    const after = sample(started + policy.silentMin * minuteMs);
    const observed = { before: before?.kind, after: after?.kind, source: after?.source, lastOutputAt: after?.sinceMs };
    ctx.recorder.event('hand-tab.stall', observed);
    return before?.kind === 'working' && after?.kind === 'silent' && after.source === 'clock' && after.sinceMs === started
      ? { ok: true } : fail('An unchanged working screen did not classify as silent', observed);
  });
}

const { catalog, errors } = loadVerbCatalog();
if (!catalog) throw new Error(errors.join('\n'));

const edge = (fault: HandTabFault, title: string, run: SimWorldScenario['run']): SimWorldScenario => ({
  id: handTabSceneId({ level: 'L2', fault }), title, run,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  ...catalog.verbs.map(verb => ({
    id: handTabSceneId({ level: 'L1', verb: verb.verb }),
    title: `Complete the ${verb.verb} unit on a fake hand tab`,
    run: (ctx: SimWorldScenarioContext) => baseline(ctx, verb),
  })),
  edge('TAB-DEATH', 'A dead tab expires its lease and redispatches once', tabDeath),
  edge('APPROVAL-WAIT', 'A blocked tab waits with an addressed approval card', approvalWait),
  edge('FROZEN-SCREEN', 'A frozen working screen crosses the silence threshold', frozenScreen),
];
