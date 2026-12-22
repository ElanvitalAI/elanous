// RESIDENCE — where a subagent lives. S: every fleet batch builds its own process, driver and agent registry, then throws them away.
// Q: how can one long-lived process per host hold many subagents without a second driver, ledger or tick?
// A: a residence serves the existing capsule driver on a local socket. `eln fleet batch` stays the only way in: it finds the host's
//    residence (or starts one), hands each goal over, and keeps its own claims, lanes, timeouts and receipts. A hand tab serves the same
//    door. Observe: one worker-registry row with a heartbeat. Decide: residenceAdmission. Recover: a lost socket is a lost body — the batch
//    moves its goals to the next residence from their checkpoints; a lost host stays the conductor's existing re-placement.
import { createHash, randomUUID } from 'node:crypto';
import { createConnection, createServer, type Socket } from 'node:net';
import { chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkerOwnEvent } from './contract.js';
import type { FleetDriver, FleetDriverCollect, FleetDriverSpawned, FleetSpawnInput } from './fleet.js';
import type { FleetDriverPolicy, WorkerFleetPolicy } from './fleet-policy.js';
import type { UniverseKind } from './remote-universe.js';
import type { ResidenceKind, ResidenceReceipt } from './residence.js';

export interface ResidencePolicy {
  /** Subagents one residence holds at once · 0 = residences off (every batch is its own body). */
  readonly seats: number;
  /** Threads that share the residence's folder work. */
  readonly hands: number;
  readonly heartbeatSec: number; readonly ttlSec: number;
  readonly maxRssMb: number; readonly maxGoals: number; readonly idleMin: number; readonly startTimeoutSec: number; readonly brainOkMin: number; readonly stallLogMs: number;
}
export interface ResidenceIdentity { readonly id: string; readonly kind: ResidenceKind; readonly universe: UniverseKind; readonly stateRoot: string; readonly build: string }

/** One run handed to a residence. `env` is the batch's own body environment: a residence serves many batches, so it never reads its own. */
export interface ResidenceRun {
  readonly run: string; readonly universe: UniverseKind; readonly stateRoot: string;
  readonly input: FleetSpawnInput; readonly driverPolicy: FleetDriverPolicy; readonly fleetPolicy?: WorkerFleetPolicy;
  readonly env: Readonly<Record<string, string>>; readonly codexAccount?: string;
}

/** Seats exist only for real work: the operating universe on the same root, a real brain that answered, and a free place. */
export function residenceAdmission(who: ResidenceIdentity, seats: number, active: number, run: Pick<ResidenceRun, 'universe' | 'stateRoot' | 'env'>,
  brainRefusal: string | null): { readonly ok: true } | { readonly ok: false; readonly busy?: true; readonly reason: string } {
  if (run.universe !== who.universe || run.stateRoot !== who.stateRoot)
    return { ok: false, reason: `residence universe mismatch: ${run.universe}:${run.stateRoot} asked ${who.universe}:${who.stateRoot}` };
  if (who.universe === 'prod' && run.env.ELANOUS_LLM_MODE === 'fake') return { ok: false, reason: 'residence has no seat for a fake brain' };
  if (brainRefusal) return { ok: false, reason: `residence brain check failed: ${brainRefusal}` };
  if (active >= seats) return { ok: false, busy: true, reason: `residence full (${active}/${seats})` };
  return { ok: true };
}

/** One door per state root and build: a new build has its own door, so it opens before the old one has drained. */
export function residenceSocket(stateRoot: string, build: string, dir = tmpdir()): string {
  return join(dir, `eln-res-${createHash('sha256').update(`${stateRoot}\0${build}`).digest('hex').slice(0, 20)}.sock`);
}

type Wire = Readonly<Record<string, unknown>>;
function lines(socket: Socket, take: (message: Wire) => void): (message: Wire) => void {
  let rest = '';
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    const parts = (rest + chunk).split('\n');
    rest = parts.pop()!;
    for (const part of parts) if (part) take(JSON.parse(part) as Wire);
  });
  return message => { if (!socket.destroyed) socket.write(JSON.stringify(message) + '\n'); };
}
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const RESIDENCE_OPEN = 'residence already open for this build';
export interface ResidenceDoor {
  readonly path: string;
  readonly active: () => number;
  readonly served: () => number;
  /** Close the door to new goals; the goals inside run to their end. */
  drain(): void;
  /** Settles when the door is closed and the last goal has left. */
  readonly empty: Promise<void>;
}

