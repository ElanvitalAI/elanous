// WORKER-UNIFY-STALL-DOOR-ONE — stalled workers of four kinds (shell · subagent · external CLI · child harness) are recovered
// through ONE stop door (`worker:<registry id>` → unified registry stop ⊕ one stop-ledger row), and the automatic sweep
// never takes a quiet long-running worker that has no beat. Real registry · real store · real policy file · synthetic clock.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultStopDoors, requestStop } from '../../../agent/stop-request.js';
import { createUnifiedWorkerRegistry, type UnifiedWorker, type WorkerCompletionOutcome, type WorkerSourceKind } from '../../../els/worker-registry.js';
import { AgentWorkerBridge, bridgeHolder, getActiveAgentWorkerBridge, registryHolder, setActiveAgentWorkerBridge } from '../../../nexus/worker-registry/agent-worker.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { nexusRootDir } from '../../../nexus/paths.js';
import { holdWorkersInProcess, loadStallDoorPolicy, sweepStalledWorkers, workerStopDoor } from '../../../worker/stall-door.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const T0 = Date.parse('2026-12-08T00:00:00Z');
const MIN = 60_000;

function rig(ctx: SimWorldScenarioContext, tag: string) {
  const dir = join(ctx.universeRoot, `stall-${tag}-${ctx.seed}-${ctx.engine}`);
  mkdirSync(dir, { recursive: true });
  let clock = T0;
  const now = (): Date => new Date(clock);
  const store = new WorkerRegistryStore(join(dir, 'workers.sqlite'), now);
  const registry = createUnifiedWorkerRegistry({ store, now });
  const agents = new AgentWorkerBridge({ store, tabs: registry });
  const signals: string[] = [];
  const completions: string[] = [];
  registry.onCompletion((e) => completions.push(`${e.workerId}:${e.outcome}`));
  const device = (id: string, kind: WorkerSourceKind): UnifiedWorker => ({
    id, kind, title: `${kind} work`, host: null, state: 'working',
    stop: (reason) => { signals.push(`${id}:${reason ?? ''}`); },
    onCompletion: (_cb: (o: WorkerCompletionOutcome, r: string | null) => void) => ({ dispose() {} }),
  });
  const ledgerPath = join(dir, 'stop-ledger.jsonl');
  const ledger = (): Record<string, unknown>[] => { try { return readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>); } catch { return []; } };
  const holders = [registryHolder(registry), bridgeHolder(agents)];
  return {
    store, registry, agents, holders, signals, completions, ledgerPath, ledger,
    tick: (min: number) => { clock += min * MIN; },
    nowMs: () => clock,
    /** The four kinds: shell · CLI tab · child harness on the registry with their stop handles · a subagent through the bridge. */
    spawnFour(prefix: string) {
      registry.register(device(`${prefix}-shell`, 'shell'));
      registry.register(device(`${prefix}-cli`, 'cli'));
      registry.register(device(`${prefix}-child`, 'eln'));
      agents.spawnWorker({ workerId: `${prefix}-sub`, kind: 'inline-agent', goal: 'work', parent: 'parent', fanout: 'sim' },
        (reason) => { signals.push(`${prefix}-sub:${reason ?? ''}`); });
      return [`${prefix}-shell`, `${prefix}-cli`, `${prefix}-child`, `${prefix}-sub`];
    },
    close() { registry.dispose(); store.close(); },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STALL-DOOR-FOUR-KINDS',
  title: 'Four stalled worker kinds are recovered through the one worker: stop door — one ledger row and one stopped completion each',
  async run(ctx) {
    const r = rig(ctx, 'four');
    try {
      const ids = r.spawnFour('w');
      r.tick(90); // all four silent for 90 minutes — injected stall
      const door = workerStopDoor(r.holders, r.store);
      for (const id of ids) await requestStop({ who: 'run-doctor', target: `worker:${id}`, reason: 'stalled (injected)' }, { worker: door }, { ledgerPath: r.ledgerPath });
      const rows = r.ledger();
      const states = ids.map((id) => r.store.getWorker(id)?.actualState);
      ctx.recorder.event('stall-door.four', { rows: rows.map((row) => `${row.kind}:${row.target}:${row.stopped}`), states, completions: r.completions });
      if (rows.length !== 4 || !rows.every((row) => row.kind === 'worker' && row.stopped === true)) return { ok: false, reason: 'not one worker: ledger row per kind', diff: JSON.stringify(rows) };
      if (!states.every((s) => s === 'failed')) return { ok: false, reason: 'a stalled worker kept its working row', diff: JSON.stringify(states) };
      const perId = ids.map((id) => r.completions.filter((c) => c.startsWith(`${id}:`)).length);
      if (!perId.every((n) => n === 1) || !ids.every((id) => r.signals.some((s) => s.startsWith(`${id}:`)))) return { ok: false, reason: 'not one completion and one live stop signal per kind', diff: JSON.stringify({ completions: r.completions, signals: r.signals }) };
      const again = await requestStop({ who: 'run-doctor', target: `worker:${ids[0]}`, reason: 'again' }, { worker: door }, { ledgerPath: r.ledgerPath });
      if (again.outcome.stopped || !again.outcome.alreadyEnded) return { ok: false, reason: 'a recovered worker was signalled twice', diff: JSON.stringify(again.outcome) };
      return { ok: true };
    } finally { r.close(); }
  },
}, {
  id: 'STALL-DOOR-SWEEP-BEATING-ONLY',
  title: 'The automatic sweep reaps a beating subagent silent past reap_after_min and leaves a quiet long shell, CLI and child harness alone',
  async run(ctx) {
    const r = rig(ctx, 'sweep');
    try {
      const policy = loadStallDoorPolicy();
      if (!policy) return { ok: false, reason: 'worker-fleet.yaml stall_door block missing or invalid', diff: 'stall_door: null' };
      const ids = r.spawnFour('s');
      r.agents.recordToolEvent('s-sub', { name: 'bash', phase: 'start' }); // the subagent beat once, then went silent
      r.agents.spawnWorker({ workerId: 's-fresh', kind: 'inline-agent', goal: 'work', parent: 'parent', fanout: 'sim' });
      r.tick(policy.reapAfterMin + 5);
      r.agents.recordToolEvent('s-fresh', { name: 'bash', phase: 'start' }); // still beating now
      const swept = await sweepStalledWorkers({ holders: r.holders, store: r.store, policy, nowMs: r.nowMs(), who: 'els:stall-door', ledgerPath: r.ledgerPath });
      const reaped = swept.reaped.map((x) => x.row.target);
      ctx.recorder.event('stall-door.sweep', { reaped, quiet: swept.quiet, ledger: r.ledger().length });
      if (JSON.stringify(reaped) !== JSON.stringify(['worker:s-sub'])) return { ok: false, reason: 'sweep reaped the wrong workers', diff: JSON.stringify({ reaped, quiet: swept.quiet }) };
      const untouched = ids.filter((id) => id !== 's-sub').concat('s-fresh').map((id) => `${id}:${r.store.getWorker(id)?.actualState}`);
      if (!untouched.every((s) => s.endsWith(':working'))) return { ok: false, reason: 'a quiet long-running worker was reaped', diff: JSON.stringify(untouched) };
      if (r.signals.some((s) => !s.startsWith('s-sub:'))) return { ok: false, reason: 'a stop signal reached a worker the sweep must leave alone', diff: JSON.stringify(r.signals) };
      return { ok: true };
    } finally { r.close(); }
  },
}, {
  id: 'STALL-DOOR-UNKNOWN-AND-ENDED',
  title: 'An unknown worker id answers not-found and a finished worker answers alreadyEnded — each with its row, no signal',
  async run(ctx) {
    const r = rig(ctx, 'ended');
    try {
      const [shell] = r.spawnFour('e');
      r.store.setActualState(shell!, 'done');
      const door = workerStopDoor(r.holders, r.store);
      const gone = await requestStop({ who: 'telegram:sim', target: 'worker:nope', reason: 'stalled?' }, { worker: door }, { ledgerPath: r.ledgerPath });
      const ended = await requestStop({ who: 'telegram:sim', target: `worker:${shell}`, reason: 'stalled?' }, { worker: door }, { ledgerPath: r.ledgerPath });
      ctx.recorder.event('stall-door.ended', { gone: gone.outcome, ended: ended.outcome });
      if (gone.outcome.refused !== 'not-found' || !ended.outcome.alreadyEnded || r.signals.length || r.ledger().length !== 2) return { ok: false, reason: 'unknown/ended answers wrong', diff: JSON.stringify({ gone: gone.outcome, ended: ended.outcome, signals: r.signals }) };
      return { ok: true };
    } finally { r.close(); }
  },
}, {
  id: 'STALL-DOOR-FOREIGN-ROW',
  title: 'A stalled row registered by another process is refused not-owner and never reported stopped while its process runs on',
  async run(ctx) {
    const r = rig(ctx, 'foreign');
    try {
      const policy = loadStallDoorPolicy();
      if (!policy) return { ok: false, reason: 'worker-fleet.yaml stall_door block missing or invalid', diff: 'stall_door: null' };
      // The TUI process: its own registry and bridge over the SAME Nexus store; the els registry (r.registry) holds no handle.
      const tuiRegistry = createUnifiedWorkerRegistry({ store: r.store });
      const tuiSignals: string[] = [];
      const tui = new AgentWorkerBridge({ store: r.store, tabs: tuiRegistry });
      tui.spawnWorker({ workerId: 'f-sub', kind: 'inline-agent', goal: 'work', parent: 'parent', fanout: 'sim' }, (reason) => { tuiSignals.push(reason ?? ''); });
      tui.recordToolEvent('f-sub', { name: 'bash', phase: 'start' });
      r.tick(policy.reapAfterMin + 5);
      const swept = await sweepStalledWorkers({ holders: r.holders, store: r.store, policy, nowMs: r.nowMs(), who: 'els:stall-door', ledgerPath: r.ledgerPath });
      const asked = await requestStop({ who: 'run-doctor', target: 'worker:f-sub', reason: 'stalled?' }, { worker: workerStopDoor(r.holders, r.store) }, { ledgerPath: r.ledgerPath });
      const state = r.store.getWorker('f-sub')?.actualState;
      ctx.recorder.event('stall-door.foreign', { reaped: swept.reaped.length, quiet: swept.quiet, asked: asked.outcome, state, completions: r.completions });
      tuiRegistry.dispose();
      if (swept.reaped.length || !swept.quiet.includes('f-sub')) return { ok: false, reason: 'the sweep took a row another process owns', diff: JSON.stringify(swept.quiet) };
      if (asked.outcome.stopped || asked.outcome.refused !== 'not-owner') return { ok: false, reason: 'a foreign row was not refused not-owner', diff: JSON.stringify(asked.outcome) };
      if (state !== 'working' || r.completions.length || tuiSignals.length) return { ok: false, reason: 'a foreign worker was reported stopped', diff: JSON.stringify({ state, completions: r.completions, tuiSignals }) };
      return { ok: true };
    } finally { r.close(); }
  },
}, {
  id: 'STALL-DOOR-BEAT-DURING-SWEEP',
  title: 'A worker that beats while an earlier stop of the same sweep is in progress is re-read and left running',
  async run(ctx) {
    const r = rig(ctx, 'race');
    try {
      const policy = loadStallDoorPolicy();
      if (!policy) return { ok: false, reason: 'worker-fleet.yaml stall_door block missing or invalid', diff: 'stall_door: null' };
      // a-first's stop lands while b-second's next tool step beats (two stale beating subagents; the store lists by id).
      r.agents.spawnWorker({ workerId: 'b-second', kind: 'inline-agent', goal: 'work', parent: 'parent', fanout: 'sim' }, (reason) => { r.signals.push(`b-second:${reason ?? ''}`); });
      r.agents.spawnWorker({ workerId: 'a-first', kind: 'inline-agent', goal: 'work', parent: 'parent', fanout: 'sim' }, (reason) => {
        r.signals.push(`a-first:${reason ?? ''}`);
        r.agents.recordToolEvent('b-second', { name: 'bash', phase: 'end', ok: true });
      });
      r.agents.recordToolEvent('a-first', { name: 'bash', phase: 'start' });
      r.agents.recordToolEvent('b-second', { name: 'bash', phase: 'start' });
      r.tick(policy.reapAfterMin + 5);
      const swept = await sweepStalledWorkers({ holders: r.holders, store: r.store, policy, nowMs: r.nowMs(), who: 'els:stall-door', ledgerPath: r.ledgerPath });
      const reaped = swept.reaped.map((x) => x.row.target);
      ctx.recorder.event('stall-door.race', { reaped, signals: r.signals, second: r.store.getWorker('b-second')?.actualState });
      if (JSON.stringify(reaped) !== JSON.stringify(['worker:a-first'])) return { ok: false, reason: 'the sweep did not re-read before each stop', diff: JSON.stringify(reaped) };
      if (r.signals.some((s) => s.startsWith('b-second:')) || r.store.getWorker('b-second')?.actualState !== 'working') return { ok: false, reason: 'a worker that beat mid-sweep was stopped', diff: JSON.stringify(r.signals) };
      return { ok: true };
    } finally { r.close(); }
  },
}, {
  id: 'STALL-DOOR-DEFAULT-DOOR',
  title: 'The plain stop door (production doors) reaches all four kinds this process holds · an ended row answers alreadyEnded · a foreign requester is refused',
  async run(ctx) {
    const r = rig(ctx, 'default');
    const prev = getActiveAgentWorkerBridge();
    try {
      setActiveAgentWorkerBridge(r.agents);
      const ids = r.spawnFour('d');
      const ask = (target: string, requester?: string) => requestStop({ who: 'tui:person', target, reason: 'looks stuck', ...(requester ? { requester } : {}) }, defaultStopDoors(), { ledgerPath: r.ledgerPath });
      // four kinds: shell · CLI tab · child harness (unified registry handles) · subagent (bridge) — signal · failed · one row each
      const four = [] as Awaited<ReturnType<typeof ask>>[];
      for (const id of ids) four.push(await ask(`worker:${id}`));
      ctx.recorder.event('stall-door.default.four', { outcomes: four.map((x) => x.outcome), signals: r.signals, completions: r.completions });
      for (const [i, id] of ids.entries()) {
        const out = four[i]!.outcome;
        if (!out.stopped || !r.signals.includes(`${id}:looks stuck`) || r.store.getWorker(id)?.actualState !== 'failed') return { ok: false, reason: `the plain door did not stop held ${id}`, diff: JSON.stringify({ out, signals: r.signals, state: r.store.getWorker(id)?.actualState }) };
      }
      if (r.ledger().length !== 4) return { ok: false, reason: 'four stops did not write four ledger rows', diff: JSON.stringify(r.ledger()) };
      // the same subagent again: alreadyEnded · no new signal · one more row
      const signalsBefore = r.signals.length;
      const again = await ask('worker:d-sub');
      if (again.outcome.stopped || !again.outcome.alreadyEnded || again.outcome.refused || r.signals.length !== signalsBefore || r.ledger().length !== 5) return { ok: false, reason: 'a finished worker was not answered alreadyEnded', diff: JSON.stringify(again.outcome) };
      // a subagent owned by session A; requester B is refused · no signal · row stays working
      r.agents.spawnWorker({ workerId: 'd-owned', kind: 'inline-agent', goal: 'work', parent: 'parent', fanout: 'sim', owner: 'session-A' }, (reason) => { r.signals.push(`d-owned:${reason ?? ''}`); });
      const foreign = await ask('worker:d-owned', 'session-B');
      if (foreign.outcome.stopped || foreign.outcome.refused !== 'not-owner' || r.signals.some((x) => x.startsWith('d-owned:')) || r.store.getWorker('d-owned')?.actualState !== 'working' || r.ledger().length !== 6) return { ok: false, reason: 'a foreign requester stopped or changed the owned subagent', diff: JSON.stringify({ out: foreign.outcome, state: r.store.getWorker('d-owned')?.actualState }) };
      const anonymous = await ask('worker:d-owned');
      if (anonymous.outcome.stopped || anonymous.outcome.refused !== 'requester-unknown' || r.signals.some((x) => x.startsWith('d-owned:')) || r.ledger().length !== 7) return { ok: false, reason: 'a request without a requester stopped an owned subagent', diff: JSON.stringify(anonymous.outcome) };
      const own = await ask('worker:d-owned', 'session-A');
      if (!own.outcome.stopped || !r.signals.includes('d-owned:looks stuck')) return { ok: false, reason: 'the owner could not stop its own subagent', diff: JSON.stringify(own.outcome) };
      const unknown = await ask('worker:elsewhere');
      if (unknown.outcome.stopped || unknown.outcome.refused !== 'not-found' || r.ledger().length !== 9) return { ok: false, reason: 'an unknown id was not answered not-found with its row', diff: JSON.stringify(unknown.outcome) };
      return { ok: true };
    } finally { setActiveAgentWorkerBridge(prev); r.close(); }
  },
}, {
  id: 'STALL-DOOR-DEFAULT-DOOR-NO-BRIDGE',
  title: 'A process with no agent bridge still reads the shared store: a live row held elsewhere is not-owner, an ended row alreadyEnded, an unknown id not-found',
  async run(ctx) {
    const r = rig(ctx, 'nobridge');
    const prev = getActiveAgentWorkerBridge();
    const savedNexus = process.env.ELANOUS_NEXUS_DIR;
    const nexusDir = join(ctx.universeRoot, `nobridge-nexus-${ctx.seed}-${ctx.engine}`);
    process.env.ELANOUS_NEXUS_DIR = nexusDir;
    let shared: WorkerRegistryStore | null = null;
    try {
      const root = nexusRootDir();
      // never touch a real nexus root: the shared store must sit inside this universe
      if (!root.startsWith(ctx.universeRoot) && root !== nexusDir) return { ok: false, reason: 'unsafe nexus root for the shared-store scene', diff: root };
      mkdirSync(root, { recursive: true });
      shared = new WorkerRegistryStore(join(root, 'worker-registry.sqlite'));
      const elsewhere = new AgentWorkerBridge({ store: shared });
      elsewhere.spawnWorker({ workerId: 'n-live', kind: 'inline-agent', goal: 'work', parent: 'p', fanout: 'sim' }, () => { r.signals.push('n-live'); });
      elsewhere.spawnWorker({ workerId: 'n-done', kind: 'inline-agent', goal: 'work', parent: 'p', fanout: 'sim' }, () => {});
      elsewhere.stopWorker('n-done', 'finished');
      setActiveAgentWorkerBridge(null);
      const ask = (target: string) => requestStop({ who: 'tui:person', target, reason: 'looks stuck' }, defaultStopDoors(), { ledgerPath: r.ledgerPath });
      const live = await ask('worker:n-live');
      const done = await ask('worker:n-done');
      const none = await ask('worker:n-none');
      ctx.recorder.event('stall-door.no-bridge', { live: live.outcome, done: done.outcome, none: none.outcome });
      if (live.outcome.stopped || live.outcome.refused !== 'not-owner' || r.signals.includes('n-live') || shared.getWorker('n-live')?.actualState !== 'working') return { ok: false, reason: 'a live row held elsewhere was not refused not-owner', diff: JSON.stringify(live.outcome) };
      if (done.outcome.stopped || !done.outcome.alreadyEnded) return { ok: false, reason: 'an ended row was not answered alreadyEnded', diff: JSON.stringify(done.outcome) };
      if (none.outcome.refused !== 'not-found' || r.ledger().length !== 3) return { ok: false, reason: 'an unknown id was not answered not-found with its row', diff: JSON.stringify(none.outcome) };
      return { ok: true };
    } finally {
      if (savedNexus === undefined) delete process.env.ELANOUS_NEXUS_DIR; else process.env.ELANOUS_NEXUS_DIR = savedNexus;
      setActiveAgentWorkerBridge(prev); try { shared?.close(); } catch { /* closed */ } r.close();
    }
  },
}, {
  id: 'STALL-DOOR-DEFAULT-DOOR-ELS-HOLDER',
  title: 'A process that holds its own registry without an agent bridge (els serve) stops its shell · CLI · child through the plain worker: door',
  async run(ctx) {
    const r = rig(ctx, 'elsholder');
    const prev = getActiveAgentWorkerBridge();
    const held = holdWorkersInProcess(registryHolder(r.registry), r.store); // what els serve registers at start
    try {
      setActiveAgentWorkerBridge(null);
      const ids = ['e-shell', 'e-cli', 'e-child'];
      r.spawnFour('e');
      for (const id of ids) {
        const out = await requestStop({ who: 'tui:person', target: `worker:${id}`, reason: 'looks stuck' }, defaultStopDoors(), { ledgerPath: r.ledgerPath });
        if (!out.outcome.stopped || !r.signals.includes(`${id}:looks stuck`) || r.store.getWorker(id)?.actualState !== 'failed') return { ok: false, reason: `the els-held ${id} was not stopped by the plain door`, diff: JSON.stringify({ out: out.outcome, signals: r.signals }) };
      }
      const once = ids.map((id) => r.completions.filter((c) => c.startsWith(`${id}:`)).length);
      ctx.recorder.event('stall-door.els-holder', { signals: r.signals, completions: r.completions, ledger: r.ledger().length });
      if (once.some((n) => n !== 1) || r.ledger().length !== 3) return { ok: false, reason: 'each stop must give exactly one completion and one ledger row', diff: JSON.stringify({ once, ledger: r.ledger().length }) };
      return { ok: true };
    } finally { held.release(); setActiveAgentWorkerBridge(prev); r.close(); }
  },
}, {
  id: 'STALL-DOOR-FOREIGN-PROCESS',
  title: 'A beating subagent held by a separate live process is never stopped, completed or reported stopped by this process',
  async run(ctx) {
    const r = rig(ctx, 'xproc');
    const db = join(ctx.universeRoot, `stall-xproc-${ctx.seed}-${ctx.engine}`, 'workers.sqlite');
    const readyFile = `${db}.ready`;
    const stopFile = `${db}.stopped`;
    const child = Bun.spawn([process.execPath, join(import.meta.dir, 'stall-door-holder-child.ts'), db, readyFile, stopFile], { stdout: 'ignore', stderr: 'pipe' });
    try {
      const policy = loadStallDoorPolicy();
      if (!policy) return { ok: false, reason: 'worker-fleet.yaml stall_door block missing or invalid', diff: 'stall_door: null' };
      for (let i = 0; i < 300 && !existsSync(readyFile); i++) await new Promise((res) => setTimeout(res, 50));
      if (!existsSync(readyFile)) return { ok: false, reason: 'holder process did not start', diff: await new Response(child.stderr).text() };
      // This process sees the row at a time far past reap_after_min (the child's beat is real-clock now).
      const later = Date.now() + (policy.reapAfterMin + 5) * MIN;
      const swept = await sweepStalledWorkers({ holders: r.holders, store: r.store, policy, nowMs: later, who: 'els:stall-door', ledgerPath: r.ledgerPath });
      const asked = await requestStop({ who: 'run-doctor', target: 'worker:x-sub', reason: 'stalled?' }, { worker: workerStopDoor(r.holders, r.store) }, { ledgerPath: r.ledgerPath });
      const state = r.store.getWorker('x-sub')?.actualState;
      const signalled = existsSync(stopFile);
      ctx.recorder.event('stall-door.foreign-process', { quiet: swept.quiet, reaped: swept.reaped.length, asked: asked.outcome, state, signalled, completions: r.completions, childAlive: child.exitCode === null });
      if (swept.reaped.length || !swept.quiet.includes('x-sub')) return { ok: false, reason: 'the sweep took a row a live process holds', diff: JSON.stringify(swept) };
      if (asked.outcome.stopped || asked.outcome.refused !== 'not-owner') return { ok: false, reason: 'the door did not refuse not-owner', diff: JSON.stringify(asked.outcome) };
      if (state !== 'working' || signalled || r.completions.length || child.exitCode !== null) return { ok: false, reason: 'a worker held by a live process was stopped or reported stopped', diff: JSON.stringify({ state, signalled, completions: r.completions }) };
      return { ok: true };
    } finally { child.kill(); await child.exited; r.close(); }
  },
}, {
  id: 'STALL-DOOR-STOP-FAILS-RETRY',
  title: 'A stall claim whose stop fails (and whose release fails too) stays claimable, and the next sweep recovers the worker',
  async run(ctx) {
    const r = rig(ctx, 'retry');
    try {
      const policy = loadStallDoorPolicy();
      if (!policy) return { ok: false, reason: 'worker-fleet.yaml stall_door block missing or invalid', diff: 'stall_door: null' };
      let broken = true;
      r.agents.spawnWorker({ workerId: 'r-sub', kind: 'inline-agent', goal: 'work', parent: 'parent', fanout: 'sim' });
      r.agents.recordToolEvent('r-sub', { name: 'bash', phase: 'start' });
      const flaky = [{ owns: (id: string) => r.agents.holds(id), stop: (id: string, reason: string) => { if (broken) throw new Error('signal lost'); return r.agents.stopWorker(id, reason).stopped; } }];
      // The release also fails on the first sweep (store write refused): the row stays stalled, still claimable next sweep.
      const releaseOnce = r.store.releaseStalled.bind(r.store);
      let releaseBroken = true;
      const store = Object.assign(Object.create(r.store) as typeof r.store, { releaseStalled: (id: string) => { if (releaseBroken) { releaseBroken = false; throw new Error('db busy'); } return releaseOnce(id); } });
      r.tick(policy.reapAfterMin + 5);
      const first = await sweepStalledWorkers({ holders: flaky, store, policy, nowMs: r.nowMs(), who: 'els:stall-door', ledgerPath: r.ledgerPath });
      const afterFirst = r.store.getWorker('r-sub')?.actualState;
      broken = false;
      r.tick(1);
      const second = await sweepStalledWorkers({ holders: flaky, store, policy, nowMs: r.nowMs(), who: 'els:stall-door', ledgerPath: r.ledgerPath });
      const afterSecond = r.store.getWorker('r-sub')?.actualState;
      ctx.recorder.event('stall-door.retry', { first: first.reaped.map((x) => x.outcome), afterFirst, second: second.reaped.map((x) => x.outcome), afterSecond });
      if (first.reaped[0]?.outcome.failed !== 'signal-failed' || afterFirst !== 'stalled') return { ok: false, reason: 'a failed stop with a failed release did not leave a visible stalled row', diff: JSON.stringify({ first: first.reaped.map((x) => x.outcome), afterFirst }) };
      if (!second.reaped[0]?.outcome.stopped || afterSecond !== 'failed') return { ok: false, reason: 'the next sweep did not retry the worker', diff: JSON.stringify({ second: second.reaped.map((x) => x.outcome), afterSecond }) };
      return { ok: true };
    } finally { r.close(); }
  },
}];
