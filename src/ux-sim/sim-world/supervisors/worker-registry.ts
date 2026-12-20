import { cpSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import { runSeatControl } from '../../../cli/seat-control-cli.js';
import { applyPolicyChange, cardsRoot, loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentBody, AgentPorts } from '../../../loop-agent/runtime.js';
import { graphBodyTick, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { nodeKind } from '../../../loop-agent/v3/node-kinds.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import type { WorkerWatchDeps } from '../../../loop-agent/v3/worker-watch-kind.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { createHandFleetDriver } from '../../../worker/fleet-hand.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const cases = [
  { id: 'SUP-WORKER-STALL-RESTART', agent: 'run-doctor', expected: 'seat-stop:migrate:hand-pty' },
  { id: 'SUP-WORKER-ORPHAN-STOP', agent: 'macrophage', expected: 'stop:orphan' },
  { id: 'SUP-WORKER-APPROVAL-CARD', agent: 'admin', expected: 'card:approval' },
] as const;

type WorkerCase = typeof cases[number];

const sceneTime = (ctx: SimWorldScenarioContext) => Date.parse('2026-12-04T00:00:00Z') + ctx.seed * 1000;
const registryRows = (store: WorkerRegistryStore) =>
  store.listWorkers().map(row => ({ ...row, stateSince: store.stateSince(row.id, row.actualState) }));

interface RegistryWorld {
  readonly store: WorkerRegistryStore;
  readonly deps: WorkerWatchDeps;
  readonly calls: string[];
  /** How many times a supervisor read the census through its worker-watch port. */
  readonly reads: () => number;
}

/** One synthetic registry ⊕ hand row behind the real census, fleet stop door and seat-control migrate door.
 *  `recoverOnRecheck`: the stalled hand beats again after the first census read (the observe), so the act's recheck sees it healthy. */
function registryWorld(ctx: SimWorldScenarioContext, now: number, recoverOnRecheck = false, dbPath = ':memory:'): RegistryWorld {
  let clock = now - 4 * 24 * 60 * 60_000;
  const store = new WorkerRegistryStore(dbPath, () => new Date(clock));
  try {
    store.registerWorker({ id: 'approval', kind: 'pane-agent' });
    store.setActualState('approval', 'needs-approval');
    clock += 1;
    store.registerWorker({ id: 'approval-early', kind: 'pane-agent' });
    store.setActualState('approval-early', 'needs-approval');
    clock = now - 20 * 60_000;
    store.registerWorker({ id: 'worker-pane-1', kind: 'pane-agent', owner: 'HAND-1' });
    store.setActualState('worker-pane-1', 'stalled');
    clock = now;
    store.registerWorker({ id: 'parent', kind: 'pane-agent' });
    store.registerWorker({ id: 'worker-orphan', paneId: 'orphan', kind: 'pane-agent', parent: 'parent' });
    store.setActualState('parent', 'failed');
    store.registerWorker({ id: 'unknown-parent-child', paneId: 'unknown-parent-pane', kind: 'pane-agent', parent: 'unseen-parent' });
    store.touchWorker('approval');
    ctx.recorder.event('worker-registry:inputs', {
      stalledWorker: 'worker-pane-1',
      failedParent: 'parent',
      approval: 'approval',
      approvalBeforeThreshold: 'approval-early',
      childWithUnknownParent: 'unknown-parent-child',
    });
    let recovered = false;
    let reads = 0;
    const census = () => buildWorkerCensus({ hands: [{ seat: 'HAND-1', home: 'OP', state: 'working', stalled: !recovered, since: recovered ? now : now - 20 * 60_000, address: 'w1/t1/p1' }], discovery: null,
      registry: registryRows(store),
      policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now });
    const calls: string[] = [];
    const handPty = { id: 'hand-pty', kind: 'tui', seat: 'HAND-1', alive: true };
    const fleet = createWorkerFleet({ store, drivers: [createHandFleetDriver(async request => {
      if (request.op !== 'close') return { exitCode: 1, message: `unexpected ${request.op}` };
      calls.push(`stop:${request.pane}`);
      return { exitCode: 0, message: 'closed' };
    })] });
    const readCensus = async () => {
      reads += 1;
      if (recoverOnRecheck && reads > 1 && !recovered) {
        store.setActualState('worker-pane-1', 'working');
        recovered = true;
        ctx.recorder.event('worker-registry:heartbeat-recovered', { seat: 'HAND-1', worker: 'worker-pane-1', read: reads });
      }
      return census();
    };
    const deps: WorkerWatchDeps = { census: readCensus, doors: {
      async restart(id) {
        const profile = census().profiles.find(p => p.id === id);
        if (!profile?.seat || !profile.address) throw new Error(`${id}: missing restart address`);
        const result = await runSeatControl(profile.seat, 'migrate', {
          sender: () => 'OP',
          rows: () => [handPty],
          async send(ptyId, action, payload) {
            calls.push(`${action}:${payload.mode}:${ptyId}`);
            ctx.recorder.event('worker-registry:seat-control', { worker: id, seat: profile.seat, ptyId, action, mode: payload.mode });
            return { status: 'success' };
          },
        });
        if (result.status !== 'success') throw new Error(`${id}: ${result.status}`);
      },
      stop: async (id: string) => {
        const profile = census().profiles.find(p => p.id === id);
        const result = await fleet.stop(profile?.registryId ?? id, 'orphaned worker');
        if (!result.ok) throw new Error(result.refused);
      },
      card: async (id: string) => { calls.push(`card:${id}`); },
    } };
    return { store, deps, calls, reads: () => reads };
  } catch (error) { store.close(); throw error; }
}

const stubBody = (): AgentBody => ({ observe: () => ({ kpi: 0, subjects: [], facts: [] }), plan: () => [], actions: {} });

async function run(ctx: SimWorldScenarioContext, selected: readonly WorkerCase[], dbPath?: string): Promise<SimWorldScenarioOutcome> {
  const now = sceneTime(ctx);
  const { store, deps, calls } = registryWorld(ctx, now, false, dbPath);
  try {
    for (const item of selected) {
      calls.length = 0;
      const card = item.agent === 'macrophage' ? readGraphBody('macrophage-agent').card : loadCard(item.agent);
      const root = join(ctx.universeRoot, `${ctx.scenarioId}-${item.agent}-${ctx.seed}-${ctx.engine}`);
      const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
      const body = stubBody();
      if (item.agent === 'macrophage') await graphBodyTick('macrophage-agent', { stateRoot: root, now: new Date(now), body, ports, workerWatch: deps });
      else await supervisorTick(card, body, ports, new Date(now), undefined, undefined, undefined, deps);
      ctx.recorder.event('worker-registry:actions', { agent: item.agent, calls: [...calls] });
      if (calls.length !== 1 || calls[0] !== item.expected) {
        return { ok: false, reason: 'worker-action-mismatch', diff: `${item.agent}: expected ${item.expected}, got ${JSON.stringify(calls)}` };
      }
    }
    // Adopted panes report their own exit independently of the fleet stop acknowledgement.
    if (dbPath) store.applyLegacyPaneState('orphan', 'child-exit', 'done');
    return { ok: true };
  } finally { store.close(); }
}

export async function runRegistryRestart(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const dbPath = join(ctx.universeRoot, 'workers.sqlite');
  const first = await run(ctx, cases, dbPath);
  if (!first.ok) return first;

  // Reopen without seeding. Fresh supervisor memory keeps cooldowns from hiding a repeat stop.
  const now = sceneTime(ctx);
  const store = new WorkerRegistryStore(dbPath, () => new Date(now));
  try {
    const states = store.listWorkers().sort((a, b) => a.id.localeCompare(b.id))
      .map(row => [row.id, row.actualState, row.parent ?? null]);
    const expected = [
      ['approval', 'needs-approval', null],
      ['approval-early', 'needs-approval', null],
      ['parent', 'failed', null],
      ['unknown-parent-child', 'working', 'unseen-parent'],
      ['worker-orphan', 'done', 'parent'],
      ['worker-pane-1', 'stalled', null],
    ];
    const stops = store.eventsSince(0).filter(event => event.type === 'stopped').map(event => event.workerId);
    ctx.recorder.event('worker-registry:reopened', { states, stops });
    if (JSON.stringify(states) !== JSON.stringify(expected) || stops.length !== 1 || stops[0] !== 'worker-orphan') {
      return { ok: false, reason: 'registry-restart-state-mismatch', diff: JSON.stringify({ states, stops }) };
    }

    const root = join(ctx.universeRoot, 'restarted');
    const card = readGraphBody('macrophage-agent').card;
    const calls: string[] = [];
    let reads = 0;
    const { report } = await graphBodyTick('macrophage-agent', {
      stateRoot: root, now: new Date(now),
      ports: { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} },
      workerWatch: {
        census: async () => {
          reads++;
          return buildWorkerCensus({ hands: [], discovery: null, now,
            registry: registryRows(store),
            policy: loadWorkerProfilePolicy(), census: loadCensusPolicy() });
        },
        doors: {
          restart: async id => { calls.push(`restart:${id}`); },
          stop: async id => { calls.push(`stop:${id}`); },
          card: async id => { calls.push(`card:${id}`); },
        },
      },
    });
    ctx.recorder.event('worker-registry:after-exit', { reads, subjects: report.subjects, calls });
    if (!reads || report.error || report.failed.length || report.subjects !== 0 || calls.length) {
      return { ok: false, reason: 'unexpected-supervision-after-exit', diff: JSON.stringify({ reads, report, calls }) };
    }
    return { ok: true };
  } finally { store.close(); }
}