/** Serve the capsule driver. A hand tab and the screenless process call this same function. */
export async function openResidenceDoor(input: {
  readonly who: ResidenceIdentity; readonly path: string; readonly seats: () => number;
  /** The one capsule driver, built for a run's own environment over this process's one agent registry. */
  readonly driver: (env: Readonly<Record<string, string>>) => FleetDriver | Promise<FleetDriver>;
  /** null = the goal's brain answered. */
  readonly brainRefusal: (run: ResidenceRun) => Promise<string | null>;
  readonly inAccount?: <T>(account: string | undefined, call: () => Promise<T>) => Promise<T>;
}): Promise<ResidenceDoor> {
  let active = 0, served = 0, draining = false;
  let settle!: () => void;
  const empty = new Promise<void>(resolve => { settle = resolve; });
  const left = (): void => { active--; if (draining && active === 0) settle(); };
  const inAccount = input.inAccount ?? ((_account, call) => call());
  const server = createServer(socket => {
    const runs = new Map<string, { driver: FleetDriver; ref: string; policy: FleetDriverPolicy; done: boolean }>();
    let gone = false;
    const end = (run: string): void => { if (runs.delete(run)) left(); };
    const send = lines(socket, message => { void serve(message); });
    const serve = async (m: Wire): Promise<void> => {
      const n = m.n;
      try {
        if (m.op === 'spawn') {
          const run = m.run as ResidenceRun;
          const verdict = draining ? { ok: false as const, busy: true as const, reason: 'residence draining' }
            : residenceAdmission(input.who, input.seats(), active, run, null);
          if (!verdict.ok) { send({ n, ...verdict }); return; }
          active++; // the place is taken before the first await, so two callers cannot share it
          try {
            const refusal = await input.brainRefusal(run);
            const brain = residenceAdmission(input.who, Infinity, 0, run, refusal);
            if (!brain.ok) { left(); send({ n, ...brain }); return; }
            const driver = await input.driver(run.env);
            const emit = (event: WorkerOwnEvent): void => { send({ run: run.run, event }); };
            const spawned = await inAccount(run.codexAccount, () => driver.spawn(run.input, run.driverPolicy, emit, run.fleetPolicy));
            served++;
            runs.set(run.run, { driver, ref: spawned.ref, policy: run.driverPolicy, done: false });
            send({ n, ok: true, value: { spawned, receipt: { kind: input.who.kind, id: input.who.id, build: input.who.build } } });
            if (gone) await abandon(run.run);
          } catch (error) { if (!runs.has(run.run)) left(); throw error; }
          return;
        }
        const body = runs.get(String(m.run));
        if (!body) throw new Error(`run ${String(m.run)} is not in this residence`);
        const value = m.op === 'collect' ? await body.driver.collect(body.ref, body.policy, m.state as never)
          : m.op === 'cleanup' ? { report: await body.driver.cleanup?.(body.ref, body.policy) ?? null, last: await body.driver.collect(body.ref, body.policy, 'done') }
            : m.op === 'stop' ? await body.driver.stop(body.ref, String(m.text))
              : m.op === 'steer' && body.driver.steer ? await body.driver.steer(body.ref, String(m.text)) : null;
        send({ n, ok: true, value });
        if (m.op === 'cleanup') end(String(m.run));
      } catch (error) { send({ n, ok: false, reason: errorText(error) }); }
    };
    /** The batch that owned these goals is gone: stop and clean them, exactly as when a batch process ends. */
    const abandon = async (run: string): Promise<void> => {
      const body = runs.get(run);
      if (!body) return;
      try { await body.driver.stop(body.ref, 'batch gone'); } catch { /* already ended */ }
      try { await body.driver.cleanup?.(body.ref, body.policy); } finally { end(run); }
    };
    socket.on('error', () => undefined);
    socket.on('close', () => { gone = true; for (const run of [...runs.keys()]) void abandon(run).catch(() => undefined); });
  });
  if (await probeResidence(input.path)) throw new Error(RESIDENCE_OPEN);
  rmSync(input.path, { force: true });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(input.path, () => resolve()); });
  chmodSync(input.path, 0o600); // runs carry their batch's environment
  return {
    path: input.path, active: () => active, served: () => served, empty,
    drain() {
      if (draining) return;
      draining = true;
      server.close(); // frees the path now; open connections keep their goals
      rmSync(input.path, { force: true });
      if (active === 0) settle();
    },
  };
}

/** Is a residence answering on this path? A dead process leaves the file but refuses the connection. */
export function probeResidence(path: string): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection(path);
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

interface Held { send: (op: string, extra?: Wire) => Promise<unknown>; receipt: ResidenceReceipt; spawned: FleetDriverSpawned }

/**
 * The batch's side: a fleet driver with the subagent id whose bodies live in the host's residence. No residence, or a full one → the
 * batch's own body, as before. A refusal (wrong universe, brain that does not answer) stays a refusal — it never falls back.
 */
