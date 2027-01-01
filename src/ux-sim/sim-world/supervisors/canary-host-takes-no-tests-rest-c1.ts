import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { fleetResourceRoom, fleetRoomReader, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { holdCanaryProbe } from '../../../worker/canary-probe-hold.js';
import { spawnHand, type SpawnDeps } from '../../../kit/hand-spawn/live.js';
import { loadHandSpawnPolicy, loadHandsModels } from '../../../kit/hand-spawn/index.js';
import { fenceRailInstall } from '../../../worker/fleet-canary-ledger.js';
import { probeAfterHQ } from '../../../worker/fleet-canary.js';
import { batchRemoteRoom } from '../../../worker/fleet-batch-remote.js';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { handCandidates } from '../../../kit/hand-spawn/placement.js';
import { createLiveWorld } from '../../../worker/fleet-pool-live.js';
import { loadFleetPoolPolicy, placeTask } from '../../../worker/fleet-pool.js';
import { buildHandWorld } from './HAND-STOP-KEEPS-CLAIM-ON-FAIL.js';
import type { SimWorldScenario } from '../types.js';
import { carryOnce, type CarryBook, type CarryPorts } from '../../../kit/grid/carry.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { plainWork } from '../fleet/grid-work-envelope.js';

const scenario: SimWorldScenario = {
  id: 'CANARY-HOST-TAKES-NO-TESTS-REST-C1',
  title: 'Gate desk refuses the server during a canary probe',
  async run(ctx) {
    const root = join(ctx.universeRoot, `canary-hold-${ctx.seed}-${ctx.engine}`);
    mkdirSync(root, { recursive: true });
    const now = Date.now(), at = new Date(now).toISOString(), sha = 'a'.repeat(40);
    const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
      passed: ['base', 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'data_disk', 'repo_fresh', 'relay_status', 'pty_spawn', 'gh', 'codex', 'eln_version', 'userns', 'bwrap', 'mission_launch', 'codex_mirror', 'brain_login', 'gh_auth'] };
    const facts = resolveFacts({ policy: null, actors: ['canary-host', 'other-host'].map(host => ({ id: 'host:' + host, kind: 'host' as const, host,
      declaredState: 'on' as const, state: 'on' as const, reason: null, meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } })) });
    const hosts = ['canary-host', 'other-host'].map(host => ({ host, roles: ['hand' as const], paid: false, paidApproved: false,
      hq: false, source: 'ledger' as const, health: 'healthy' as const, priority: 0, tags: ['role:hand'], state: 'active' as const, registryHealth: 'ready' as const, note: null, ncpu: 32, load1: 0, loadAt: at,
      memAvailGb: 256, diskFreeMb: 65536, readiness, capability: healMeasurements(readiness, null) }));
    const world = { ...facts, hosts };
    const place = () => {
      const evidence: { skipped?: Record<string, string>; unavailable?: string } = {};
      const order = gatePlacement(Date.now(), { event() {} }, root, { slots: null, facts: hosts })(
        { purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: hosts.map(f => ({ host: f.host })), evidence });
      return { order, skipped: evidence.skipped ?? {} };
    };
    const room = () => batchRemoteRoom('hq', loadFleetBatchPolicy(), { facts: world, stateRoot: root });
    const poolPolicy = loadFleetPoolPolicy();
    const pool = createLiveWorld({ hosts: ['canary-host', 'other-host'], universe: 'test', policy: poolPolicy, stateRoot: root,
      goingAwayDir: root, probe: async () => ({ ramTotalMb: 16384, ramFreeMb: 8192, cpus: 4, load1: 0 }),
      cliProbe: async () => [{ cli: 'claude', payer: 'claude' }] });
    await pool.refresh(new Set());
    const poolPlacement = (host: string) => placeTask({ bodies: pool.bodies().filter(b => b.host === host), avoid: new Set(),
      loads: new Map(), payerLive: 0, gate: null, policy: poolPolicy,
      env: { taskId: 't', description: 't', prompt: 't', payer: 'claude', universe: 'test', bodies: ['hetero-cli'] } });
    let poolHeld: ReturnType<typeof poolPlacement> | undefined;
    let poolPeer: ReturnType<typeof poolPlacement> | undefined;
    let during: ReturnType<typeof place> | undefined;
    let remote: ReturnType<typeof room> | undefined;
    let hand: ReturnType<typeof handCandidates> | undefined;
    let pinned: ReturnType<typeof handCandidates> | undefined;
    let selectedHost: string | undefined;
    fenceRailInstall(root, 'rail-1', sha, 0);
    const routes = ['cheap-check', 'pregate', 'full-gate', 'tsc', 'test-run', 'ta-launch', 'hand-placement', 'review', 'burst'] as const;
    const routeChecks: { purpose: string; explain: boolean; order: string[]; reason: string | undefined }[] = [];
    await probeAfterHQ(root, 'rail-1', sha, { facts: world, device: host => {
      selectedHost = host;
      poolHeld = poolPlacement('canary-host'); poolPeer = poolPlacement('other-host');
      during = place(); remote = room(); hand = handCandidates(hosts, undefined, root);
      pinned = handCandidates(hosts, 'canary-host', root);
      for (const purpose of routes) for (const explain of [false, true]) {
        const evidence: { skipped?: Record<string, string> } = {};
        const order = gatePlacement(now, { event() {} }, root, { slots: null, facts: hosts })({
          purpose, kind: 'fleet-batch', candidates: [{ host: 'canary-host' }], evidence, explain,
        });
        routeChecks.push({ purpose, explain, order, reason: evidence.skipped?.['canary-host'] });
      }
      throw Error('fake probe failure');
    } }, () => true, ['canary-host']);
    assert.equal(selectedHost, 'canary-host', 'the real probe selects the synthetic installed canary');
    assert.deepEqual(poolHeld, { kind: 'wait', reason: 'canary probe hold' }, 'fleet pool refuses the held canary and names the hold');
    assert.equal(poolPeer?.kind, 'run', 'fleet pool keeps the other host eligible');
    assert.equal(poolPlacement('canary-host').kind, 'run', 'fleet pool admits the canary after the verdict');
    assert.equal(routeChecks.length, 18, 'all nine routes and both explanation modes were exercised');
    for (const check of routeChecks) {
      assert.deepEqual(check.order, [], `${check.purpose} explain=${check.explain} refuses the canary`);
      assert.equal(check.reason, 'canary probe hold', `${check.purpose} explain=${check.explain} names the hold`);
    }
    assert.ok(during, 'the real probe must start');
    assert.deepEqual(during.order, ['other-host'], 'the canary host is refused while the peer remains eligible');
    assert.match(during.skipped['canary-host'] ?? '', /canary.*hold/i, 'the refusal names the canary hold');
    assert.ok(remote, 'remote room was checked during the probe');
    assert.deepEqual(Object.keys(remote.slots), ['other-host'], 'remote room refuses only the canary host: ' + JSON.stringify(remote));
    assert.ok(remote.skipped.some(s => /canary-host: canary.*hold/i.test(s)), 'remote room names the hold');
    assert.ok(hand, 'hand candidates were checked during the real probe');
    assert.deepEqual(hand.eligible, ['other-host'], 'real probe hold refuses the canary in hand candidates while preserving the peer');
    assert.ok(hand.refused.includes('canary-host · canary probe hold'), 'real probe hand refusal names the hold');
    assert.ok(pinned, 'pinned hand placement was checked during the real probe');
    assert.deepEqual(pinned.eligible, [], 'real probe hold refuses a pinned hand on the canary');
    assert.ok(pinned.refused.includes('canary-host · canary probe hold'), 'pinned hand refusal names the hold');
    assert.deepEqual(place().order.sort(), ['canary-host', 'other-host'], 'after the probe both hosts take work');
    assert.deepEqual(Object.keys(room().slots).sort(), ['canary-host', 'other-host'], 'remote room admits both hosts again');
    assert.deepEqual(handCandidates(hosts, undefined, root).eligible.sort(), ['canary-host', 'other-host'], 'hand candidates recover after the real probe verdict');
    const expire = holdCanaryProbe(root, 'canary-host', Date.now() - 1);
    try {
      assert.equal(poolPlacement('canary-host').kind, 'run', 'expired hold restores fleet pool placement');
      assert.deepEqual(place().order.sort(), ['canary-host', 'other-host'], 'expired hold restores gate placement');
      assert.deepEqual(Object.keys(room().slots).sort(), ['canary-host', 'other-host'], 'expired hold restores remote room');
      assert.deepEqual(handCandidates(hosts, undefined, root).eligible.sort(), ['canary-host', 'other-host'], 'expired hold restores hand candidates');
    } finally { expire(); }
    // A historical placement question uses its requested time, not the machine clock.
    const pastExpiry = Date.now() - 60_000;
    const pastRelease = holdCanaryProbe(root, 'canary-host', pastExpiry);
    try {
      const evidence: { skipped?: Record<string, string> } = {};
      gatePlacement(pastExpiry - 1, { event() {} }, root, { slots: null, facts: hosts })({
        purpose: 'ta-launch', kind: 'fleet-batch', candidates: [{ host: 'canary-host' }], evidence,
      });
      assert.equal(evidence.skipped?.['canary-host'], 'canary probe hold', 'historical question sees the hold before expiry');
      const historical = fleetRoomReader(pastExpiry - 1_000, root, { slots: null, facts: hosts }, { event() {} });
      assert.equal(historical('canary-host', 0).why, 'canary probe hold', 'historical reader sees a hold already expired in real time');
    } finally { pastRelease(); }
    // An explicit placement time is authoritative even when the wall clock has passed the hold.
    const historicalEnd = now - 1;
    const historical = holdCanaryProbe(root, 'canary-host', historicalEnd);
    try {
      const askAt = (at: number) => {
        const evidence: { skipped?: Record<string, string> } = {};
        const order = gatePlacement(at, { event() {} }, root, { slots: null, facts: hosts })({
          purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal', candidates: hosts.map(f => ({ host: f.host })), evidence,
        });
        return { order: order.sort(), reason: evidence.skipped?.['canary-host'] };
      };
      assert.deepEqual(askAt(historicalEnd - 1), { order: ['other-host'], reason: 'canary probe hold' }, 'requested time before expiry blocks only the canary');
      assert.deepEqual(askAt(historicalEnd), { order: ['canary-host', 'other-host'], reason: undefined }, 'requested time at expiry restores the canary');
    } finally { historical(); }
    // An abandoned probe must stop holding the host exactly at its end time.
    const expiry = Date.now() + 60_000;
    const release = holdCanaryProbe(root, 'canary-host', expiry);
    try {
      const readRoom = fleetRoomReader(now, root, { slots: null, facts: hosts }, { event() {} });
      assert.equal(readRoom('canary-host', 0).why, 'canary probe hold');
      assert.equal(fleetResourceRoom('canary-host', 0, 'child-harness', now, root, { slots: null, facts: hosts }, { event() {} }).why, 'canary probe hold');
      assert.deepEqual(Object.keys(batchRemoteRoom('hq', loadFleetBatchPolicy(), { facts: world, stateRoot: root, now: new Date(expiry - 1) }).slots), ['other-host']);
      assert.deepEqual(Object.keys(batchRemoteRoom('hq', loadFleetBatchPolicy(), { facts: world, stateRoot: root, now: new Date(expiry) }).slots).sort(), ['canary-host', 'other-host']);
    } finally { release(); }
    // The same placement doors must re-read a lease at its exact expiry, not retain a stale refusal.
    const boundary = Date.now() + 60_000;
    const boundaryRelease = holdCanaryProbe(root, 'canary-host', boundary);
    const realNow = Date.now;
    try {
      for (const purpose of routes) {
        const check = () => {
          const evidence: { skipped?: Record<string, string> } = {};
          const order = gatePlacement(Date.now(), { event() {} }, root, { slots: null, facts: hosts })({
            purpose, kind: 'fleet-batch', candidates: [{ host: 'canary-host' }], evidence,
          });
          return { order, reason: evidence.skipped?.['canary-host'] };
        };
        Date.now = () => boundary - 1;
        assert.deepEqual(check(), { order: [], reason: 'canary probe hold' }, `${purpose} refuses immediately before expiry`);
        Date.now = () => boundary;
        assert.notEqual(check().reason, 'canary probe hold', `${purpose} no longer reports the hold at expiry`);
      }
    } finally { Date.now = realNow; boundaryRelease(); }
    Date.now = () => now;
    const cached = fleetRoomReader(now, root, { slots: null, facts: hosts }, { event() {} });
    assert.ok(cached('canary-host', 0).slots > 0, 'the long-lived reader accepts before a new hold');
    const abandoned = (() => { const expired = holdCanaryProbe(root, 'canary-host', now - 1); try { assert.ok(cached('canary-host', 0).slots > 0, 'an already expired hold does not block the reader'); } finally { expired(); } return holdCanaryProbe(root, 'canary-host', now + 1_000); })();
    try {
      assert.equal(cached('canary-host', 0).why, 'canary probe hold', 'the existing reader sees the new hold');
      Date.now = () => now + 999;
      assert.equal(cached('canary-host', 0).why, 'canary probe hold', 'the hold remains active immediately before expiry');
      Date.now = () => now + 1_000;
      assert.ok(cached('canary-host', 0).slots > 0, 'an expired hold does not block the long-lived reader');
      assert.deepEqual(place().order.sort(), ['canary-host', 'other-host'], 'the placement door accepts both hosts after expiry');
    } finally { Date.now = realNow; abandoned(); }
    const again = holdCanaryProbe(root, 'canary-host', Date.now() + 60_000);
    try {
      assert.equal(cached('canary-host', 0).why, 'canary probe hold', 'a later hold is seen by the existing reader');
      assert.ok(cached('other-host', 0).slots > 0, 'a later hold leaves the other host available');
    } finally { again(); }
    assert.ok(cached('canary-host', 0).slots > 0, 'the existing reader sees release');
    const handHold = holdCanaryProbe(root, 'canary-host', Date.now() + 60_000);
    try {
      const deps = { healthRoot: root, now: Date.now, log() {}, registry: { rows: () => [] },
        federation: { read: () => '' }, panes: async () => [], codexAccountOrder: () => [], paceById: () => ({}),
        run: () => ({ status: 1, stdout: '', stderr: 'fake probe unavailable' }), elsTarget: () => true } as unknown as SpawnDeps;
      const hand = await spawnHand({ host: 'canary-host', model: 'luna' }, loadHandSpawnPolicy(), loadHandsModels(), deps, () => '', () => '');
      assert.equal(hand.outcome, 'refused', 'the direct hand entry refuses the held host');
      assert.match(hand.line, /canary probe hold/, 'the direct hand entry names the hold');
    } finally { handHold(); }
    const qualified = ['worker.alpha.example', 'worker.beta.example'].map((host, i) => ({ ...hosts[i]!, host }));
    const qualifiedPlace = gatePlacement(now, { event() {} }, root, { slots: null, facts: qualified });
    const domainHold = holdCanaryProbe(root, 'worker.alpha.example', Date.now() + 60_000);
    try {
      const evidence: { skipped?: Record<string, string> } = {};
      const order = qualifiedPlace({ purpose: 'ta-launch', kind: 'fleet-batch', action: 'fleet-goal',
        candidates: qualified.map(f => ({ host: f.host })), evidence });
      assert.deepEqual(order, ['worker.beta.example'], 'another fully qualified host with the same short name stays available');
      assert.equal(evidence.skipped?.['worker.alpha.example'], 'canary probe hold');
    } finally { domainHold(); }
    const handDeps = { canaryRoot: root, now: Date.now, log() {} } as unknown as SpawnDeps;
    {
    const hand = (host: string) => spawnHand({ host, model: 'not-a-model' }, loadHandSpawnPolicy(), loadHandsModels(), handDeps, () => '', () => '');
    const handRelease = holdCanaryProbe(root, 'canary-host', Date.now() + 60_000);
    try {
      assert.equal((await hand('canary-host')).line, 'refused · canary probe hold');
      assert.ok(!(await hand('other-host')).line.includes('canary probe hold'));
    } finally { handRelease(); }
    assert.ok(!(await hand('canary-host')).line.includes('canary probe hold'));
    }
    const hw = buildHandWorld();
    let releaseDuringPrep: (() => void) | undefined;
    let launches = 0;
    const run = hw.deps.run;
    const deps = { ...hw.deps, canaryRoot: root, run(argv: readonly string[], stdin?: string, timeout?: number) {
      const result = run(argv, stdin, timeout);
      if (stdin?.includes('HANDSPAWN-PREP-OK')) releaseDuringPrep = holdCanaryProbe(root, 'sim-host-a', Date.now() + 60_000);
      if (argv[1] === 'new') launches++;
      return result;
    } };
    try {
      const starting = await spawnHand({ host: 'sim-host-a', model: 'luna' }, hw.policy, hw.hands, deps, () => '', () => 'true');
      assert.equal(starting.outcome, 'refused');
      assert.match(starting.line, /canary probe hold/);
      assert.equal(launches, 0, 'no new pane when the hold starts during preparation');
    } finally { releaseDuringPrep?.(); }
    // A seat was selected before the hold. The real carry door must refuse it at start, not the other server.
    const work = plainWork({ do: 'Make a piece.', write: ['piece.ts'] }), piece = envelopeId(work);
    const grid = async (host: string, duringStart?: () => void) => {
      const seat = { seat: 's', residence: 'r', kinds: [], places: 1, until: now + 60_000, epoch: 1 };
      const job = { name: 's-1-piece', seat: 's', epoch: 1, residence: 'r', goal: { id: `b-${piece.slice(0, 10)}`, base: sha }, pieces: [piece] };
      const book = { batch: 'b', captain: 'c', at: 'captain', dir: 'chunk', until: now + 60_000, want: 0,
        chunk: { batch: 'b', base: sha, envelopes: [work] }, seats: [seat], running: {}, done: [] } as unknown as CarryBook;
      let launched = 0; const answers: unknown[] = [];
      const ports = { root, now: () => now, look: () => ({ out: [job], keep: [], without: [], ended: false, quiet: 0 }),
        put: (_h: string, _d: string, name: string, value: unknown) => { if (name.startsWith('in/')) answers.push(value); return true; },
        save() {}, working() {}, hostOf: () => host, start: () => { duringStart?.(); return {}; }, launch: () => { launched++; return { ok: true, detail: '' }; }, alive() {},
      } as unknown as CarryPorts;
      await carryOnce(book, ports);
      return { launched, answers };
    };
    const gridHold = holdCanaryProbe(root, 'canary-host', now + 60_000);
    try {
      const blocked = await grid('canary-host');
      assert.equal(blocked.launched, 0, 'grid must not launch on a newly held server');
      assert.match(JSON.stringify(blocked.answers), /canary probe hold/, 'grid names the hold');
      assert.equal((await grid('other-host')).launched, 1, 'grid leaves another server unaffected');
    } finally { gridHold(); }
    assert.equal((await grid('canary-host')).launched, 1, 'grid accepts the server after release');
    let lateRelease: (() => void) | undefined;
    try {
      const late = await grid('canary-host', () => { lateRelease = holdCanaryProbe(root, 'canary-host', now + 60_000); });
      assert.equal(late.launched, 0, 'grid checks again after preparing the start');
      assert.match(JSON.stringify(late.answers), /canary probe hold/);
    } finally { lateRelease?.(); }
    ctx.recorder.event('canary-probe-gate-placement', { during, after: place() });
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario, { ...scenario, id: 'CANARY-HOST-TAKES-NO-TESTS-REST-OPEN' }, { ...scenario, id: 'CANARY-HOST-TAKES-NO-TESTS-REST-REMAINING' },
  { ...scenario, id: 'CANARY-HOST-TAKES-NO-TESTS-REST-REMAINING-REST-REMAINING-REST-C1-REST-REMAINING' },
  { ...scenario, id: 'CANARY-HOST-TAKES-NO-TESTS-REST-REMAINING-REST-REMAINING-REST-C1-REST-REMAINING-REST-REMAINING' },
  { ...scenario, id: 'CANARY-HOST-TAKES-NO-TESTS-REST-REMAINING-REST-REMAINING-REST-C1-REST-REMAINING-REST-U1' }];
