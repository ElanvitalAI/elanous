// SIM-WORLD worker pack (WORKER-UNIFY-E2E-ONE-REGISTRY · §6-2 / §6-3 + ELS-AGENT-DIRECT-MESSAGE):
// Connects all 7 worker scenarios (STALL · DEATH · APPROVAL · REORDER · FLOOD · MIXED · BINDINGS)
// directly to the production Nexus WorkerRegistryStore, els-report frame consumer, REST/SSE fronts,
// UnifiedWorkerRegistry projection, and authenticated direct-message channel bindings, while keeping WIRE-ACCEPT & WIRE-REJECT green.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalEnvelopeJson, createDirectMessageListener, type DirectMessageFrame } from '../../../agent-events/direct-message.js';
import { parseEventFrame } from '../../../agent-events/protocol.js';
import {
  createConsumerDirectMessageBinding,
  createDirectMessageChannel,
  createSocketDirectMessageBinding,
  type DirectMessageTargetPane,
} from '../../../els/direct-message.js';
import { createUnifiedWorkerRegistry } from '../../../els/worker-registry.js';
import { bindWorkerRegistryFront, routeWorkerRegistry } from '../../../nexus/worker-registry/api.js';
import { createWorkerFrameConsumer, type EnvelopeBinding } from '../../../nexus/worker-registry/els-report.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { ENVELOPE_KINDS, ENVELOPE_PRIORITIES, type MessageEnvelope } from '../../../worker/contract.js';
import { createWorkerSim, type SimWorkerKind } from './device.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

type WorkerSim = ReturnType<typeof createWorkerSim>;
export const simWorldDevices: readonly SimWorldDeviceDef<WorkerSim>[] = [{
  id: 'WORKER-SIM', title: 'deterministic worker event source',
  create: () => createWorkerSim('sim-pane', () => 1000),
}];

const over = (value: unknown): unknown => JSON.parse(JSON.stringify(value)); // one frame = one JSON line on the socket
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

