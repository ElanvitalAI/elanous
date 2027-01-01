// WEAVE-PLAY-CORE · the sim world a Play runs in (내부 문서 `WEAVE-PLAY` · RFC-sim-edge-creator §3b «진짜 코드, 가짜 경계»).
//
// S: a Weave Play must run the real runner over the real graph, yet touch nothing outside — no network, no provider, no secret,
//    no token, no process.
// C: the runner already takes every outside door as an injected dep (capabilityProviders · inProcessHandlers · runBash · callLLM).
// Q: one generic fake boundary for ANY graph, driven only by the assumption set?
// A: `createSimWorld(...)` registers a fake provider for every contract the graph (and the policy) names, answers each call
//    from the set (node-id stub → contract stub → echo), fails the first N calls of a flaky key, moves time only on a fake
//    clock, turns outside sends into Play outputs, and stubs every in-process handler except the pure ones. `ta-make` (the
//    LLM-shaped maker) answers from a recorded cassette (llm: replay · src/ux-sim/sim-llm-record.ts) or a deterministic stub.
//
// 세 얼굴: 관측 = `calls` (every boundary crossing · node · contract · answer) ⊕ `outputs` ⊕ llm counters / 판단 근거 = the
//          assumption set only (no wall clock · no randomness) / 수복과 인계 = an unknown handler or contract answers with an
//          echo stub and is listed in `stubbedHandlers` — never a live call.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityRegistry,
  type GraphContractId,
} from '../../graph-runner/capabilities.js';
import type { InProcessHandler, InProcessHandlerContext, InProcessHandlerRegistry, InProcessHandlerResult } from '../../graph-runner/in-process-registry.js';
import { createElanUnitHandler, type ElanCellEnd, type ElanCellStart } from '../../graph-runner/runner/elan-unit.js';
import { createOrganUnitHandler } from '../../graph-runner/runner/organ-unit.js';
import { emptyBoard, organTick, type OrganState } from '../../kit/elan-organ/tick.js';
import type { LiveElanEnd, LiveOrganDeps } from '../../kit/elan-organ/live.js';
import type { OrganSpec } from '../../kit/elan-organ/spec.js';
import { runAggregate } from '../../kit/elan-organ/aggregate-package.js';
import type { GraphRunOptions } from '../../graph-runner/runner-types.js';
import { createTaDecideHandler, createTaMakeHandler, type MakeRequest } from '../../graph-runner/ta-decide-make-handlers.js';
import { replayLlmCassette } from '../../ux-sim/sim-llm-record.js';
import { createFakeWorld } from '../../ux-sim/simkit/fake-world.js';
import type { PlayAssumptionSet, PlayOutput, PlayStub, SimGridEvent, SimGridSnapshot } from '../../nexus/api/weave-play-wire.js';
import { parse as parseYaml } from 'yaml';
import { createFakeCloudVm } from '../../ux-sim/fake-cloud-vm.js';
import { simPodDeath } from '../../ux-sim/fault-pod-death.js';
import { createGridLedger } from '../../ux-sim/grid-ledger.js';
import { WEAVE_PLAY_POLICY_FILE, type WeavePlayPolicy } from './policy.js';
import { SCREEN_ACTION_CONTRACT, screenActionProvider, type ScreenRecording } from './screen-recording.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Time inside a Play: starts at the set's clock and only moves when the Play moves it. */
export interface FakeClock {
  nowMs(): number;
  now(): Date;
  advance(ms: number): void;
}
export function createFakeClock(startIso: string): FakeClock {
  let at = Date.parse(startIso);
  if (!Number.isFinite(at)) throw new Error(`fake clock: invalid start ${startIso}`);
  return { nowMs: () => at, now: () => new Date(at), advance: (ms) => { if (ms > 0) at += ms; } };
}

/** One call that reached the fake boundary. */
export interface SimBoundaryCall {
  readonly seq: number;
  readonly kind: 'capability' | 'handler' | 'bash' | 'llm' | 'tool';
  readonly key: string;
  readonly nodeId: string;
  /** Absent for a cmd recipe or a prompt call (the runner hands those no run context). */
  readonly graphId?: string;
  readonly runId?: string;
  readonly answer: 'stub' | 'echo' | 'fail-first' | 'timeout' | 'replay' | 'pure';
  readonly ok: boolean;
  /** Outside-send idempotency key (contract ⊕ input digest) — set only for a successful outside send. */
  readonly effectKey?: string;
}

