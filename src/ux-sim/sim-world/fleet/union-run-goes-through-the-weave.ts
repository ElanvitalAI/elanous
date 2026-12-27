// UNION-RUN-GOES-THROUGH-THE-WEAVE — a union started with the shipped entry leaves the weave record its stage is drawn from.
// The door is `eln fleet union run` (registerFleetUnion). Only the event and the outside world are made up:
// git, the member bodies, the clock, the PR and the landing. The runner, its brains, hosts, leases and landing rules are the real ones.
import { writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerFleetUnion } from '../../../cli/fleet-union-cli.js';
import { liveUnionImplementation, type UnionOptions } from '../../../kit/elan-organ/union-impl-live.js';
import { unionImplPolicy, type UnionImplPorts } from '../../../kit/elan-organ/union-impl.js';
import type { ElanBrain } from '../../../kit/elan-organ/brain.js';
import { findGraphRuns, type GraphRunState } from '../../../graph-runner/runner.js';
import { readGraphRunEvents, graphRunEventLedgerPath } from '../../../graph-runner/graph-run-event-ledger.js';
import { graphRunFeedLedger } from '../../../nexus/api/graph-run-feed.js';
import { overlayLedgerFromFeed } from '../../../../apps/pwa/src/components/workflows/run-feed.js';
import { elanStagePolicy } from '../../../work-canvas/elan-stage-policy.js';
import { workCanvasPolicy } from '../../../work-canvas/work-policy.js';
import { foldStage } from '../../../work-canvas/elan-stage.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ROLES = ['research', 'make', 'make', 'verify', 'review'] as const;
const BASE = 'a'.repeat(40);
const PR_URL = 'https://example.invalid/pull/42';
const HOSTS = ['sim-east', 'sim-west', 'sim-north'];
const BRAIN = 'sim-brain';
const BODIES = ['sim-maker', 'sim-reviewer'];

interface World {
  readonly root: string;
  head: string;
  serial: number;
  readonly deliveries: Map<string, string>;
  /** Member ids whose first attempt ends failed. */
  readonly fail: Set<string>;
  /** When set, the weave record's directory cannot be written. */
  blockRecord?: string;
}

function memberEnd(world: World, role: string, failed: boolean, brain = `${BRAIN}-0`, base = BASE) {
  const sha = (++world.serial).toString(16).padStart(40, '0');
  world.deliveries.set(`refs/heads/member-${world.serial}`, sha);
  if (failed) return { verdict: 'failed' as const, reason: 'synthetic member failed', artifacts: [] as const, code: undefined };
  return { verdict: 'done' as const, reason: '', artifacts: [] as const, pid: world.serial,
    bodyKind: BODIES[role === 'review' ? 1 : 0], memberBody: role === 'review' ? 'review-body' : 'make-body',
    selectedBrain: brain, gbHours: 1, minutes: 1, billing: 'subscription' as const,
    code: { kind: 'CODE' as const, branch: `member-${world.serial}`, base, head: sha, files: ['change.ts'],
      tests: { head: sha, command: 'bun test change.test.ts', exitCode: 0, receipt: 'PASS' } } };
}

/** The outside world: git, bodies, clock, PR and landing. Everything else is the shipped runner. */
function outside(world: World): Omit<UnionImplPorts, 'accept'> {
  const git = (args: readonly string[]) => {
    if (args[0] === 'rev-parse') return world.head;
    if (args[0] === 'ls-remote') return `${world.deliveries.get(args.at(-1)!) ?? ''}\t${args.at(-1)}`;
    if (args[0] === 'rev-list') return '1';
    if (args[0] === 'diff') return 'change.ts\0';
    if (args[0] === 'merge') world.head = String(args.at(-1));
    return '';
  };
  const seen = new Map<string, number>();
  return {
    git, hosts: () => HOSTS, clock: { now: () => 1_000, wait: async () => {} },
    decompose: async () => ROLES.map((role, i) => ({ id: `member-${i}`, role, goal: `${role} ${i}` })),
    brain: (_role, _index, level = 0) => ({ family: BODIES[Math.min(level, BODIES.length - 1)]!, model: `${BRAIN}-${level}`, route: BRAIN } as ElanBrain),
    door: { async open(need, _brain, launch) { const handle = await launch(); return 'refused' in handle ? handle : { body: handle.elan, host: handle.host, handle }; }, release() {} },
    start: async request => {
      const unit = request.units?.[0];
      const id = unit?.id ?? 'unknown';
      const nth = seen.get(id) ?? 0; seen.set(id, nth + 1);
      const failed = nth === 0 && world.fail.has(id);
      const end = memberEnd(world, unit?.role ?? 'make', failed, request.brain?.model, unit?.base);
      if (end.verdict === 'done' && request.lane) world.deliveries.set(`refs/heads/${request.lane}`, end.code.head);
      // The runner names the hosts this member may not use. The first one left is where it runs.
      const avoid = new Set(unit?.avoidHosts ?? []);
      const host = HOSTS.find(one => !avoid.has(one)) ?? HOSTS[0]!;
      return { elan: 'capsule', host, branch: request.lane ?? undefined, base: BASE, done: Promise.resolve(end) };
    },
    pr: async () => 42,
    autopsy: async () => 'retry',
  };
}