/** SUP-WORKER-STALL-RECOVERED: run-doctor plans the restart from the observe read, the hand recovers, and the act's own census
 *  recheck refuses it — no seat-control call, one act-failed case naming why. */
async function runRecovered(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const now = sceneTime(ctx);
  const world = registryWorld(ctx, now, true);
  try {
    const card = loadCard('run-doctor');
    const root = join(ctx.universeRoot, `${ctx.scenarioId}-${ctx.seed}-${ctx.engine}`);
    const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
    const { def, report } = await supervisorTick(card, stubBody(), ports, new Date(now), undefined, undefined, undefined, world.deps);
    const failure = ports.memory.cases().find(row => row.kind === 'act-failed' && row.subject === 'retry-loop:worker:HAND-1');
    const observed = { door: def.workers?.door ?? null, reads: world.reads(), planned: report.planned, acted: report.acted, failed: report.failed,
      calls: [...world.calls], failure: failure?.why ?? null };
    ctx.recorder.event('worker-registry:recheck', observed);
    if (def.workers?.door !== 'restart' || report.planned !== 1 || report.acted.length !== 0 || report.failed.length !== 1
      || report.failed[0] !== 'retry-loop:worker:HAND-1' || world.calls.length !== 0
      || !failure?.why.startsWith('HAND-1: no longer matches workers policy')) {
      return { ok: false, reason: 'recovered-worker-restart-not-refused', diff: JSON.stringify(observed) };
    }
    return { ok: true };
  } finally { world.store.close(); }
}