function withRegistryStore<T>(nowMs: () => number, fn: (store: WorkerRegistryStore) => T): T {
  const store = new WorkerRegistryStore(':memory:', () => new Date(nowMs()));
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

async function withRegistryStoreAsync<T>(nowMs: () => number, fn: (store: WorkerRegistryStore) => Promise<T>): Promise<T> {
  const store = new WorkerRegistryStore(':memory:', () => new Date(nowMs()));
  try {
    return await fn(store);
  } finally {
    store.close();
  }
}

/** Wire consumer boundary (WORKER-UNIFY §6-2 S1): what the production v1 frame reader accepts, and what it refuses with a reason. */
const wire = (id: string, title: string, check: (worker: WorkerSim) => string | null): SimWorldScenario => ({
  id, title, devices: ['WORKER-SIM'],
  async run(ctx) {
    const diff = check(ctx.device<WorkerSim>('WORKER-SIM'));
    ctx.recorder.event('worker-sim:wire', { id, diff });
    return diff === null ? { ok: true } : { ok: false, reason: 'wire boundary mismatch', diff };
  },
});

export const wireScenarios: readonly SimWorldScenario[] = [
  wire('WORKER-WIRE-ACCEPT', 'a worker frame survives the wire and the v1 reader accepts it', worker => {
    const sent = [worker.emit({ kind: 'state', state: 'working' }), worker.emit({ kind: 'notice', level: 'warn', text: 'disk low' }), worker.emit({ kind: 'state', state: 'done' })];
    const got = sent.map(frame => parseEventFrame(over(frame)));
    const seen = got.map(row => row.ok ? `${row.frame.seq}:${row.frame.event.kind}` : `refused:${row.reason}`).join(',');
    return seen === '1:state,2:notice,3:state' ? null : `expected 1:state,2:notice,3:state got ${seen}`;
  }),
  wire('WORKER-WIRE-REJECT', 'frames the v1 reader cannot represent are refused with a stated reason', worker => {
    const good = worker.emit({ kind: 'state', state: 'working' });
    const refused = [
      { ...good, v: 2 },
      { ...good, event: { kind: 'result', ok: true } }, // contract §3 own event — not in wire v1
      { ...good, event: { kind: 'state', state: 'needs-approval' } }, // contract §2 state — wire v1 says `blocked`
      { ...good, seq: 0 },
    ].map(frame => { const row = parseEventFrame(over(frame)); return row.ok ? 'accepted' : `${row.ignore ? 'ignore' : 'reject'}:${row.reason}`; });
    const want = ['ignore:unknown protocol version 2', 'ignore:unknown event kind result', 'reject:state: unknown state', 'reject:frame needs ws, sid, seq and at'];
    return refused.join('|') === want.join('|') ? null : `expected ${want.join('|')} got ${refused.join('|')}`;
  }),
];

async function runDirectMessageBindings(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const sockName = `dm-${seed}-${ctx.engine}.sock`;
  const candidatePath = join(ctx.universeRoot, sockName);
  // 출처: POSIX/macOS sockaddr_un.sun_path 104-byte bound — fall back to a short tmp dir when universeRoot is deep.
  const shortTmpDir = Buffer.byteLength(candidatePath) <= 95 ? null : mkdtempSync(join(tmpdir().length > 40 ? '/tmp' : tmpdir(), 'dm-')); // Source: POSIX sun_path 104-byte limit
  const socketPath = shortTmpDir ? join(shortTmpDir, sockName) : candidatePath;
  const authSecret = `sim-dm-auth-seed-${seed}`;
  const pane = `eln-worker-op-${seed}`;
  const ws = 'SIM-WORKER';
  let clock = 1000 + seed * 10;
  const tick = (): number => { clock += 1; return clock; };
  let transitioning = false;

  const consumedByBinding: Record<'els-control-door' | 'msg-store' | 'acp', DirectMessageFrame[]> = {
    'els-control-door': [],
    'msg-store': [],
    acp: [],
  };

  const listener = await createDirectMessageListener({
    socketPath,
    pane,
    ownerSeat: 'OP',
    authSecret,
    isShellTransitioning: () => transitioning,
    now: tick,
    onConsume: (frame) => { consumedByBinding['els-control-door'].push(frame); },
  });

  try {
    const channel = createDirectMessageChannel({
      now: tick,
      bindings: [
        createSocketDirectMessageBinding('els-control-door'),
        createConsumerDirectMessageBinding('msg-store', (frame) => { consumedByBinding['msg-store'].push(frame); }, tick),
        createConsumerDirectMessageBinding('acp', (frame) => { consumedByBinding.acp.push(frame); }, tick),
      ],
    });

    const envelope: MessageEnvelope = {
      id: `env-seed-${seed}`,
      from: 'OP',
      to: pane,
      kind: ENVELOPE_KINDS[seed % ENVELOPE_KINDS.length]!,
      priority: ENVELOPE_PRIORITIES[seed % ENVELOPE_PRIORITIES.length]!,
      correlationId: `corr-${seed}`,
      ttlMs: 30_000, // 출처: test fixture ttl for NEXUS-MSG-ENVELOPE round-trip preservation check.
      dedupeKey: `dedupe-${seed}`,
      body: `direct worker task seed=${seed}`,
      attachments: [{ path: `evidence/seed-${seed}.json`, sha256: `sha-seed-${seed}` }],
    };
    const opPrincipal = { seat: 'OP', verified: true as const, authMethod: 'token' as const };
    const opPane: DirectMessageTargetPane = {
      ws,
      pane,
      paneKind: 'agent',
      ownerSeat: 'OP',
      shellTransitioning: false,
      socketPath,
      authSecret,
    };

    const receipts = [];
    for (const binding of ['els-control-door', 'msg-store', 'acp'] as const) {
      const res = await channel.deliver({ principal: opPrincipal, target: opPane, binding, envelope });
      if (!res.ok) {
        return { ok: false, reason: 'binding delivery failed', diff: `${binding}: ${res.code} (${res.reason})` };
      }
      receipts.push(res.receipt);
    }

    const expectedJson = canonicalEnvelopeJson(envelope);
    for (const binding of ['els-control-door', 'msg-store', 'acp'] as const) {
      if (consumedByBinding[binding].length !== 1) {
        return { ok: false, reason: 'binding delivery count mismatch', diff: `${binding}: expected 1 consumed frame, got ${consumedByBinding[binding].length}` };
      }
      const gotJson = canonicalEnvelopeJson(consumedByBinding[binding][0]!.envelope);
      if (gotJson !== expectedJson) {
        return { ok: false, reason: 'envelope mutated across binding', diff: `${binding}: expected ${expectedJson} got ${gotJson}` };
      }
    }
    if (receipts.length !== 3 || !receipts.every((r) => r.consumed === true && canonicalEnvelopeJson(r.envelope) === expectedJson && r.ownerSeat === 'OP' && r.principal === 'OP')) {
      return { ok: false, reason: 'receipt mismatch', diff: `receipts invalid: ${JSON.stringify(receipts)}` };
    }

    // Refusal 1: shell transition in progress (both target flag and live listener guard)
    const shellRefused = await channel.deliver({
      principal: opPrincipal,
      target: { ...opPane, shellTransitioning: true },
      binding: 'els-control-door',
      envelope,
    });
    transitioning = true;
    const listenerShellRefused = await channel.deliver({
      principal: opPrincipal,
      target: opPane,
      binding: 'els-control-door',
      envelope,
    });
    transitioning = false;
    if (shellRefused.ok || shellRefused.code !== 'shell-transitioning' || listenerShellRefused.ok || listenerShellRefused.code !== 'shell-transitioning') {
      return { ok: false, reason: 'shell-transition not refused fail-closed', diff: JSON.stringify({ shellRefused, listenerShellRefused }) };
    }

    // Refusal 2: foreign ownerSeat & unknown ownerSeat
    const foreignRefused = await channel.deliver({
      principal: { seat: 'HAND-OTHER', verified: true, authMethod: 'token' },
      target: opPane,
      binding: 'els-control-door',
      envelope: { ...envelope, from: 'HAND-OTHER' },
    });
    const unknownOwnerRefused = await channel.deliver({
      principal: opPrincipal,
      target: { ...opPane, ownerSeat: undefined },
      binding: 'els-control-door',
      envelope,
    });
    if (foreignRefused.ok || foreignRefused.code !== 'owner-mismatch' || unknownOwnerRefused.ok || unknownOwnerRefused.code !== 'owner-unknown') {
      return { ok: false, reason: 'ownerSeat boundary not enforced fail-closed', diff: JSON.stringify({ foreignRefused, unknownOwnerRefused }) };
    }

    // Refusal 3: unauthenticated caller & raw pty binding on agent pane
    const unauthRefused = await channel.deliver({
      principal: { seat: 'OP', verified: false },
      target: opPane,
      binding: 'els-control-door',
      envelope,
    });
    const ptyRefused = await channel.deliver({
      principal: opPrincipal,
      target: opPane,
      binding: 'pty',
      envelope,
    });
    if (unauthRefused.ok || unauthRefused.code !== 'unauthenticated' || ptyRefused.ok || ptyRefused.code !== 'pty-text-forbidden') {
      return { ok: false, reason: 'auth or pty prohibition not enforced fail-closed', diff: JSON.stringify({ unauthRefused, ptyRefused }) };
    }

    // Verify zero spurious deliveries after all refusals
    if (consumedByBinding['els-control-door'].length !== 1 || consumedByBinding['msg-store'].length !== 1 || consumedByBinding.acp.length !== 1) {
      return { ok: false, reason: 'refused message leaked into consumer', diff: JSON.stringify(consumedByBinding) };
    }

    ctx.recorder.event('worker-sim:direct-message-bindings', {
      seed,
      engine: ctx.engine,
      receipts: receipts.map((r) => ({ binding: r.binding, receiptId: r.receiptId, consumed: r.consumed })),
      refusals: [shellRefused.code, listenerShellRefused.code, foreignRefused.code, unknownOwnerRefused.code, unauthRefused.code, ptyRefused.code],
    });
    return { ok: true };
  } finally {
    await listener.close();
    if (shortTmpDir) rmSync(shortTmpDir, { recursive: true, force: true });
  }
}

async function runStall(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const worker = ctx.device<WorkerSim>('WORKER-SIM');
  let clockMs = 1000;
  const stallWindowMs = 5000;
  const extraSilenceMs = 500 + Math.floor(ctx.random() * 500);
  return withRegistryStore(() => clockMs, (store) => {
    const consumer = createWorkerFrameConsumer(store, { stallAfterMs: stallWindowMs, now: () => clockMs, owner: 'SEAT-SIM' });
    const events = [worker.emit({ kind: 'state', state: 'working' }), ...worker.stall()];
    for (const ev of events) {
      const res = consumer.consume(over(ev));
      if (!res.accepted) return fail('stall-consume-failed', res);
    }
    clockMs += stallWindowMs + extraSilenceMs;
    const stalled = consumer.sweepStalls(clockMs);
    const row = store.getWorker('worker-sim-pane');
    const badge = consumer.badgeFor('sim-pane');
    const watch = store.eventsSince(0);
    if (stalled.length !== 1 || row?.actualState !== 'stalled' || !badge?.stalled || badge.label !== '[⏸ stalled]') {
      return fail('stall-not-observed', { stalled, state: row?.actualState, badge });
    }
    const stallEv = watch.find((e) => e.type === 'state' && e.toState === 'stalled');
    if (!stallEv) return fail('stall-watch-missing', watch);
    ctx.recorder.event('worker-sim:stall', { seed: ctx.seed, engine: ctx.engine, workerId: row.id, badge: badge.label, watchSeq: stallEv.seq });
    return { ok: true };
  });
}

async function runDeath(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const worker = ctx.device<WorkerSim>('WORKER-SIM');
  const clockMs = 1000 + ctx.seed * 10;
  return withRegistryStore(() => clockMs, (store) => {
    const consumer = createWorkerFrameConsumer(store, { now: () => clockMs, owner: 'SEAT-SIM' });
    const start = consumer.consume(over(worker.emit({ kind: 'state', state: 'working' })));
    const dead = consumer.consume(over(worker.die()));
    const row = store.getWorker('worker-sim-pane');
    const lateAfterDeath = consumer.consume(over(worker.emit({ kind: 'state', state: 'working' })));
    const rowAfter = store.getWorker('worker-sim-pane');
    if (!start.accepted || !dead.accepted || row?.actualState !== 'done') {
      return fail('death-not-terminal', { start, dead, state: row?.actualState });
    }
    if (lateAfterDeath.accepted || rowAfter?.actualState !== 'done') {
      return fail('death-revived-by-late-frame', { lateAfterDeath, stateAfter: rowAfter?.actualState });
    }
    ctx.recorder.event('worker-sim:death', { seed: ctx.seed, engine: ctx.engine, workerId: row.id, terminalState: row.actualState });
    return { ok: true };
  });
}

async function runApproval(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const worker = ctx.device<WorkerSim>('WORKER-SIM');
  const clockMs = 2000 + ctx.seed * 10;
  return withRegistryStore(() => clockMs, (store) => {
    const consumer = createWorkerFrameConsumer(store, { now: () => clockMs, owner: 'SEAT-SIM' });
    consumer.consume(over(worker.emit({ kind: 'state', state: 'working' })));
    const approval = consumer.consume(over(worker.approval()));
    const row = store.getWorker('worker-sim-pane');
    const badge = consumer.badgeFor('sim-pane');
    const unified = createUnifiedWorkerRegistry({ store, now: () => new Date(clockMs) });
    const tabBadge = unified.badgeFor?.('worker-sim-pane');
    if (!approval.accepted || row?.actualState !== 'needs-approval' || !badge?.needsApproval || tabBadge?.label !== '[? needs-approval]') {
      return fail('approval-badge-missing', { approval, state: row?.actualState, badge, tabBadge });
    }
    ctx.recorder.event('worker-sim:approval', { seed: ctx.seed, engine: ctx.engine, workerId: row.id, badge: badge.label });
    return { ok: true };
  });
}

async function runReorder(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const worker = ctx.device<WorkerSim>('WORKER-SIM');
  const clockMs = 3000 + ctx.seed * 10;
  return withRegistryStore(() => clockMs, (store) => {
    const consumer = createWorkerFrameConsumer(store, { now: () => clockMs, owner: 'SEAT-SIM' });
    const first = worker.emit({ kind: 'state', state: 'working' });
    const newer = worker.emit({ kind: 'state', state: 'idle' });
    const r1 = consumer.consume(over(first));
    const [dup1, dup2, late] = worker.duplicateAndLate(first, newer).map((f) => consumer.consume(over(f)));
    const row = store.getWorker('worker-sim-pane');
    const stateEvents = store.eventsSince(0).filter((e) => e.type === 'state').map((e) => `${e.fromState}->${e.toState}`);
    if (!r1.accepted || !dup1?.accepted || dup2?.accepted !== false || late?.accepted !== false || row?.actualState !== 'idle') {
      return fail('reorder-rewound-state', { r1, dup1, dup2, late, state: row?.actualState, stateEvents });
    }
    ctx.recorder.event('worker-sim:reorder', { seed: ctx.seed, engine: ctx.engine, finalState: row.actualState, rejectedCount: 2 });
    return { ok: true };
  });
}

async function runFlood(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const worker = ctx.device<WorkerSim>('WORKER-SIM');
  const clockMs = 4000 + ctx.seed * 10;
  return withRegistryStore(() => clockMs, (store) => {
    const consumer = createWorkerFrameConsumer(store, { now: () => clockMs, owner: 'SEAT-SIM' });
    const burst = worker.flood(25); // 출처: #95169 burst injection scenario, not a production bound.
    const accepted = burst.filter((f) => consumer.consume(over(f)).accepted).length;
    const outputs = store.eventsSince(0).filter((e) => e.type === 'output');
    if (accepted !== burst.length || outputs.length !== burst.length) {
      return fail('flood-dropped-events', { burst: burst.length, accepted, outputs: outputs.length });
    }
    ctx.recorder.event('worker-sim:flood', { seed: ctx.seed, engine: ctx.engine, accepted, recordedOutputs: outputs.length });
    return { ok: true };
  });
}

async function runMixed(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const clockMs = 5000 + ctx.seed * 10;
  return withRegistryStore(() => clockMs, (store) => {
    const consumer = createWorkerFrameConsumer(store, { now: () => clockMs, owner: 'SEAT-SIM' });
    const kinds: readonly SimWorkerKind[] = ['shell', 'script', 'inline-agent', 'pane-agent', 'cli'];
    for (const kind of kinds) {
      const sim = createWorkerSim(`pane-${kind}-s${ctx.seed}`, () => clockMs, kind);
      const res = consumer.consume(over(sim.emit({ kind: 'state', state: 'working' })), kind);
      if (!res.accepted) return fail(`mixed-consume-failed:${kind}`, res);
    }
    const unified = createUnifiedWorkerRegistry({ store, now: () => new Date(clockMs) });
    const rows = unified.list();
    const watch = store.eventsSince(0);
    const registeredWorkers = new Set(watch.filter((e) => e.type === 'registered').map((e) => e.workerId));
    const projectedKinds = new Set(rows.map((r) => r.kind));
    if (rows.length !== 5 || registeredWorkers.size !== 5 || projectedKinds.size !== 5) {
      return fail('mixed-fanout-mismatch', { rows, registeredCount: registeredWorkers.size });
    }
    ctx.recorder.event('worker-sim:mixed', { seed: ctx.seed, engine: ctx.engine, kinds: [...projectedKinds].sort(), watchEvents: watch.length });
    return { ok: true };
  });
}

async function runBindings(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const clockMs = 6000 + ctx.seed * 10;
  const registryOutcome = await withRegistryStoreAsync(() => clockMs, async (store) => {
    const consumer = createWorkerFrameConsumer(store, { now: () => clockMs, owner: 'SEAT-SIM' });
    const sim = createWorkerSim(`pane-bind-s${ctx.seed}`, () => clockMs, 'pane-agent');
    consumer.consume(over(sim.emit({ kind: 'state', state: 'working' })), 'pane-agent');
    const workerId = `worker-pane-bind-s${ctx.seed}`;

    // 1. Equal envelope semantics across 3 transport bindings (msg-store · els-control · http).
    const bindings: readonly EnvelopeBinding[] = ['msg-store', 'els-control', 'http'];
    const delivered = bindings.map((binding, idx) => {
      const envelope: MessageEnvelope = {
        id: `env-${ctx.seed}-${idx}`,
        from: 'SEAT-SIM',
        to: workerId,
        kind: 'control',
        priority: 'normal',
        body: 'status-check',
      };
      return consumer.deliverEnvelope(binding, envelope);
    });
    if (delivered.some((d) => !d.ok || !d.watchEvent || d.watchEvent.type !== 'steer')) {
      return fail('binding-envelope-divergence', delivered);
    }

    // 2. REST /v1/workers, /v1/worker-registry/snapshot, SSE watch, and UnifiedWorkerRegistry project identical state.
    const restList = routeWorkerRegistry(store, { method: 'GET', path: '/v1/workers', identity: 'hq-control' });
    const restSnap = routeWorkerRegistry(store, { method: 'GET', path: '/v1/worker-registry/snapshot', identity: 'hq-control' });
    const unified = createUnifiedWorkerRegistry({ store, now: () => new Date(clockMs) });
    const front = bindWorkerRegistryFront(store);
    const sse = front.sseFromLastEventId('0');
    const reader = sse.getReader();
    const firstChunk = await reader.read();
    await reader.cancel();
    const sseText = firstChunk.value ? new TextDecoder().decode(firstChunk.value) : '';

    if (
      restList.status !== 200
      || restSnap.status !== 200
      || !Array.isArray(restList.body)
      || restList.body.length !== 1
      || unified.list().length !== 1
      || !sseText.includes('event: worker-watch')
      || !sseText.includes(workerId)
    ) {
      return fail('binding-front-mismatch', { restListStatus: restList.status, restSnapStatus: restSnap.status, unified: unified.list(), sseText });
    }
    ctx.recorder.event('worker-sim:bindings', {
      seed: ctx.seed,
      engine: ctx.engine,
      bindings: [...bindings],
      workerId,
      watchEvents: store.eventsSince(0).length,
    });
    return { ok: true as const };
  });
  if (!registryOutcome.ok) return registryOutcome;
  return runDirectMessageBindings(ctx);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'WORKER-STALL', title: 'silent worker becomes stalled in nexus registry + hybrid badge', devices: ['WORKER-SIM'], run: runStall },
  { id: 'WORKER-DEATH', title: 'dead worker becomes terminal in nexus registry and rejects late frames', devices: ['WORKER-SIM'], run: runDeath },
  { id: 'WORKER-APPROVAL', title: 'approval wait is visible in nexus registry and hybrid seat badge', devices: ['WORKER-SIM'], run: runApproval },
  { id: 'WORKER-REORDER', title: 'duplicate and late frames do not rewind nexus worker state', devices: ['WORKER-SIM'], run: runReorder },
  { id: 'WORKER-FLOOD', title: 'output burst remains observable in nexus watch without loss', devices: ['WORKER-SIM'], run: runFlood },
  { id: 'WORKER-MIXED', title: 'mixed-kind fanout reports through one nexus watch and unified projection', devices: ['WORKER-SIM'], run: runMixed },
  { id: 'WORKER-BINDINGS', title: 'one envelope and registry state have equal semantics across bindings', devices: ['WORKER-SIM'], run: runBindings },
  ...wireScenarios,
];