export interface SimWorld {
  readonly clock: FakeClock;
  readonly calls: SimBoundaryCall[];
  readonly outputs: PlayOutput[];
  readonly llm: { replayed: number; stubbed: number };
  /** Handler names answered by the echo stub (no pure sim implementation) — e.g. elan-unit / organ-unit in M0. */
  readonly stubbedHandlers: Set<string>;
  readonly deps: NonNullable<GraphRunOptions['deps']>;
  /** The Play tells the world which top-level node is running (cmd recipes inside units answer as that node). */
  enterNode(nodeId: string): void;
  readonly grid?: { snapshot(): SimGridSnapshot };
  /** RTCU-WEAVE-PLAY-NODE — `freefall_act` calls that reached a recorded screen brain (input injection · must be 0). */
  screenInputs(): number;
}

export interface SimWorldInput {
  readonly stateRoot?: string;
  readonly set: PlayAssumptionSet;
  readonly policy: WeavePlayPolicy;
  readonly clock: FakeClock;
  /** Contracts the lowered graph requires (`requires:` of its nodes) — registered beside the policy's boundary contracts. */
  readonly contracts: readonly string[];
  /** llm: replay — the recorded cassette (absent or missing file → every LLM-shaped call is a deterministic stub). */
  readonly cassettePath?: string;
  readonly devices?: ReadonlyMap<string, string>;
  readonly priorGrid?: SimGridSnapshot;
  readonly podNodes?: ReadonlySet<string>;
  /** RTCU-WEAVE-PLAY-NODE — recorded brains for `computer-use.run@1` nodes (absent = every such node is «녹화 없음»). */
  readonly screenRecordings?: readonly ScreenRecording[];
  /** WEAVE-OPS-PLAY-EDGES — when true, every outside effect (capability · handler · bash) must have a simulation stand-in. */
  readonly requireStandIns?: boolean;
  readonly onMissingStandIn?: (info: { nodeId: string; kind: 'capability' | 'handler' | 'bash'; key: string }) => void;
}

/** Pure in-process handlers that may run as is in sim (no I/O): the policy decider. Everything else is stubbed. */
const PURE_HANDLERS = new Set(['ta-decide']);
/** Handler names that are «a body»: in M0 they are stubbed and shown as «엘란 시뮬 미연결» (BOUNDARY.md 연결 1). */
export const ELAN_SIM_HANDLERS = new Set(['elan-unit', 'organ-unit']);

const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (isObj(value)) return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

/** A short echo of the input a stub answers with (no full payload copy into the ledger). */
function inputSummary(input: unknown): Obj {
  if (!isObj(input)) return {};
  const out: Obj = {};
  for (const [k, v] of Object.entries(input)) {
    if (k === 'type') continue;
    out[k] = typeof v === 'string' ? v.slice(0, 120) : typeof v === 'number' || typeof v === 'boolean' || v === null ? v : `[${Array.isArray(v) ? 'list' : 'map'}]`;
  }
  return out;
}

function designReference(obj: Obj) {
  return [obj.designRef, obj.design].find((ref): ref is Obj =>
    isObj(ref) && ('mediaRef' in ref || 'frameId' in ref || 'reason' in ref));
}

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
/** Shape a caught outside send for the output widget: html → web · ANSI/stdout → terminal · design artifact ref → design ·
 *  a text/message → message · anything else → json. */
