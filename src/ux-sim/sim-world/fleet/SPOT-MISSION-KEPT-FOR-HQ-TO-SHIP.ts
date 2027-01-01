// SPOT-MISSION-KEPT-FOR-HQ-TO-SHIP (OP 12-31). A mission on a spot may not ship by itself: the relay's door `/ship-mission` is closed to a
// spot's key, and the mission says so with its last line («HQ shipment refused … branch … kept on <server> … spot-scope head=…»). When
// its batch is harvested the conductor reads that line and ships the branch itself. When the mission ran to its end inside the launch,
// the same line came back as a failed launch: the goal was placed again, the server counted as tried, and the finished commit stayed on
// the spot. In 48 hours to 31 December: batches fc-202612290540-127053, fc-202612290719-127222, fc-202612290903-127426,
// fc-202612300737-110696, fc-202612301408-111918, fc-202612301700-112726, and two asked goals ended «failed» for it.
// Real: the conductor's placement, its ledger and events, and its ship round. Synthetic: the server's answers (the launch, the fetch).
//   C1 · a launch that answers with the refused-shipment line puts the goal on HQ's shipping road with the server and the kept branch;
//        the server is not counted as tried, and HQ ships it;
//   C2 · while the kept commit waits to be shipped the goal is not placed again;
//   E1 · HQ cannot fetch the kept commit (the server is gone): each failed try is said, and only after the last one the goal is placed
//        again, with the reason;
//   U1 · a launch that failed for another reason is placed again as before.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { accountPinFor, buildShipInput, liveShipToHq, loadFleetConductorPolicy, nodePlace, readLedger, takeShipTicketsFromLedger, type ConductorDeps, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionBrainFor, type MissionBodies } from '../../../kit/fleet-conductor/mission-brain.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import type { MissionLaunch } from '../../../kit/fleet-conductor/mission-door.js';
import { liveRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { BACKENDS, makeDoor } from '../supervisors/FAILED-GOAL-NEXT-BRAIN.js';
import type { SimWorldScenario } from '../types.js';

/** the server of this scene: named in its pack, as a worker (the refused line is what makes it «kept», not the server's name) */
const HOST = (Bun.YAML.parse(readFileSync(new URL('../../worlds/packs/fleet/SPOT-MISSION-KEPT-FOR-HQ-TO-SHIP.yaml', import.meta.url), 'utf8')) as { fixture: { host: string } }).fixture.host;
const BRANCH = 'capsule/11111111-2222-4333-8444-555555555555', REPO = '/home/sim/elanous-hq/repo.git', HEAD = 'a'.repeat(40);
const REFUSED = `Error: HQ shipment refused for mission 11111111-2222-4333-8444-555555555555 after 1 attempt(s); branch ${BRANCH} kept on ${HOST} in ${REPO}: spot-scope head=${HEAD}`;
const MINUTE = 60_000; // not-policy: unit conversion

type Ship = ReturnType<NonNullable<ConductorPorts['shipToHq']>>;

// Real HQ publisher with local, disposable Git repositories and a fake GitHub boundary.
function publisher(root: string, unread = false) {
  const worker = join(root, 'worker'), remote = join(root, 'remote.git'), hq = join(root, 'hq');
  mkdirSync(worker, { recursive: true });
  mkdirSync(hq, { recursive: true });
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' } });
    assert.equal(r.status, 0, `fixture git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(worker, 'init', '-q', '-b', 'main');
  writeFileSync(join(worker, 'base.txt'), 'base\n');
  git(worker, 'add', 'base.txt');
  git(worker, 'commit', '-qm', 'base');
  git(root, 'clone', '-q', '--bare', worker, remote);
  git(worker, 'checkout', '-qb', BRANCH);
  writeFileSync(join(worker, 'work.txt'), 'finished\n');
  git(worker, 'add', 'work.txt');
  git(worker, 'commit', '-qm', 'work');
  git(hq, 'init', '-q');
  git(hq, 'remote', 'add', 'origin', remote);
  const ssh = join(root, 'ssh');
  writeFileSync(ssh, `#!/bin/sh\nexec git-upload-pack '${worker}'\n`, { mode: 0o700 });
  const policy = loadFleetConductorPolicy();
  const local = { ...policy, ship: { ...policy.ship, gitSsh: ssh, remote: 'origin', base: 'main' } };
  const calls: string[][] = [];
  const gh: typeof import('../../../git-fs/gh-cli.js').runGhCliWithResult = args => {
    calls.push(args);
    const fail = unread && args[0] === 'pr' && args[1] === 'list';
    const text = args[0] === 'pr' && args[1] === 'create' ? 'https://example.invalid/project/pull/4242\n' : '[]';
    return { ok: !fail, exitCode: fail ? 1 : 0, stdout: Buffer.from(fail ? '' : text), stderr: Buffer.from(fail ? 'verification read failed' : ''), maybeTruncated: false };
  };
  return { calls, head: git(worker, 'rev-parse', 'HEAD'), send: (input: Parameters<NonNullable<ConductorPorts['shipToHq']>>[0]) => liveShipToHq(input, local, hq, gh) };
}
async function conductor(root: string, goalId: string, launchSays: string, shipSays: (input: Parameters<NonNullable<ConductorPorts['shipToHq']>>[0]) => Ship) {
  const policy = loadFleetConductorPolicy(), start = new Date('2026-12-22T01:30:00Z'), dir = join(root, 'fleet', 'conductor');
  mkdirSync(dir, { recursive: true });
  const door = makeDoor(root, start.getTime(), Date.parse('2026-12-26T21:58:00Z'));
  const goal: GoalRow = { id: goalId, title: goalId, version: 'sim', kind: 'implement', world: 'ops', priority: 'P0', route: 'goal', done: '', why: '', status: 'verified', attempts: 0, at: start.toISOString(), triedHosts: [], goal: 'Edit.' };
  // earlier work of the fleet stands in the ledger, so one goal is not read as an outage of everything
  const batches = { history: { id: 'history', state: 'done', goals: Array.from({ length: 10 }, (_, i) => `past-${i}`) } };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goalId]: goal }, batches, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim-run', paths: { local: { implement: 'mission' }, spot: { implement: 'mission' } }, limited: {} }));
  const launches: string[] = [], fetches: string[] = [], titles: string[] = [];
  const never = (name: string) => () => { throw new Error(`unexpected port ${name}`); };
  const probe: MissionBodies['probe'] = () => null;   // every brain answers on this server
  const ports: ConductorPorts = {
    boards: never('boards'), throughput: never('throughput'), boardList: never('boardList'), boardSet: never('boardSet'), brain: never('brain'), pregateStart: never('pregateStart'), pregatePoll: never('pregatePoll'),
    prView: () => null, prReady: never('prReady'), mail: () => true,
    hosts: () => [HOST], gateway: () => false,
    relaySeats: () => { const { policy: relay, errors } = liveRelayPolicy(root, start); return { errors, policy: { ...relay, order: BACKENDS.map(b => b.id), backends: Object.fromEntries(Object.entries(relay.backends).map(([k, b]) => [k, { ...b, enabled: true, maxSessions: 4 }])) } }; },
    readBatch: () => null,
    shipToHq: input => { fetches.push(`${input.host}:${input.branch}`); titles.push(input.title); return shipSays(input); },
    launch: never('launch'),
    accountPin: (host, spread) => accountPinFor(false, policy.placement.account, provider => ({ verdict: 'credits', provider, account: null, model: 'fixture/fallback', why: 'sim' }), undefined,
      missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe, relay: () => ({ why: 'no relay in sim' }) }, { host, native: true, relay: false, capsule: true, ...(spread?.busy.length ? { avoid: spread.busy } : {}) })),
    missionAvailable: () => ({ door: 'native', why: 'sim' }),
    relayDoor: () => ({ door: 'none', why: 'sim' }),
    missionBrain: (ask, relay) => missionBrainFor(door, { backends: BACKENDS, hqHost: 'hq', probe, relay }, ask),
    readMission: () => ({ status: 'running', id: 'sim-mission' }),
    // the mission ran to its end inside the launch, and this is what came back
    launchMission: (_host, _batch, _text, launch: MissionLaunch) => { launches.push('backend' in launch ? String(launch.backend) : launch.agent); return { ok: false, detail: launchSays }; },
  };
  const at = (minutes: number): ConductorDeps => ({ now: new Date(start.getTime() + minutes * MINUTE), dir, policy: { ...policy, yield: { ...policy.yield, explorationShare: 0, forcedCapsule: false, missionRelay: true } }, ports, runId: 'sim-run' });   // the run the execution paths above are written for
  const events = () => { try { return readFileSync(join(dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as { kind: string; from?: string; cell?: string; tries?: number }); } catch { return []; } };
  return { at, launches, fetches, titles, events, policy, row: () => readLedger(at(0)).goals[goalId]! };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-MISSION-KEPT-FOR-HQ-TO-SHIP',
  title: 'A launch that answers «finished, kept for HQ» goes to HQ\'s shipping road and is not placed again while it waits',
  async run(ctx) {
    // C1 · C2: kept, not placed again, shipped by HQ
    const hq = publisher(join(ctx.universeRoot, 'publisher'));
    const kept = await conductor(join(ctx.universeRoot, 'kept'), 'KEPT-GOAL', REFUSED.replace(HEAD, hq.head), hq.send);
    nodePlace(kept.at(0));
    const row = kept.row();
    assert.deepEqual([row.status, row.ship?.host, row.ship?.branch, row.ship?.repo, row.ship?.keptAtLaunch, row.triedHosts], ['ship', HOST, BRANCH, REPO, true, []], `C1: the goal is on the shipping road · ${JSON.stringify(row).slice(0, 500)}`);
    assert.ok(kept.events().some(e => e.kind === 'ship-found' && e.from === 'refused-shipment-at-launch'), 'C1: the event says where it was found');
    assert.ok(!kept.events().some(e => e.kind === 'launch-failed'), 'C1: it is not recorded as a failed launch');
    const ticket = takeShipTicketsFromLedger(kept.at(1), readLedger(kept.at(1)))[0]!;
    const refused = buildShipInput(kept.at(1), { ...ticket, goalHeading: undefined });
    assert.deepEqual(refused, { ok: false, detail: 'Goal heading is missing; pull request creation refused.' }, 'W2: the uncorrected ticket is refused with the recorded error');
    nodePlace(kept.at(1));
    assert.equal(kept.launches.length, 1, 'C2: the goal is not placed again while its commit waits to be shipped');
    await nodeShipRound(kept.at(2));
    assert.equal(kept.row().pr, 4242, `W2: the recovered shipment records the HQ PR · ${JSON.stringify(kept.row().ship)}`);
    assert.deepEqual([kept.fetches, kept.events().some(e => e.kind === 'hq-shipped')], [[`${HOST}:${BRANCH}`], true], `C1: HQ ships the kept branch · ${JSON.stringify(kept.row().ship)}`);
    assert.deepEqual(kept.titles, ['KEPT-GOAL'], 'C1: the preserved goal title reaches HQ');
    assert.ok(hq.calls.some(args => args[0] === 'pr' && args[1] === 'create' && args.includes('KEPT-GOAL')), 'C1: the real publisher creates a PR with the preserved title');

    const unreadHq = publisher(join(ctx.universeRoot, 'unread-publisher'), true);
    const unread = await conductor(join(ctx.universeRoot, 'unread'), 'UNREAD-GOAL', REFUSED.replace(HEAD, unreadHq.head), unreadHq.send);
    nodePlace(unread.at(0));
    await nodeShipRound(unread.at(2));
    assert.deepEqual([/verification read failed/.test(unread.row().ship?.why ?? ''), unread.row().status, unread.events().some(e => e.kind === 'hq-shipped'), unreadHq.calls.some(args => args[0] === 'pr' && args[1] === 'create')], [true, 'ship', false, false], 'W3: failed verification is reported without completion or PR creation');

    // E1: the server is gone
    const gone = await conductor(join(ctx.universeRoot, 'gone'), 'GONE-GOAL', REFUSED, () => ({ ok: false, detail: `ssh: Could not resolve hostname ${HOST}` }));
    nodePlace(gone.at(0));
    const waitMin = Math.ceil(gone.policy.ship.retryWaitSec / 60) + 1, tries = gone.policy.ship.retryMax;
    for (let i = 1; i < tries; i++) {
      await nodeShipRound(gone.at(i * waitMin));
      assert.equal(gone.row().status, 'ship', `E1: after ${i} failed tr${i === 1 ? 'y' : 'ies'} the goal still waits`);
      nodePlace(gone.at(i * waitMin + 1));
      assert.equal(gone.launches.length, 1, 'E1: and is not placed again meanwhile');
    }
    await nodeShipRound(gone.at(tries * waitMin));
    const lost = gone.row();
    assert.deepEqual([lost.status, lost.ship ?? null, /could not be fetched \(.*Could not resolve hostname.*\): placed again/u.test(lost.why ?? '')], ['verified', null, true], `E1: after the last try the goal is free again, with the reason · ${JSON.stringify(lost).slice(0, 500)}`);
    assert.deepEqual([gone.events().filter(e => e.kind === 'hq-ship-failed').length, gone.events().filter(e => e.kind === 'kept-shipment-lost').length], [tries, 1], 'E1: every failed try and the loss are said');
    nodePlace(gone.at(tries * waitMin + 2));
    assert.equal(gone.launches.length, 2, 'E1: only now it is placed again');

    // U1: another failure of the launch
    const other = await conductor(join(ctx.universeRoot, 'other'), 'OTHER-GOAL', 'Error: the worker slot was lost', () => ({ ok: false, detail: 'unexpected' }));
    nodePlace(other.at(0));
    assert.deepEqual([other.row().status, other.row().ship ?? null, other.row().triedHosts, other.events().some(e => e.kind === 'launch-failed')], ['verified', null, [HOST], true], `U1: another failure is a failed launch as before · ${JSON.stringify(other.row()).slice(0, 400)}`);

    ctx.recorder.event('kept-for-hq', { kept: kept.row().status, fetched: kept.fetches, lost: lost.why });
    return { ok: true };
  },
}];
