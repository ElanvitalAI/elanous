// Shipped fleet union command, with only the remote bodies, git and landing train simulated.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainCliRun } from '../supervisors/union-pattern-teammates.js';
import { captainEntry } from './union-captain-entry.js';
import { handleGraphRunFeed } from '../../../nexus/api/graph-run-feed.js';
// UNION-RUN-GOES-THROUGH-THE-WEAVE — a union started with the shipped entry leaves the weave record its stage is drawn from.
// The door is `eln fleet union run` (registerFleetUnion). Only the event and the outside world are made up:
// git, the member bodies, the clock, the PR and the landing. The runner, its brains, hosts, leases and landing rules are the real ones.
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

const earlierScenarios: readonly SimWorldScenario[] = [{
  id: 'UNION-RUN-GOES-THROUGH-THE-WEAVE', title: 'A shipped union run appears on the weave stage',
  async run(ctx) {
    const policy = elanStagePolicy(workCanvasPolicy());
    const root = join(ctx.universeRoot, 'failed-member'); mkdirSync(root, { recursive: true });
    const run = await captainCliRun(root, 'review');
    const dir = join(root, 'graph-runs', 'union-teammates');
    let files: string[];
    try { files = readdirSync(dir).filter(name => name.endsWith('.json')); }
    catch (error) { return simWorldFailure(`C1 expected one weave run, observed error ${String(error)}`); }
    if (files.length !== 1) return simWorldFailure(`C1 expected one weave run, observed ${files.length}`);
    const runId = files[0]!.slice(0, -5);
    const response = handleGraphRunFeed('GET', `/v1/graphs/union-teammates/run-feed/${runId}`, { root });
    if (!response || response.status !== 200) return simWorldFailure(`C1 expected feed HTTP 200, observed ${response?.status ?? 'no response'}`);
    const feed = await response.json() as { ledger: Parameters<typeof overlayLedgerFromFeed>[0] };
    const stage = overlayLedgerFromFeed(feed.ledger, {}, policy).organs?.run;
    const actual = Object.fromEntries(Object.entries(stage?.tiles ?? {}).map(([id, tile]) => [id, tile.status]));
    const expected = { 'stage-failure:captain': 'failed', 'team:research-1': 'done', 'team:research-2': 'done', 'team:make-1': 'done', 'team:make-2': 'done', 'team:verify-1': 'done', 'team:review-2': 'failed' };
    for (const [id, status] of Object.entries(expected)) if (actual[id] !== status)
      return simWorldFailure(`C1 expected ${id}=${status}, observed ${String(actual[id])}; all=${JSON.stringify(actual)}`);
    if (Object.keys(actual).length !== 7 || run.result.ok || run.starts !== 6)
      return simWorldFailure(`C2 expected 7 tiles, failed captain run and 6 member launches, observed ${JSON.stringify({ actual, result: run.result, starts: run.starts })}`);
    const captainRoot = join(ctx.universeRoot, 'captain-entry'); mkdirSync(captainRoot, { recursive: true });
    const captain = await captainEntry(captainRoot);
    if (captain.starts !== 3 || captain.result?.done !== 2 || captain.result?.stuck !== 1)
      return simWorldFailure(`U1 expected 3 launches, 2 done and 1 stuck, observed ${JSON.stringify(captain)}`);
    const captainDir = join(captainRoot, 'graph-runs', 'union-teammates');
    let captainFiles: string[];
    try { captainFiles = readdirSync(captainDir).filter(name => name.endsWith('.json')); }
    catch (error) { return simWorldFailure(`C2 expected one captain weave run, observed ${String(error)}`); }
    if (captainFiles.length !== 1) return simWorldFailure(`C2 expected one captain weave run, observed ${captainFiles.length}`);
    const captainFeed = handleGraphRunFeed('GET', `/v1/graphs/union-teammates/run-feed/${captainFiles[0]!.slice(0, -5)}`, { root: captainRoot });
    if (!captainFeed || captainFeed.status !== 200) return simWorldFailure(`C2 expected feed HTTP 200, observed ${captainFeed?.status ?? 'no response'}`);
    const captainLedger = await captainFeed.json() as { ledger: Parameters<typeof overlayLedgerFromFeed>[0] };
    const captainStage = overlayLedgerFromFeed(captainLedger.ledger, {}, policy).organs?.run;
    const captainActual = Object.fromEntries(Object.entries(captainStage?.tiles ?? {}).map(([id, tile]) => [id, tile.status]));
    const captainExpected = { 'synthetic:captain': 'failed', '0a33796052e1cdb311d6be1a4fd72bb901a3b4d5fcc9c6d2480892549021bc1f': 'done', '892066d3077b0c7d423e15a956e2e49b0ae07e62b42e0b81ed7accc3db318f43': 'failed', 'f18b021c263197f716b2183cc08c116c065989190e97ac38a513c624160b6eff': 'done' };
    for (const [id, status] of Object.entries(captainExpected)) if (captainActual[id] !== status)
      return simWorldFailure(`C2 expected ${id}=${status}, observed ${String(captainActual[id])}; all=${JSON.stringify(captainActual)} result=${JSON.stringify(captain.result)}`);
    if (Object.keys(captainActual).length !== 4 || captain.starts !== 3)
      return simWorldFailure(`C2 expected four captain tiles and three launches, observed ${JSON.stringify({ captainActual, starts: captain.starts })}`);
    const brokenCaptainRoot = join(ctx.universeRoot, 'captain-broken'); mkdirSync(brokenCaptainRoot, { recursive: true });
    writeFileSync(join(brokenCaptainRoot, 'graph-runs'), 'not a directory');
    const brokenCaptain = await captainEntry(brokenCaptainRoot);
    const captainWarning = (brokenCaptain.result as { stageWarning?: string } | undefined)?.stageWarning;
    if (brokenCaptain.starts !== 3 || brokenCaptain.result?.done !== captain.result?.done || brokenCaptain.result?.stuck !== captain.result?.stuck || brokenCaptain.prints !== 1 || (JSON.stringify(brokenCaptain.result).match(/Stage recording failed:/g) ?? []).length !== 1 || !captainWarning?.startsWith('Stage recording failed: Error:'))
      return simWorldFailure(`E1 expected the same captain outcomes, three launches and one warning; observed ${JSON.stringify(brokenCaptain)}`);
    const old = foldStage([{ seq: 1, organ: 'old', gen: 1, type: 'organ.formed', depts: { captain: { elan: 'old-cap' } } }], policy);
    if (old.organ !== 'old' || old.captain !== 'old-cap') return simWorldFailure(`E2 expected old/old-cap, observed ${old.organ}/${old.captain}`);
    // An existing graph run and its pre-existing stage events, not a record produced by this run.
    const oldRoot = join(ctx.universeRoot, 'old-organ'), oldGraph = 'old-graph', oldNode = 'legacy', runNode = 'run';
    const oldDir = join(oldRoot, 'graph-runs', oldGraph); mkdirSync(oldDir, { recursive: true });
    writeFileSync(join(oldDir, 'old-run.json'), JSON.stringify({ graphId: oldGraph, runId: 'old-run', status: 'done', path: [runNode, oldNode], nodes: [{ nodeId: oldNode, output: JSON.stringify({ evidence: { organ: 'kd-event-prep', generation: 2 } }) }], executed: 1 }));
    const oldEvents = [
      { type: 'organ.formed', depts: { captain: { elan: 'old-cap' } } },
      { type: 'member.joined', member: { id: 'old-member', name: 'Old member' } },
      { type: 'node.started', elan: 'old-member', node: 'work' },
      { type: 'node.done', elan: 'old-member', node: 'work' },
    ];
    writeFileSync(join(oldDir, 'old-run.events.jsonl'), oldEvents.map((data, i) => JSON.stringify({ graphId: oldGraph, runId: 'old-run', type: 'stage.event', eventId: `old-${i + 1}`, sequence: i + 1, emittedAt: '2020-01-01T00:00:00.000Z', source: { kind: 'node', nodeId: runNode }, data })).join('\n') + '\n');
    const oldFeed = handleGraphRunFeed('GET', '/v1/graphs/old-graph/run-feed/old-run', { root: oldRoot });
    if (!oldFeed || oldFeed.status !== 200) return simWorldFailure(`E2 expected old persisted run HTTP 200, observed ${oldFeed?.status ?? 'no response'}`);
    const oldLedger = await oldFeed.json() as { ledger: Parameters<typeof overlayLedgerFromFeed>[0] };
    const oldLines = readFileSync(join(process.cwd(), 'test/fixtures/organ-events/kd-real4.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
    const oldOverlay = overlayLedgerFromFeed(oldLedger.ledger, { legacy: oldLines }, policy);
    const oldStage = oldOverlay.organs?.run, legacyStage = oldOverlay.organs?.legacy;
    if (oldStage?.captain !== 'old-cap' || oldStage?.tiles?.['old-member']?.status !== 'done' || legacyStage?.organ !== 'kd-event-prep' || legacyStage?.gen !== 2 || legacyStage?.captain !== 'elan-captain')
      return simWorldFailure(`E2 expected old-cap and old-member=done plus kd-event-prep gen 2 captain elan-captain, observed ${JSON.stringify({ oldStage, legacyStage })}`);
    const broken = join(ctx.universeRoot, 'broken'); mkdirSync(broken, { recursive: true }); writeFileSync(join(broken, 'graph-runs'), 'not a directory');
    const noRecord = await captainCliRun(broken);
    const warning = (noRecord.result as { stageWarning?: string }).stageWarning;
    if (!noRecord.result.ok || noRecord.starts !== 6 || noRecord.prs !== 1 || !warning?.startsWith('Stage recording failed: Error:'))
      return simWorldFailure(`E1 expected success, 6 launches, 1 PR and one recording warning, observed ${JSON.stringify(noRecord)}`);
    ctx.recorder.event('union-stage', { runId, actual, failure: run.result.ok, warning });
    return { ok: true };
  },
}];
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
  return { verdict: 'done' as const, reason: '',
    artifacts: role === 'make' ? ([] as const) : [{
      apiVersion: 'elanous/elan-artifact@1' as const, id: `report.${role}.${world.serial}`, kind: 'doc' as const,
      title: `${role} report`, path: `reports/${role}.${world.serial}.artifact.json`,
      producedBy: { elan: 'sim-child', template: 'union-report', role }, version: 1,
      facts: { result: 'validated', head: sha, base },
    }],
    pid: world.serial,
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
    writeFileSync(world.blockRecord, 'not a directory');
  }
  let printed: Record<string, unknown> | undefined;
  const fleet = new Command('fleet');
  const execute: typeof liveUnionImplementation = (root, name, goal, repo, options: UnionOptions = {}) =>
    liveUnionImplementation(root, name, goal, repo, options,
      () => ({ policy: { ...unionImplPolicy(), live_enabled: true }, hosts: [...HOSTS] }),
      { share: () => 100, ports: landing(world), runnerPorts: outside(world), branch: `union-${cell}` });
  registerFleetUnion(fleet, { root: () => world.root, execute, print: value => { printed = value as Record<string, unknown>; } });
  const previousExitCode = process.exitCode;
  try { await fleet.parseAsync(['union', 'run', '--cell', cell, '--slices', slices, '--land'], { from: 'user' }); }
  finally { process.exitCode = previousExitCode ?? 0; }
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
    const previousExitCode = process.exitCode;
    let earlier: Awaited<ReturnType<SimWorldScenario['run']>>;
    try { earlier = await earlierScenarios[0]!.run(ctx); }
    finally { process.exitCode = previousExitCode ?? 0; }
    if (!earlier.ok) return earlier;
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
      'union-cell:captain': 'done', 'member-0': 'done', 'member-1': 'done', 'member-2': 'done', 'member-3': 'done', 'member-4': 'done',
    };
    // The captain belongs to the union cell, not to the separate graph-run UUID.
    const drawingFailure = (() => {
      const stage = { runId: 'union-cell' };
    const drawnFail = expectEqual('C1 stage draws every member with its real end',
      { captain: `${stage!.runId}:captain`, status: 'done', tiles: expectedTiles },
      { captain: picture.runs[0]!.captain, status: picture.runs[0]!.status, tiles });
      return drawnFail;
    })();
    if (drawingFailure) return drawingFailure;
    // The failed attempt is in the record, and the member's real end is the later pass.
    const events = readGraphRunEvents(graphRunEventLedgerPath(root, weaveRuns(root).find(run => run.runId === stage!.runId)!.graphId, stage!.runId))
      .filter(event => event.data?.type === 'node.failed' || event.data?.type === 'node.done').map(event => `${event.data?.elan}:${event.data?.type}`).sort();
    const ends = expectEqual('U1 a failed member keeps its failed event and ends done',
      ['member-0:node.done', 'member-1:node.done', 'member-1:node.failed', 'member-2:node.done', 'member-3:node.done', 'member-4:node.done', 'union-cell:captain:node.done'].sort(), events);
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
      { runs: 1, ok: false, captain: fleetStage ? 'captain-fleet:captain' : null, status: 'failed',
        tiles: fleetStage ? { 'captain-fleet:captain': 'failed', 'member-0': 'done', 'member-1': 'done', 'member-2': 'done', 'member-3': 'done', 'member-4': 'failed' } : {} },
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
    const blockedRuns = readdirSync(blockedRoot, { withFileTypes: true }).some(entry => entry.name === 'graph-runs' && entry.isFile()) ? 0 : weaveRuns(blockedRoot).length;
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