export function classifyPlayOutput(node: string, contract: string | undefined, payload: unknown, max: number): PlayOutput {
  const title = contract ? `${node} · ${contract}` : node;
  const clip = (s: string) => s.length > max ? s.slice(0, max) : s;
  const base = { node, ...(contract ? { contract } : {}), title };
  const obj = isObj(payload) ? payload : {};
  const designRef = designReference(obj);
  if (obj.provider === 'design' || designRef || (typeof obj.boardId === 'string' && typeof obj.frameId === 'string' &&
      (typeof obj.design === 'string' || typeof obj.designRef === 'string' || 'mediaRef' in obj))) {
    const ref = designRef ?? obj;
    const fields = ['mediaRef', 'boardId', 'frameId', 'projectId', 'reason'] as const;
    const design = Object.fromEntries(fields.flatMap((key) => {
      const value = ref[key];
      return typeof value === 'string' && value.trim() && value.length <= max ? [[key, value.trim()]] : [];
    }));
    return { ...base, kind: 'design', body: '', design };
  }
  const strings = Object.entries(obj).filter((e): e is [string, string] => typeof e[1] === 'string');
  const html = typeof obj.html === 'string' ? obj.html : strings.find(([, v]) => /^\s*<(!doctype|html|body|div|section|main|p|h[1-6])\b/i.test(v))?.[1];
  if (html) return { ...base, kind: 'web', body: clip(html) };
  const term = typeof obj.stdout === 'string' ? obj.stdout : typeof obj.terminal === 'string' ? obj.terminal : strings.find(([, v]) => ANSI.test(v))?.[1];
  ANSI.lastIndex = 0;
  if (term) return { ...base, kind: 'terminal', body: clip(term.replace(ANSI, '')) };
  const design = typeof obj.design === 'string' ? obj.design : typeof obj.designRef === 'string' ? obj.designRef
    : strings.find(([k, v]) => /artifact|ref|file/i.test(k) && /\.(fig|svg|png|jpe?g|pdf)$/i.test(v))?.[1];
  if (design) return { ...base, kind: 'design', body: clip(design) };
  const text = typeof obj.text === 'string' ? obj.text : typeof obj.message === 'string' ? obj.message : typeof obj.body === 'string' ? obj.body : undefined;
  if (text !== undefined) return { ...base, kind: 'message', body: clip(text) };
  if (typeof payload === 'string') return { ...base, kind: 'message', body: clip(payload) };
  return { ...base, kind: 'json', body: clip(JSON.stringify(payload ?? null, null, 2)) };
}

function createSimGrid({ set, clock, devices, priorGrid, podNodes, policy: playPolicy }: SimWorldInput) {
  const entries = Object.entries(set.grid ?? {});
  if (!entries.length) return undefined;
  const raw: unknown = parseYaml(readFileSync(WEAVE_PLAY_POLICY_FILE, 'utf8'));
  const policy = isObj(raw) ? raw.grid : undefined;
  if (!isObj(policy) || !isObj(policy.presets)) throw new Error('grid policy is missing');
  const { capacity, heartbeat_ttl_ms: heartbeatTtlMs, notice_ms: noticeMs, presets } = policy;
  if (typeof capacity !== 'number' || !Number.isSafeInteger(capacity) || capacity <= 0
    || typeof heartbeatTtlMs !== 'number' || !Number.isSafeInteger(heartbeatTtlMs) || heartbeatTtlMs < 0
    || typeof noticeMs !== 'number' || !Number.isSafeInteger(noticeMs) || noticeMs < 0) {
    throw new Error('invalid grid policy capacity or timing');
  }
  const events = [...(priorGrid?.events ?? [])];
  const lost = new Set(events.filter(e => e.phase === 'reclaimed' || e.phase === 'pod-death').map(e => e.device));
  const ledger = createGridLedger({ now: clock.nowMs, heartbeatTtlMs });
  const vm = createFakeCloudVm();
  const inventory = new Map(entries.map(([name, device]) => {
    const kind = device.kind ?? (device.preset || device.state === 'reclaimed' ? 'spot' : 'vm');
    const preset = device.preset === undefined ? undefined : Object.hasOwn(presets, device.preset) ? presets[device.preset] : null;
    if (device.preset !== undefined && (kind !== 'spot' || !['notice', 'reclaim', 'available', 'down'].includes(String(preset)))) {
      throw new Error(`invalid spot preset: ${device.preset}`);
    }
    if (kind !== 'pod') vm.createFromImage({ id: name, imageDigest: kind, hourlyCost: 0 });
    return [name, { ...device, kind, preset }] as const;
  }));
  for (const [node, name] of devices ?? []) {
    if (!inventory.has(name)) throw new Error(`unknown-grid-device: ${node} requests ${name.replace(/\s+/g, ' ')}`);
  }
  const grid = set.name;
  ledger.registerGrid({
    id: grid, hosts: entries.map(([host]) => ({ host, capacity })),
    caps: { trainShards: capacity, gatePods: capacity, taPods: capacity, taParents: capacity, remoteGateSlots: capacity },
  });
  let sequence = 0;
  return {
    snapshot: (): SimGridSnapshot => ({
      events: [...events],
      activeLeases: entries.reduce((sum, [host]) => sum + ledger.who({ host }).leases.filter(row => row.state !== 'ended').length, 0),
      costUsd: vm.statusAll().reduce((sum, device) => sum + device.estimatedCost, 0),
    }),
    async run<T>(node: string, execute: () => T | Promise<T>, unavailable: (outcome: 'rework' | 'fail' | 'timeout') => T): Promise<T> {
      const preferred = devices?.get(node);
      const usable = (name: string) => {
        const device = inventory.get(name)!;
        return (!podNodes?.has(node) || device.kind === 'pod')
          && !lost.has(name) && device.state !== 'down' && device.preset !== 'down'
          && ledger.who({ host: name }).leases.filter(row => row.state !== 'ended').length < capacity;
      };
      const name = preferred !== undefined && usable(preferred) ? preferred : [...inventory.keys()].find(usable);
      if (name === undefined) return unavailable('fail');
      const device = inventory.get(name)!;
      const fp = String(++sequence);
      const record = (phase: SimGridEvent['phase'], evidence?: string) => events.push({
        node, device: name, kind: device.kind, phase, at: clock.now().toISOString(), ...(evidence ? { evidence } : {}),
      });
      ledger.createLease({ fp, grid, host: name, lane: 'dedicated', mission: {} });
      let vmLease = false;
      try {
        if (device.kind !== 'pod') {
          vm.openLease(name);
          vmLease = true;
        }
        record('leased');
        if (device.state === 'slow') {
          const latency = device.latencyMs ?? 0;
          clock.advance(Math.min(latency, playPolicy.sim.nodeTimeoutMs));
          if (latency > playPolicy.sim.nodeTimeoutMs) {
            record('timeout', `device latency ${latency}ms exceeds ${playPolicy.sim.nodeTimeoutMs}ms`);
            return unavailable('timeout');
          }
        }
        if (device.state === 'reclaimed' || device.preset === 'notice' || device.preset === 'reclaim') {
          if (device.kind === 'spot' && device.preset !== 'reclaim') {
            record('warning');
            clock.advance(noticeMs);
          }
          if (device.kind === 'pod') {
            const pod = simPodDeath({ job: name, runId: fp, logs: '', exit: { state: 'failed', containerReason: 'Error' } });
            record('pod-death', pod.source);
          } else {
            vm.disappear(name);
            record('reclaimed');
          }
          lost.add(name);
          return unavailable('rework');
        }
        return await execute();
      } finally {
        if (vmLease && !lost.has(name)) vm.closeLease(name);
        ledger.endLease(fp);
        record('released');
      }
    },
  };
}