/** SUPERVISE-VIA-WORKER-REGISTRY-3: the admin package (copied to the universe) with only `workers.after_min` edited in its
 *  agent.yaml, and once with the act switched off through the v3 policy overlay (rights.disable). A 30-minute approval is
 *  one subject and one card at after_min 30, nothing at 31, and a planned (held) case with no card when the right is off. */
async function runRegistrationAndPolicy(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const now = sceneTime(ctx);
  const root = join(ctx.universeRoot, 'loop-agents');
  const agentPath = join(root, 'admin', 'agent.yaml');
  cpSync(join(cardsRoot(), 'admin'), join(root, 'admin'), { recursive: true });
  symlinkSync(join(cardsRoot(), '..', 'triggers'), join(ctx.universeRoot, 'triggers'), 'dir');
  const yaml = parseDocument(readFileSync(agentPath, 'utf8'));
  const card = loadCard('admin', root);
  const store = new WorkerRegistryStore(':memory:', () => new Date(now - 30 * 60_000));
  const kind = nodeKind('worker-watch.observe');
  try {
    store.registerWorker({ id: 'approval', kind: 'pane-agent' });
    store.setActualState('approval', 'needs-approval');
    ctx.recorder.event('worker-registry:needs-approval', { worker: 'approval', ageMin: 30, kind: kind?.status ?? null });
    const variants = [
      { name: 'under-threshold', afterMin: 31, disable: false, subjects: 0, cards: [] as string[], held: false },
      { name: 'at-threshold', afterMin: 30, disable: false, subjects: 1, cards: ['card:approval'], held: false },
      { name: 'rights-disabled', afterMin: 30, disable: true, subjects: 1, cards: [] as string[], held: true },
    ];
    for (const variant of variants) {
      yaml.setIn(['workers', 'after_min'], variant.afterMin);
      writeFileSync(agentPath, yaml.toString());
      const calls: string[] = [];
      const memory = fileAgentMemory(join(ctx.universeRoot, variant.name), card.id, card.supervisor);
      if (variant.disable) {
        const change = applyPolicyChange(card, memory.policy(), 'rights.disable', 'overdue-card');
        if (!change.ok) return { ok: false, reason: 'worker-watch-rights-disable-refused', diff: change.why };
        memory.writePolicy(change.policy);
      }
      const ports: AgentPorts = { memory, post: () => null, beat: () => {} };
      const deps: WorkerWatchDeps = {
        census: async () => buildWorkerCensus({ hands: [], discovery: null,
          registry: registryRows(store),
          policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now }),
        doors: {
          restart: async id => { calls.push(`restart:${id}`); },
          stop: async id => { calls.push(`stop:${id}`); },
          card: async id => { calls.push(`card:${id}`); },
        },
      };
      const { def, report } = await supervisorTick(card, stubBody(), ports, new Date(now), root, undefined, undefined, deps);
      const held = memory.cases().some(row => row.kind === 'planned' && row.subject === 'overdue-card:worker:approval');
      const observed = { afterMin: def.workers?.after_min ?? null, refused: def.refused?.errors ?? null, level: report.level,
        subjects: report.subjects, cards: calls, held, error: report.error ?? null, failed: report.failed };
      ctx.recorder.event('worker-registry:policy-decision', { variant: variant.name, ...observed });
      if (kind?.status !== 'ready' || def.refused || report.error || report.failed.length || report.level !== 'live'
        || def.workers?.after_min !== variant.afterMin || report.subjects !== variant.subjects || held !== variant.held
        || JSON.stringify(calls) !== JSON.stringify(variant.cards)) {
        return { ok: false, reason: 'worker-watch-registration-or-policy-mismatch', diff: JSON.stringify({ variant: variant.name, observed, kind: kind?.status ?? null }) };
      }
    }
    return { ok: true };
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-SUPERVISE-VIA-WORKER-REGISTRY-7-PROOF', title: 'Shared supervision preserves child exit across registry restart', run: runRegistryRestart },
  ...cases.map((item): SimWorldScenario => ({ id: item.id, title: item.expected, run: ctx => run(ctx, [item]) })),
  { id: 'SUP-WORKER-STALL-RECOVERED', title: 'A worker that recovers before the act recheck gets no restart', run: runRecovered },
  { id: 'SUPERVISE-VIA-WORKER-REGISTRY-3', title: 'Worker-watch acts through v3 rights with after_min read from agent.yaml', run: runRegistrationAndPolicy },
  {
    id: 'SUPERVISE-VIA-WORKER-REGISTRY-1',
    title: 'Three shipped supervisors apply their worker policies to one registry',
    run: ctx => run(ctx, cases),
  },
];