function landing(world: World) {
  let landed = false;
  return {
    now: () => 1, wait: async () => {},
    view: async () => ({ number: 42, headRefOid: world.head, url: PR_URL, state: landed ? 'MERGED' : 'OPEN', mergeCommit: landed ? { oid: world.head } : null }),
    cheap: async () => ({ verdict: 'green' as const, detail: 'synthetic cheap-check receipt' }),
    land: async () => { landed = true; return { landed: [{ pr: 42, head: world.head, mergeSha: world.head }] }; },
  };
}

/** The shipped `eln fleet union run` entry. `execute` is the live implementation with only the outside world replaced. */
async function shippedRun(world: World, cell: string): Promise<Record<string, unknown>> {
  mkdirSync(world.root, { recursive: true });
  const slices = join(world.root, `${cell}.slices.json`);
  writeFileSync(slices, JSON.stringify(ROLES.map((role, i) => ({ id: `member-${i}`, role, goal: `${role} ${i}` }))));
  if (world.blockRecord) {
    mkdirSync(world.blockRecord, { recursive: true });
    chmodSync(world.blockRecord, 0o500);
  }
  let printed: Record<string, unknown> | undefined;
  const fleet = new Command('fleet');
  const execute: typeof liveUnionImplementation = (root, name, goal, repo, options: UnionOptions = {}) =>
    liveUnionImplementation(root, name, goal, repo, options,
      () => ({ policy: { ...unionImplPolicy(), live_enabled: true }, hosts: [...HOSTS] }),
      { share: () => 100, ports: landing(world), runnerPorts: outside(world), branch: `union-${cell}` });
  registerFleetUnion(fleet, { root: () => world.root, execute, print: value => { printed = value as Record<string, unknown>; } });
  await fleet.parseAsync(['union', 'run', '--cell', cell, '--slices', slices, '--land'], { from: 'user' });
  if (!printed) throw new Error('the shipped entry printed nothing');
  return printed;
}

interface Drawn { readonly runId: string; readonly status: string; readonly captain: string | null; readonly order: readonly string[]; readonly tiles: Record<string, { status?: string } | undefined> }

/** Every weave record this root holds. The scene names no graph: it reads whatever the shipped entry wrote. */
function weaveRuns(root: string): GraphRunState[] {
  return findGraphRuns({}, root).runs;
}

/** What the stage draws from the one weave record of this cell, the same way the stage page does. */
function drawn(root: string, cell: string): { readonly runs: Drawn[]; readonly lines: number } {
  const policy = elanStagePolicy(workCanvasPolicy());
  const mine = weaveRuns(root).filter(run => {
    const events = readGraphRunEvents(graphRunEventLedgerPath(root, run.graphId, run.runId));
    return graphRunFeedLedger(run, events).stageLines.run?.some(line => line.title === cell);
  });
  return { lines: mine.length, runs: mine.map(run => {
    const events = readGraphRunEvents(graphRunEventLedgerPath(root, run.graphId, run.runId));
    const stage = overlayLedgerFromFeed(graphRunFeedLedger(run, events), {}, policy).organs?.run;
    return { runId: run.runId, status: run.status, captain: stage?.captain ?? null, order: stage?.order ?? [], tiles: stage?.tiles ?? {} };
  }) };
}