export function createSimWorld(input: SimWorldInput): SimWorld {
  const { set, policy, clock } = input;
  const grid = createSimGrid(input);
  let currentNode = '';
  const onDevice = <T>(node: string, execute: () => T | Promise<T>, unavailable: (outcome: 'rework' | 'fail' | 'timeout') => T) =>
    grid ? grid.run(currentNode || node, execute, unavailable) : execute();
  const deviceFailure = (outcome: 'rework' | 'fail' | 'timeout'): InProcessHandlerResult => ({
    ok: outcome === 'rework', outcome: outcome === 'timeout' ? 'fail' : outcome, result: {},
    ...(outcome === 'timeout' ? { error: 'grid device timed out' } : {}),
    evidence: { reason: outcome === 'timeout' ? 'grid-device-timeout' : 'grid-device-unavailable' },
  });
  const calls: SimBoundaryCall[] = [];
  const outputs: PlayOutput[] = [];
  const llm = { replayed: 0, stubbed: 0 };
  const stubbedHandlers = new Set<string>();
  const fakeWorld = createFakeWorld({ ...set, journal: () => calls });
  const outside = new Set(policy.sim.outsideSendContracts);
  let seq = 0;

  const failFirst = fakeWorld.failFirst;
  const push = (row: Omit<SimBoundaryCall, 'seq'>) => { fakeWorld.record({ seq: ++seq, ...row }); };
  /** Apply a stub's latency on the fake clock; past the policy timeout the call is a timeout (never a wall-clock wait). */
  const delayed = (stub: PlayStub | undefined): boolean => {
    const ms = stub?.delayMs ?? 0;
    clock.advance(Math.min(ms, policy.sim.nodeTimeoutMs));
    return ms > policy.sim.nodeTimeoutMs;
  };

  const answer = (kind: 'capability' | 'handler', c: InProcessHandlerContext, key: string, okOutcome: string): InProcessHandlerResult => {
    const row = { kind, key, nodeId: c.nodeId, graphId: c.graphId, runId: c.runId };
    const stub = fakeWorld.stubFor(c.nodeId, key);
    if (input.requireStandIns && !stub) {
      push({ ...row, answer: 'stub', ok: false });
      input.onMissingStandIn?.({ nodeId: c.nodeId, kind, key });
      return { ok: false, outcome: 'failed', error: `missing-stand-in: ${c.nodeId} (${kind} ${key}) has no simulation stand-in`, costUsd: 0 };
    }
    if (failFirst(c.nodeId, key)) {
      push({ ...row, answer: 'fail-first', ok: false });
      return { ok: false, outcome: 'fail', error: `${key} unavailable (assumption failFirst)` };
    }
    if (delayed(stub)) {
      push({ ...row, answer: 'timeout', ok: false });
      return { ok: false, outcome: 'fail', error: `${key} timed out on the fake clock (${stub?.delayMs}ms > ${policy.sim.nodeTimeoutMs}ms)` };
    }
    const ok = stub?.ok ?? true;
    const result = stub && Object.hasOwn(stub, 'result') ? stub.result
      : { stub: true, text: `(stub) ${key} · ${c.nodeId}`, ...inputSummary(c.input) };
    const outcome = stub?.outcome ?? (ok ? okOutcome : 'fail');
    // A returned design replaces the send preview, but the send still records its effect key.
    const generated = ok && isObj(result) && designReference(result)
      ? classifyPlayOutput(c.nodeId, key, result, policy.sim.outputBodyMax) : undefined;
    if (generated) outputs.push(generated);
    let effectKey: string | undefined;
    if (ok && kind === 'capability' && outside.has(key)) {
      const payload = isObj(c.input) ? Object.fromEntries(Object.entries(c.input).filter(([k]) => k !== 'type')) : c.input;
      effectKey = `${key}:${typeof (payload as Obj)?.idempotencyKey === 'string' ? (payload as Obj).idempotencyKey : sha(stableJson(payload)).slice(0, 16)}`;
      if (!generated) outputs.push(classifyPlayOutput(c.nodeId, key, payload, policy.sim.outputBodyMax));
    } else if (!generated && kind === 'capability' && key.startsWith('gen-job.')) {
      // A gen-job stub returns its artifact (or a missing-media reason) in the result.
      const provider = isObj(c.input) ? c.input.provider : undefined;
      const artifact = isObj(result) ? result : {};
      const output = classifyPlayOutput(c.nodeId, key,
        provider === 'design' ? { ...artifact, provider } : artifact, policy.sim.outputBodyMax);
      if (output.design) outputs.push(output);
    }
    push({ ...row, answer: stub ? 'stub' : 'echo', ok, ...(effectKey ? { effectKey } : {}) });
    return ok ? { ok: true, outcome, result, costUsd: 0 } : { ok: false, outcome, result, error: `${key} failed (assumption stub)`, costUsd: 0 };
  };

  let registry: GraphCapabilityRegistry = emptyGraphCapabilityRegistry();
  const contracts = [...new Set([...policy.sim.boundaryContracts, ...input.contracts])].sort();
  // A screen-action node with no stub in the set replays its recorded brain through the real adapter (plan preview only).
  const screen = screenActionProvider(input.screenRecordings ?? [], input.stateRoot);
  const screenAnswer = async (c: InProcessHandlerContext): Promise<InProcessHandlerResult> => {
    if (fakeWorld.stubFor(c.nodeId, SCREEN_ACTION_CONTRACT) || set.failFirst?.[c.nodeId] !== undefined || set.failFirst?.[SCREEN_ACTION_CONTRACT] !== undefined)
      return answer('capability', c, SCREEN_ACTION_CONTRACT, 'ok');
    const ran = await screen.invoke(c);
    outputs.push(...ran.outputs);
    push({ kind: 'capability', key: SCREEN_ACTION_CONTRACT, nodeId: c.nodeId, graphId: c.graphId, runId: c.runId, answer: ran.answer, ok: ran.result.ok });
    return ran.result;
  };
  for (const contract of contracts) {
    registry = registerGraphCapabilityContract(registry, { id: contract as GraphContractId, input: { type: 'object' }, output: {} });
    registry = registerGraphCapabilityProviderDeclaration(registry, {
      id: `sim-${contract.replace(/[.@]/g, '-')}`, provides: [contract as GraphContractId], tier: 'free',
      invoke: async (c: InProcessHandlerContext) => onDevice(c.nodeId, () => (contract === SCREEN_ACTION_CONTRACT ? screenAnswer(c) : answer('capability', c, contract, 'ok')), deviceFailure),
    });
  }

  // LLM-shaped maker: replay a recorded cassette, else a deterministic stub. Never a live call.
  const maker = async (req: MakeRequest) => {
    const prompt = `${req.kind}\n${req.ask}\n${stableJson(req.prior ?? null)}`;
    if (set.llm === 'replay' && input.cassettePath && existsSync(input.cassettePath)) {
      const receipt = await replayLlmCassette({ cassettePath: input.cassettePath, calls: [{ nodeId: req.nodeId, messages: [{ role: 'user', content: prompt }] }], wallNow: () => clock.now() });
      const hit = receipt.results[0];
      if (hit?.hit && hit.text) {
        llm.replayed++;
        push({ kind: 'llm', key: 'replay', nodeId: req.nodeId, graphId: req.graphId, runId: req.runId, answer: 'replay', ok: true });
        return { ok: true, ref: hit.text, checks: Object.fromEntries(req.doneWhen.map(c => [c, true])), costUsd: 0 };
      }
    }
    llm.stubbed++;
    push({ kind: 'llm', key: 'stub', nodeId: req.nodeId, graphId: req.graphId, runId: req.runId, answer: 'stub', ok: true });
    return { ok: true, ref: `${req.kind}: ${req.ask.slice(0, 48)} [${sha(prompt).slice(0, 8)}]`, checks: Object.fromEntries(req.doneWhen.map(c => [c, true])), costUsd: 0 };
  };
  const makers = new Proxy({}, { get: () => maker, has: () => true, getOwnPropertyDescriptor: () => ({ configurable: true, enumerable: true, value: maker }) }) as Record<string, typeof maker>;
  const simulatedElanStart: ElanCellStart = async (template, req, ctx) => {
    const id = `sim-${sha(`${template}:${req.goal}:${ctx.nodeId}:${ctx.runId}`).slice(0, 12)}`;
    return {
      id,
      done: Promise.resolve<ElanCellEnd>({ verdict: 'done', reason: `simulated Elan receipt for ${template}`, artifacts: [] }),
    };
  };
  const elanUnit = createElanUnitHandler({ start: simulatedElanStart });
  const simulatedOrganDeps = (spec: OrganSpec): LiveOrganDeps => {
    let state: OrganState | null = null;
    let board = emptyBoard();
    return {
      door: {
        open: async (_need, _brain, start) => {
          const handle = await start();
          return 'refused' in handle ? handle : { body: `sim:${handle.elan}`, handle };
        },
        release: () => {},
      },
      start: async (req) => {
        const end: LiveElanEnd = { verdict: 'done', reason: 'simulated organ receipt', artifacts: [] };
        return { elan: `sim-${sha(`${req.template}:${req.lease}`).slice(0, 12)}`, done: Promise.resolve(end) };
      },
      brainOf: () => ({ declared: null, grade: null, route: 'simulated', family: 'simulated', channel: 'native', model: 'simulated', skipped: [] }),
      tick: async (facts, now, deps) => {
        const next = await organTick(spec, state, facts, board, now, deps);
        state = next.state;
        board = next.board;
        return next;
      },
      aggregate: (aggregateInput) => runAggregate({ ...aggregateInput, root: input.stateRoot ?? '.' }),
      emit: () => {},
      now: () => clock.now(),
      sleep: async () => {},
    };
  };
  const organUnit = createOrganUnitHandler({ deps: (spec) => simulatedOrganDeps(spec) });
  const known: Record<string, InProcessHandler> = {
    'ta-make': createTaMakeHandler({ makers, now: () => clock.now().toISOString() }),
    'ta-decide': createTaDecideHandler({ now: () => clock.now().toISOString() }),
    'elan-unit': async (c) => {
      if (fakeWorld.stubFor(c.nodeId, 'handler:elan-unit')) return answer('handler', c, 'handler:elan-unit', 'done');
      const result = await elanUnit(c);
      const simulated = { ...result, ok: result.outcome === 'done' };
      push({ kind: 'handler', key: 'elan-unit', nodeId: c.nodeId, graphId: c.graphId, runId: c.runId, answer: 'pure', ok: simulated.ok });
      outputs.push({ kind: 'json', node: c.nodeId, contract: 'handler:elan-unit', title: `${c.nodeId} · 엘란 시뮬 영수 (Elan sim receipt)`, body: JSON.stringify(simulated.result ?? {}) });
      return simulated;
    },
    'organ-unit': async (c) => {
      if (fakeWorld.stubFor(c.nodeId, 'handler:organ-unit')) return answer('handler', c, 'handler:organ-unit', 'done');
      const result = await organUnit(c);
      const simulated = { ...result, ok: result.outcome === 'done' };
      push({ kind: 'handler', key: 'organ-unit', nodeId: c.nodeId, graphId: c.graphId, runId: c.runId, answer: 'pure', ok: simulated.ok });
      outputs.push({ kind: 'json', node: c.nodeId, contract: 'handler:organ-unit', title: `${c.nodeId} · 기관 시뮬 영수 (Organ sim receipt)`, body: JSON.stringify(simulated.result ?? {}) });
      return simulated;
    },
  };
  const unplacedHandler = (name: string): InProcessHandler => {
    if (Object.hasOwn(known, name)) {
      const handler = known[name]!;
      if (!PURE_HANDLERS.has(name)) return handler;
      return async (c) => { const r = await handler(c); push({ kind: 'handler', key: name, nodeId: c.nodeId, graphId: c.graphId, runId: c.runId, answer: 'pure', ok: r.ok }); return r; };
    }
    return async (c) => {
      stubbedHandlers.add(name);
      if (ELAN_SIM_HANDLERS.has(name) && !outputs.some(o => o.node === c.nodeId && o.contract === `handler:${name}`)) {
        outputs.push({ kind: 'json', node: c.nodeId, contract: `handler:${name}`, title: `${c.nodeId} · 엘란 시뮬 미연결 (Elan sim not connected · stub)`, body: '{"stub":true}' });
      }
      if (ELAN_SIM_HANDLERS.has(name) && !fakeWorld.stubFor(c.nodeId, `handler:${name}`)) {
        push({ kind: 'handler', key: name, nodeId: c.nodeId, graphId: c.graphId, runId: c.runId, answer: 'stub', ok: false });
        return { ok: false, outcome: 'failed', error: 'Elan simulation is not connected' };
      }
      return answer('handler', c, `handler:${name}`, 'done');
    };
  };
  const handlerFor = (name: string): InProcessHandler => {
    const handler = unplacedHandler(name);
    return async (c) => onDevice(c.nodeId, () => handler(c), deviceFailure);
  };
  // Every name resolves (the registry is consulted before the runner's own builtins): nothing real runs in sim.
  const inProcessHandlers = new Proxy({} as Record<string, InProcessHandler>, {
    get: (_t, k) => typeof k === 'string' ? handlerFor(k) : undefined,
    has: () => true,
    getOwnPropertyDescriptor: (_t, k) => typeof k === 'string' ? { configurable: true, enumerable: true, value: handlerFor(k) } : undefined,
  }) as InProcessHandlerRegistry;

  // cmd:/bash recipe nodes (inside units) never spawn a process in sim. The node they run under is the top-level node the
  // Play last entered (`enterNode`): its stub · failFirst · delay apply exactly as for a capability or handler.
  const runBash = async (body: string): Promise<{ stdout: string; stderr: string; exitCode: number }> => {
    const row = { kind: 'bash' as const, key: `bash:${sha(body).slice(0, 12)}`, nodeId: currentNode };
    const stub = fakeWorld.stubFor(currentNode, row.key);
    if (input.requireStandIns && !stub) {
      push({ ...row, answer: 'stub', ok: false });
      input.onMissingStandIn?.({ nodeId: currentNode, kind: 'bash', key: row.key });
      return { stdout: JSON.stringify({ outcome: 'fail' }), stderr: `missing-stand-in: ${currentNode} (bash ${row.key}) has no simulation stand-in`, exitCode: 1 };
    }
    if (failFirst(currentNode, row.key)) {
      push({ ...row, answer: 'fail-first', ok: false });
      return { stdout: JSON.stringify({ outcome: 'fail' }), stderr: `${currentNode} unavailable (assumption failFirst)`, exitCode: 1 };
    }
    if (delayed(stub)) {
      push({ ...row, answer: 'timeout', ok: false });
      return { stdout: JSON.stringify({ outcome: 'fail' }), stderr: `${currentNode} timed out on the fake clock`, exitCode: 124 };
    }
    const ok = stub?.ok ?? true;
    push({ ...row, answer: stub ? 'stub' : 'echo', ok });
    const result = stub && Object.hasOwn(stub, 'result') ? stub.result : { stub: true, text: `(stub) ${currentNode || 'bash'}` };
    // What a command would have printed is shown on the terminal surface of the output widget.
    const printed = isObj(result) && typeof result.stdout === 'string' ? result.stdout : isObj(result) && typeof result.text === 'string' ? result.text : JSON.stringify(result);
    outputs.push({ ...classifyPlayOutput(currentNode, row.key, { stdout: printed }, policy.sim.outputBodyMax) });
    return { stdout: JSON.stringify({ outcome: stub?.outcome ?? (ok ? 'ok' : 'fail'), result }), stderr: '', exitCode: ok ? 0 : 1 };
  };
  const callLLM = async (prompt: string): Promise<string> => {
    llm.stubbed++;
    push({ kind: 'llm', key: 'prompt', nodeId: currentNode, answer: 'stub', ok: true });
    return `stub answer [${sha(prompt).slice(0, 8)}]`;
  };
  const resolveGraphSecret = async (): Promise<string | undefined> => undefined;
  const toolAnswer = (kind: string): string => {
    const text = `(stub) plugin tool · ${kind}`;
    outputs.push(classifyPlayOutput(currentNode, kind, text, policy.sim.outputBodyMax));
    return text;
  };

  return { clock, calls, outputs, llm, stubbedHandlers, grid, enterNode: (nodeId) => { currentNode = nodeId; }, screenInputs: screen.inputs,
    deps: { capabilityProviders: registry, inProcessHandlers, callLLM, resolveGraphSecret,
      toolNode: {
        resolvePluginSecrets: () => ({}),
        fetch: async () => Response.json({ stub: true, text: toolAnswer('http') }),
        callMcp: async () => ({ structuredContent: { stub: true, text: toolAnswer('mcp') } }),
        runSkill: async () => toolAnswer('skill'),
        runCft: async () => ({ stub: true, text: toolAnswer('cft') }),
        simulate: async ({ entry, nodeId, nodeInput }) => {
        const key = `tool:${entry.kind}`;
        const stub = fakeWorld.stubFor(nodeId, key);
        const row = { kind: 'tool' as const, key, nodeId };
        if (failFirst(nodeId, key)) {
          push({ ...row, answer: 'fail-first', ok: false });
          return { ok: false, outcome: 'fail', error: `${key} unavailable in Play` };
        }
        if (delayed(stub)) {
          push({ ...row, answer: 'timeout', ok: false });
          return { ok: false, outcome: 'fail', error: `${key} timed out on the fake clock` };
        }
        const ok = stub?.ok ?? true;
        const executor = Object.keys(entry.run ?? {})[0] ?? entry.kind;
        // Keep the concise legacy label for generic node IDs; name the node explicitly when it is the executor.
        const text = nodeId === executor ? `(stub) ${key} · ${nodeId}` : `(stub) plugin tool · ${executor}`;
        const result = stub && Object.hasOwn(stub, 'result') ? stub.result : { stub: true, text, ...inputSummary(nodeInput) };
        push({ ...row, answer: stub ? 'stub' : 'echo', ok });
        outputs.push(classifyPlayOutput(nodeId, key, result, policy.sim.outputBodyMax));
        return { ok, outcome: stub?.outcome ?? (ok ? 'ok' : 'fail'), result, evidence: { stub: true }, costUsd: 0 };
      } },
      runBash: async (body) => onDevice(currentNode, () => runBash(body), outcome => ({
        stdout: JSON.stringify({ outcome: outcome === 'timeout' ? 'fail' : outcome }), stderr: outcome === 'timeout' ? 'grid device timed out' : 'grid device unavailable', exitCode: outcome === 'rework' ? 0 : 1,
      })) } };
}