export function createResidenceClientDriver(input: {
  readonly path: string; readonly ensure: () => Promise<boolean>; readonly own: FleetDriver;
  readonly identity: Pick<ResidenceRun, 'universe' | 'stateRoot'>; readonly env: () => Readonly<Record<string, string>>; readonly codexAccount?: string;
  /** Save what the lost body left on disk and word the goal for the next one · `bury` removes the lost body's folder once the next has the work. */
  readonly rescue: (input: FleetSpawnInput, ref: string, policy?: WorkerFleetPolicy) => { readonly next: FleetSpawnInput; bury(): void };
  readonly maxMoves: number;
}): FleetDriver {
  const held = new Map<string, Held>(), ended = new Map<string, FleetDriverCollect>(), homes = new Map<string, ResidenceReceipt>();
  const moving = new Map<string, Promise<void>>();
  let opening: Promise<boolean> | null = null; // goals of one batch wait for one start
  const ensure = (): Promise<boolean> => opening ??= input.ensure().finally(() => { opening = null; });
  const connect = (spawn: FleetSpawnInput, driverPolicy: FleetDriverPolicy, emit: (event: WorkerOwnEvent) => void, fleetPolicy: WorkerFleetPolicy | undefined,
    lost: () => void): Promise<Held | { busy: string }> => new Promise((resolve, reject) => {
    const socket = createConnection(input.path);
    const run = randomUUID(), waits = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
    let n = 0, started = false, ended = false;
    const send = lines(socket, m => {
      if (m.event) {
        const event = m.event as WorkerOwnEvent;
        if (event.kind === 'result') ended = true; // a finished goal is never run again, even if its residence dies before cleanup
        emit(event); return;
      }
      const wait = waits.get(m.n as number);
      waits.delete(m.n as number);
      if (m.ok) wait?.resolve(m.value); else wait?.reject(Object.assign(new Error(String(m.reason)), { busy: m.busy === true }));
    });
    const call = (op: string, extra: Wire = {}): Promise<unknown> => new Promise((ok, no) => {
      if (socket.destroyed) { no(new Error('residence lost')); return; }
      waits.set(++n, { resolve: ok, reject: no }); send({ op, n, run, ...extra });
    }).finally(() => { if (op === 'cleanup') { ended = true; socket.end(); } });
    socket.on('error', () => undefined);
    socket.once('close', () => {
      const error = new Error('residence lost');
      for (const wait of waits.values()) wait.reject(error);
      waits.clear();
      if (started && !ended) lost(); else if (!started) resolve({ busy: 'residence closed before it answered' });
    });
    const work: ResidenceRun = { run, ...input.identity, input: spawn, driverPolicy, fleetPolicy, env: input.env(), ...(input.codexAccount ? { codexAccount: input.codexAccount } : {}) };
    void call('spawn', { run: work as unknown as string }).then(value => {
      started = true;
      const got = value as { spawned: FleetDriverSpawned; receipt: ResidenceReceipt };
      resolve({ send: call, ...got });
    }, (error: Error & { busy?: boolean }) => {
      ended = true; socket.end();
      if (error.busy || error.message === 'residence lost') resolve({ busy: error.message }); else reject(error);
    });
  });

  return {
    ...input.own, id: 'subagent',
    residence: ref => homes.get(ref) ?? null,
    async spawn(spawn, driverPolicy, emit, fleetPolicy, onPid) {
      let ref = '';
      const place = async (goal: FleetSpawnInput, attempt: number): Promise<Held | { busy: string }> => {
        if (!await ensure()) return { busy: 'no residence' };
        return connect(goal, driverPolicy, emit, fleetPolicy, () => { move(attempt); });
      };
      const move = (attempt: number): void => {
        const old = held.get(ref)!;
        moving.set(ref, (async () => {
          if (attempt >= input.maxMoves) throw new Error(`moved ${attempt} times`);
          emit({ kind: 'output', stream: 'stderr', text: `residence ${old.receipt.id} lost; moving the goal\n` });
          const saved = input.rescue(spawn, old.spawned.ref, fleetPolicy);
          const next = await place(saved.next, attempt + 1);
          if ('busy' in next) throw new Error(next.busy);
          saved.bury();
          held.set(ref, next); homes.set(ref, next.receipt);
        })().catch((error: unknown) => { emit({ kind: 'result', ok: false, summary: `residence lost: ${errorText(error)}` }); }).finally(() => { moving.delete(ref); }));
      };
      const first = await place(spawn, 0);
      if ('busy' in first) return input.own.spawn(spawn, driverPolicy, emit, fleetPolicy, onPid);
      ref = first.spawned.ref;
      held.set(ref, first); homes.set(ref, first.receipt);
      return first.spawned; // no pid: stopping one goal by pid would end every neighbour
    },
    async collect(ref, policy, state) {
      const last = ended.get(ref);
      if (last) return last; // the batch looks every 2 s; the goal left its residence sooner
      if (!held.has(ref)) return input.own.collect(ref, policy, state);
      if (moving.has(ref)) return {};
      try { return (await held.get(ref)!.send('collect', { state })) as FleetDriverCollect; }
      catch (error) { if (errorText(error) === 'residence lost') return {}; throw error; }
    },
    async stop(ref, reason) { await moving.get(ref); return held.has(ref) ? String(await held.get(ref)!.send('stop', { text: reason })) : input.own.stop(ref, reason); },
    async steer(ref, text) { await moving.get(ref); return held.has(ref) ? String(await held.get(ref)!.send('steer', { text })) : input.own.steer!(ref, text); },
    async cleanup(ref, policy) {
      if (!held.has(ref)) return input.own.cleanup!(ref, policy);
      const { report, last } = (await held.get(ref)!.send('cleanup')) as { report: Awaited<ReturnType<NonNullable<FleetDriver['cleanup']>>>; last: FleetDriverCollect };
      ended.set(ref, last); held.delete(ref);
      return report;
    },
  };
}