const expectEqual = (label: string, expected: unknown, observed: unknown) =>
  JSON.stringify(expected) === JSON.stringify(observed) ? null
    : simWorldFailure(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'UNION-RUN-GOES-THROUGH-THE-WEAVE',
  title: 'A union started with the shipped entry leaves the weave record its stage is drawn from',
  async run(ctx) {
    const root = ctx.universeRoot;
    // C1 + U1 — three members of a five-role union; one member fails its first attempt and a later one passes.
    const union = newWorld(root);
    union.fail.add('member-1');
    const printed = await shippedRun(union, 'union-cell');
    const picture = drawn(root, 'union-cell');
    const stage = picture.runs[0];
    const tiles = stage ? Object.fromEntries(stage.order.map(id => [id, stage.tiles[id]?.status ?? null])) : {};
    ctx.recorder.event('union.weave', { ok: printed.ok, runs: picture.lines, status: stage?.status, tiles, failure: printed.failure ?? null });
    const memberFail = expectEqual('C1 one weave run record', { runs: 1, ok: true, weaveRecord: null },
      { runs: picture.lines, ok: printed.ok, weaveRecord: printed.weaveRecord ?? null });
    if (memberFail) return memberFail;
    const expectedTiles = {
      [`${stage!.runId}:captain`]: 'done', 'member-0': 'done', 'member-1': 'done', 'member-2': 'done', 'member-3': 'done', 'member-4': 'done',
    };
    const drawnFail = expectEqual('C1 stage draws every member with its real end',
      { captain: `${stage!.runId}:captain`, status: 'done', tiles: expectedTiles },
      { captain: stage!.captain, status: stage!.status, tiles });
    if (drawnFail) return drawnFail;
    // The failed attempt is in the record, and the member's real end is the later pass.
    const events = readGraphRunEvents(graphRunEventLedgerPath(root, weaveRuns(root).find(run => run.runId === stage!.runId)!.graphId, stage!.runId))
      .filter(event => event.data?.type === 'node.failed' || event.data?.type === 'node.done').map(event => `${event.data?.elan}:${event.data?.type}`).sort();
    const ends = expectEqual('U1 a failed member keeps its failed event and ends done',
      ['member-0:node.done', 'member-1:node.done', 'member-1:node.failed', 'member-2:node.done', 'member-3:node.done', 'member-4:node.done', `${stage!.runId}:captain:node.done`].sort(), events);
    if (ends) return ends;

    // C2 — a captain fleet through the same shipped entry: captain, members, started, done and failed.
    const fleet = newWorld(root);
    fleet.fail.add('member-4');
    const fleetPrinted = await shippedRun(fleet, 'captain-fleet');
    const fleetPicture = drawn(root, 'captain-fleet');
    const fleetStage = fleetPicture.runs[0];
    const fleetTiles = fleetStage ? Object.fromEntries(fleetStage.order.map(id => [id, fleetStage.tiles[id]?.status ?? null])) : {};
    ctx.recorder.event('captain.weave', { ok: fleetPrinted.ok, runs: fleetPicture.lines, tiles: fleetTiles });
    const fleetFail = expectEqual('C2 captain fleet drawn from its record',
      { runs: 1, ok: false, captain: fleetStage ? `${fleetStage.runId}:captain` : null, status: 'failed',
        tiles: fleetStage ? { [`${fleetStage.runId}:captain`]: 'failed', 'member-0': 'done', 'member-1': 'done', 'member-2': 'done', 'member-3': 'done', 'member-4': 'failed' } : {} },
      { runs: fleetPicture.lines, ok: fleetPrinted.ok, captain: fleetStage?.captain ?? null, status: fleetStage?.status ?? null, tiles: fleetTiles });
    if (fleetFail) return fleetFail;
    const fleetEvents = readGraphRunEvents(graphRunEventLedgerPath(root, weaveRuns(root).find(run => run.runId === fleetStage!.runId)!.graphId, fleetStage!.runId)).map(event => String(event.data?.type));
    const fleetKinds = expectEqual('C2 the record has started, done and failed',
      { started: true, done: true, failed: true },
      { started: fleetEvents.includes('node.started'), done: fleetEvents.includes('node.done'), failed: fleetEvents.includes('node.failed') });
    if (fleetKinds) return fleetKinds;

    // E1 — the record cannot be written: the union ends as without it and the reason is said once.
    const blockedRoot = join(root, 'unwritable');
    const blocked = newWorld(blockedRoot);
    blocked.blockRecord = join(blockedRoot, 'graph-runs');
    const blockedPrinted = await shippedRun(blocked, 'unwritable');
    const said = String(blockedPrinted.weaveRecord ?? '');
    const blockedRuns = weaveRuns(blockedRoot).length;
    ctx.recorder.event('record.unwritable', { ok: blockedPrinted.ok, said, blockedRuns });
    const unwritable = expectEqual('E1 an unwritable record is said once and the union still ends',
      { ok: true, runs: 0, saidOnce: true, namesTheRecord: true },
      { ok: blockedPrinted.ok, runs: blockedRuns, saidOnce: said.split('Weave record unwritten').length === 2, namesTheRecord: said.includes('EACCES') || said.includes('permission') });
    if (unwritable) return unwritable;

    // E2 — a run of an old organ still opens on the stage: its own ledger, untouched by the new record.
    const policy = elanStagePolicy(workCanvasPolicy());
    const oldLines = [{ seq: 10, organ: 'old', gen: 1, type: 'organ.formed', depts: { captain: { elan: 'old-cap' } } },
      { seq: 11, organ: 'old', gen: 1, type: 'member.joined', member: { id: 'old-cap', role: 'captain' } },
      { seq: 12, organ: 'old', gen: 1, type: 'node.done', elan: 'old-cap', node: 'coordinate' }];
    const oldStage = foldStage(oldLines, policy);
    const oldOpen = expectEqual('E2 an old organ run still opens on the stage',
      { organ: 'old', captain: 'old-cap', status: 'done' },
      { organ: oldStage.organ, captain: oldStage.captain, status: oldStage.tiles['old-cap']?.status ?? null });
    if (oldOpen) return oldOpen;
    // The two new runs stay one record each and do not replace the old organ.
    const still = expectEqual('E2 the new records do not replace the old organ',
      { unionRuns: 1, fleetRuns: 1, oldOrgan: 'old' },
      { unionRuns: drawn(root, 'union-cell').lines, fleetRuns: drawn(root, 'captain-fleet').lines, oldOrgan: oldStage.organ });
    if (still) return still;
    return { ok: true };
  },
}];

function newWorld(root: string): World {
  return { root, head: BASE, serial: 0, deliveries: new Map(), fail: new Set() };
}
