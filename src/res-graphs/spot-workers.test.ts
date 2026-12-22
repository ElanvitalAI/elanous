// GUARDIAN-SPOT-WORKERS — unit faces of src/res-graphs/spot-workers.ts and the spot actuator's refusals. Literal expectations
// (OPS-RULES 11) · no cloud CLI · no ssh · no LLM. The graph walks live in src/ux-sim/sim-world/fleet/guardian-spot-workers.ts.
import { workerFixture } from '../../scripts/dr/hq-golden-bake.test-fixture.js';
import { afterEach, expect, test } from 'bun:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadFleetConductorPolicy } from '../kit/fleet-conductor/graph-nodes.js';
import { liveBatchRemote } from '../worker/fleet-batch-remote.js';
import { resourceFacts } from '../kit/resource-facts/facts';
import { nodeLaunch, deskAsk, withDeskAsk, emptyFleet, scaleUpInspection, liveDeps, loadFleet, loadSpotPolicy, massHold, noticeToFact, parseSpotPolicy, demandExtra, gateMinutes, guardSpot, hoursLeftInMonth, meshPeersFromWorld, paceUsd, phasePolicy, runSpotNode, stepDecision, onDemandWorkers, pruneGoingAway, rankOffers, saveFleet, writeGoingAway, poolBodies, jobsByHost, POOL_BODIES_FILE, spotPolicyPath, catchupArg, catchupStep, nodeWatch, nodeOnboard, nodeRetire, editFactsPolicy, retagFactsRow, spotRowTags, syncSpotRowTags, spotStepTimeoutMs, taskArg, taskTimeoutMs, type SpotDeps, paceHours, readBurstUntil } from './spot-workers';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger';
import { loadFleetPoolPolicy } from '../worker/fleet-pool';
import { loadReady, markReady, registerBurstHost } from './burst';
import { gateInterpreters } from '../ux-sim/sim-world/ops/spot-gate-tools-zsh';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'spot-unit-')); dirs.push(d); return d; };
const POLICY = readFileSync('graphs/policies/guardian-spot-workers.yaml', 'utf8');
/** The r8g.2xlarge ⊕ gcp ⊕ on-demand subset — the tests that pin prices/caps of that shape (the diversified shapes are tested on their own). */
const r8gOnly = (p: ReturnType<typeof loadSpotPolicy>) => ({ ...p, offers: p.offers.filter(o => o.type === 'r8g.2xlarge' || o.provider === 'gcp') });

/** the pace arithmetic below was written against the 3,000,000원 month (≈ $2,143) — pinned here so the shipped value (대표 12-19
 *  5,600,000원) is asserted once, by name, and these cases keep testing the rule, not the number */
const at3m = <T extends { budget: { monthlyKrw: number } }>(p: T): T => ({ ...p, budget: { ...p.budget, monthlyKrw: 3000000 } });
test('policy: the checked-in file parses · a missing number throws (never launches on a guess)', () => {
  const p = loadSpotPolicy();
  expect([p.fleet.maxWorkers, p.budget.monthlyKrw, p.offers.length, p.drillOffer.type, p.onboard.registerRoles]).toEqual([20, 5600000, 27, 'r8g.xlarge', ['gate', 'test', 'hand']]);
  expect(() => parseSpotPolicy(POLICY.replace('  horizon_h: 4', '  horizon_h: four'))).toThrow('budget.horizon_h must be a non-negative number');
  expect(() => parseSpotPolicy(POLICY.replace('provider: gcp, market: spot', 'provider: invalid, market: spot'))).toThrow('provider must be aws|gcp|azure');
});

test('rankOffers: cap · spike · gcp unpriced · budget · mass hold · spot before on-demand', () => {
  const p = at3m(r8gOnly(loadSpotPolicy()));
  const od = { 'r8g.2xlarge': 0.56848 };
  const a = rankOffers(p, { prices: { 'aws-spot-r8g-2xl-c': 0.36, 'aws-spot-r8g-2xl-a': 0.2, 'aws-spot-r8g-2xl-b': 0.2 }, onDemand: od, hold: null, spentUsd: 0 });
  expect(a.usable.map(u => u.offer.id)).toEqual(['aws-spot-r8g-2xl-a', 'aws-spot-r8g-2xl-b', 'aws-od-r8g-2xl-b']);
  expect(a.skipped).toEqual([
    { id: 'aws-spot-r8g-2xl-c', why: 'price $0.36/h > cap $0.35' },
    { id: 'gcp-spot-c2d-16-b', why: 'price unknown (spot price history · OP/cloud-rates.tsv) — never invented' },
    { id: 'gcp-spot-c2d-16-c', why: 'price unknown (spot price history · OP/cloud-rates.tsv) — never invented' },
  ]);
  // spike: a spot price above 0.8 × on-demand even under the cap (cap raised by a cheap on-demand row)
  const s = rankOffers(p, { prices: { 'aws-spot-r8g-2xl-c': 0.3 }, onDemand: { 'r8g.2xlarge': 0.35 }, hold: null, spentUsd: 0 });
  expect(s.skipped[0]).toEqual({ id: 'aws-spot-r8g-2xl-c', why: 'spike: $0.3 > 0.8 × on-demand $0.35' });
  const h = rankOffers(p, { prices: {}, onDemand: od, hold: 'mass preemption (2 in 30분)', spentUsd: 0 });
  expect(h.usable.map(u => u.offer.market)).toEqual(['on-demand']);
  const b = rankOffers(p, { prices: { 'aws-spot-r8g-2xl-c': 0.2 }, onDemand: od, hold: null, spentUsd: 2142.5 });
  expect(b.usable).toEqual([]);
});

test('notice → the going-away fact (UNIFIED-FLEET-POOL shape) · atomic file · pruned after goneBy + keep', () => {
  const w = { host: 'spot-aws-x', provider: 'aws' as const };
  expect(noticeToFact('{"notice":null}', w)).toBeNull();
  expect(noticeToFact('{"schema":1,"host":"other","noticeAt":"2026-12-04T00:00:00Z","goneBy":"2026-12-04T00:02:00Z"}', w)).toBeNull();
  const f = noticeToFact('noise\n{"schema":1,"host":"spot-aws-x","provider":"sim","reason":"spot-preempt","source":"aws-instance-action","noticeAt":"2026-12-04T00:00:00Z","goneBy":"2026-12-04T00:02:00Z"}', w)!;
  expect(f).toEqual({ schema: 1, host: 'spot-aws-x', reason: 'spot-preempt', source: 'aws-instance-action', noticeAt: '2026-12-04T00:00:00Z', goneBy: '2026-12-04T00:02:00Z', provider: 'aws', writer: 'guardian.spot-watch' });
  const dir = tmp();
  writeGoingAway(dir, f);
  expect(JSON.parse(readFileSync(join(dir, 'spot-aws-x.json'), 'utf8')).goneBy).toBe('2026-12-04T00:02:00Z');
  expect(pruneGoingAway(dir, 60, new Date('2026-12-04T01:00:00Z'))).toEqual([]);
  expect(pruneGoingAway(dir, 60, new Date('2026-12-04T01:03:00Z'))).toEqual(['spot-aws-x']);
});

test('mass preemption: 2 notices inside 30 min hold spot for 60 min · one notice does not', () => {
  const p = loadSpotPolicy(); const now = new Date('2026-12-04T01:00:00Z');
  const one = { ...emptyFleet(), preemptions: [{ host: 'a', at: '2026-12-04T00:50:00Z', source: 'x' }] };
  expect(massHold(one, p, now)).toBeNull();
  const two = { ...emptyFleet(), preemptions: [{ host: 'a', at: '2026-12-04T00:50:00Z', source: 'x' }, { host: 'b', at: '2026-12-04T00:55:00Z', source: 'x' }] };
  expect(massHold(two, p, now)).toBe('mass preemption (2 pools in 30분) — spot held to 2026-12-04T01:55:00.000Z');
  expect(massHold(two, p, new Date('2026-12-04T01:54:00Z'))).toBe('mass preemption (2 pools in 30분) — spot held to 2026-12-04T01:55:00.000Z');
  expect(massHold(two, p, new Date('2026-12-04T01:56:00Z'))).toBeNull();
});

test('spot actuator refuses a host that is not spot-* before any cloud call (ownership guard)', () => {
  const offer = JSON.stringify({ provider: 'aws', region: 'ap-northeast-2' });
  const env = { ...process.env };
  const t = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'terminate', 'aws2', offer], { encoding: 'utf8', env });
  expect([t.status, t.stderr.trim()]).toEqual([3, 'refused: aws2 is not a spot-* host']);
  const l = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', 'gcp4', offer], { encoding: 'utf8', env });
  expect([l.status, l.stderr.trim()]).toEqual([2, 'Invalid host or market for launch: gcp4']);
});

test('terminate: a failed describe-instances is an error, never «terminated» (Terra #42562 must-fix 2 · orphan = money leak)', () => {
  const home = tmp(); const bin = join(home, '.local', 'bin');
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'aws'), '#!/bin/bash\necho "An error occurred (RequestLimitExceeded)" >&2\nexit 255\n', { mode: 0o755 });
  const offer = JSON.stringify({ provider: 'aws', region: 'ap-northeast-2' });
  const t = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'terminate', 'spot-aws-x', offer], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  expect([t.status, t.stderr.trim(), 'terminated' in JSON.parse(t.stdout.trim())]).toEqual([1, 'describe-instances failed for spot-aws-x — not reporting terminated', false]);
});

test('quota: standard AWS spot usage counts pending requests across zones and uses default vCPUs', () => {
  const home = tmp();
  const bin = join(home, '.local', 'bin');
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'aws'), `#!/bin/bash
case "$1 $2" in
  "ec2 describe-spot-instance-requests") echo '["r8g.2xlarge","r8g.2xlarge","m7g.xlarge","g6.xlarge"]' ;;
  "service-quotas get-service-quota") echo '48' ;;
  "ec2 describe-instance-types") echo '[["r8g.2xlarge",8],["m7g.xlarge",4]]' ;;
  *) exit 99 ;;
esac
`, { mode: 0o755 });
  const offer = JSON.stringify({ provider: 'aws', market: 'spot', region: 'ap-northeast-2', type: 'r8g.2xlarge' });
  const result = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'quota', '-', offer], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  expect([result.status, JSON.parse(result.stdout)]).toEqual([0, { pool: 'aws/ap-northeast-2/L-34B43A08', available: 28, units: 8 }]);
  // SPOT-QUOTA-ONE-LINE (12-07): the graph reads only the LAST stdout line (lastJson) — a pretty-printed answer read as «}» → {} →
  // «quota: cloud headroom unknown» on every offer and no spot launched for 4 h while want was 11.
  expect(result.stdout.trim().split('\n')).toHaveLength(1);
});

test('quota: GCP answers on one line even when gcloud warns about impersonation on stderr', () => {
  const home = tmp();
  const bin = join(home, '.local', 'bin');
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'gcloud'), `#!/bin/bash
echo 'WARNING: This command is using service account impersonation.' >&2
echo '{"quotas":[{"metric":"C2D_CPUS","limit":100.0,"usage":16.0},{"metric":"PREEMPTIBLE_CPUS","limit":0.0,"usage":0.0}]}'
`, { mode: 0o755 });
  const offer = JSON.stringify({ provider: 'gcp', market: 'spot', region: 'asia-northeast3', type: 'c2d-standard-16', project: 'p', impersonate: 'sa@p.iam.gserviceaccount.com' });
  // GCP-KEYLESS-AUTOMATION-AUTH: this host has no WIF config → the helper answers «legacy» (a missing helper is refused, fail closed)
  writeFileSync(join(bin, 'keyless'), "#!/bin/bash\necho 'export GCP_AUTH_MODE=legacy GCP_KEEP_ON_LABELS=elanous-keep-on'\n", { mode: 0o755 });
  const result = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'quota', '-', offer], { encoding: 'utf8', env: { ...process.env, HOME: home, ELANOUS_GCP_KEYLESS_ENV: join(bin, 'keyless') } });
  const lines = result.stdout.trim().split('\n');
  expect([result.status, lines.length, JSON.parse(lines.at(-1) ?? '{}')]).toEqual([0, 1, { pool: 'gcp/asia-northeast3/C2D_CPUS', units: 16, available: 84 }]);
});

test('list: GCP instances parse even when gcloud warns about impersonation on stderr (review #43903 should-fix)', () => {
  const home = tmp();
  const bin = join(home, '.local', 'bin');
  spawnSync('mkdir', ['-p', bin]);
  writeFileSync(join(bin, 'gcloud'), `#!/bin/bash
echo 'WARNING: This command is using service account impersonation.' >&2
echo '[{"name":"elanous-spot-gcp-x","status":"RUNNING","machineType":"zones/z/machineTypes/c2d-standard-16","zone":"projects/p/zones/asia-northeast3-b","labels":{"elanous-host":"spot-gcp-x"}}]'
`, { mode: 0o755 });
  const offer = JSON.stringify({ provider: 'gcp', region: 'asia-northeast3', project: 'p', impersonate: 'sa@p.iam.gserviceaccount.com' });
  // GCP-KEYLESS-AUTOMATION-AUTH: this host has no WIF config → the helper answers «legacy» (a missing helper is refused, fail closed)
  writeFileSync(join(bin, 'keyless'), "#!/bin/bash\necho 'export GCP_AUTH_MODE=legacy GCP_KEEP_ON_LABELS=elanous-keep-on'\n", { mode: 0o755 });
  const result = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'list', '-', offer], { encoding: 'utf8', env: { ...process.env, HOME: home, ELANOUS_GCP_KEYLESS_ENV: join(bin, 'keyless') } });
  expect([result.status, JSON.parse(result.stdout.trim().split('\n').at(-1) ?? '{}')]).toEqual([0, { instances: [{ host: 'spot-gcp-x', instanceId: 'elanous-spot-gcp-x', state: 'running', type: 'c2d-standard-16', zone: 'asia-northeast3-b' }] }]);
});

test('launch: the tailnet key never enters the boot script — only a presigned URL (Terra #42562 must-fix 1)', () => {
  const src = readFileSync('scripts/res/spot-actuator.sh', 'utf8');
  const boot = src.slice(src.indexOf('    {\n      printf \'#!/bin/bash'), src.indexOf('} > "$boot"'));
  expect([boot.includes('TAILSCALE_AUTHKEY'), boot.includes('tskey'), boot.includes('"$url"')]).toEqual([false, false, true]);
});

test('watcher --simulate writes the notice file and the draining flag', () => {
  const home = tmp();
  const r = spawnSync('bash', ['scripts/res/spot-notice-watch.sh', 'spot-aws-x', 'aws', '--simulate'], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  expect(r.status).toBe(0);
  const n = JSON.parse(readFileSync(join(home, '.elanous/spot/notice.json'), 'utf8')) as Record<string, string>;
  expect([n.schema, n.host, n.reason, n.source, (Date.parse(n.goneBy) - Date.parse(n.noticeAt)) / 1000]).toEqual([1, 'spot-aws-x', 'spot-preempt', 'sim', 120]);
  expect(readFileSync(join(home, '.elanous/spot/draining'), 'utf8')).toBe('');
});

test('ledger: two writers that read the same fleet keep both changes (no lost update · 12-04 live drill)', () => {
  const root = tmp(); const d = { root, now: new Date('2026-12-04T00:00:00Z') };
  const row = (host: string) => ({ host, offerId: 'o', provider: 'aws' as const, market: 'spot' as const, region: 'r', zone: 'z', type: 't',
    instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.1, state: 'ready' as const, launchedAt: '2026-12-04T00:00:00Z', stateAt: '2026-12-04T00:00:00Z' });
  saveFleet(d, { ...emptyFleet(), workers: [row('spot-a'), row('spot-b')] });
  const watch = loadFleet(root); const retire = loadFleet(root);
  retire.workers[0].state = 'retired'; saveFleet(d, retire);   // the retire run finishes first
  watch.workers[1].state = 'draining'; watch.preemptions.push({ host: 'spot-b', at: '2026-12-04T00:00:00Z', source: 'sim' }); saveFleet(d, watch);   // the watch run read before it
  const after = loadFleet(root);
  expect(after.workers.map(w => `${w.host}:${w.state}`)).toEqual(['spot-a:retired', 'spot-b:draining']);
  expect(after.preemptions.length).toBe(1);
});

test('mesh peers come from the world registry: healthy · not HQ · not a spot worker · holds a wanted role', () => {
  const h = (host: string, roles: string[], health = 'healthy', hq = false) => ({ host, roles, health, hq, paid: true, paidApproved: true, priority: 0, ncpu: 8, note: null, source: 'policy' });
  const facts = { hosts: [h('w-a', ['gate', 'test']), h('w-b', ['review']), h('w-c', ['test'], 'unhealthy'), h('w-hq', ['test'], 'healthy', true), { ...h('spot-x1', ['test']), preemptible: true }, { ...h('w-e', ['test']), tags: ['billing:spot'] }, h('w-d', ['gate'])] };
  expect(meshPeersFromWorld(['gate', 'test'], facts as never)).toEqual(['w-a', 'w-d']);
});

// ── standing duty (대표 12-04 06:39 · 06:41 · 07:02) ──
const NOW = new Date('2026-12-15T01:00:00Z');
const sustainedPressure = { at: NOW.toISOString(), pressureOn: true, sustained: true, why: 'sustained wait', onDemandStartAllowed: false };
const facts = (over: Record<string, unknown> = {}) => ({ at: NOW.toISOString(), autoscale: null, monthSpendUsd: 0, load: {}, leases: [], demand: null, runRateUsd: 0, hoursLeft: 400, spotMonthUsd: 0, ...over });
const worker = (host: string, state: string, launchedAt: string, hourlyUsd = 0.213) => ({ host, offerId: 'aws-spot-r8g-2xl-c', provider: 'aws' as const, market: 'spot' as const,
  region: 'r', zone: 'z', type: 'r8g.2xlarge', instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd, state: state as 'ready', launchedAt, stateAt: launchedAt });

test('the floor (approved pilot 2) launches with no pressure and keeps idle workers; above it, idle ones retire', () => {
  const p = loadSpotPolicy();
  expect(guardSpot(emptyFleet(), facts() as never, p, NOW).map(c => [c.action, c.allowed])).toEqual([['launch', true]]);
  const two = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z'), worker('spot-b', 'ready', '2026-12-15T00:10:00Z')] };
  two.workers.forEach(w => { (w as { idleSince?: string }).idleSince = '2026-12-14T23:00:00Z'; });
  expect(guardSpot(two, facts({ load: { 'spot-a': 0, 'spot-b': 0 } }) as never, p, NOW)).toEqual([]);
  const three = { ...emptyFleet(), workers: [...two.workers, worker('spot-c', 'ready', '2026-12-15T00:20:00Z')] };
  three.workers.forEach(w => { (w as { idleSince?: string }).idleSince = '2026-12-14T23:00:00Z'; });
  expect(guardSpot(three, facts({ load: { 'spot-a': 0, 'spot-b': 0, 'spot-c': 0 } }) as never, p, NOW).map(c => `${c.action}:${c.host}`)).toEqual(['retire:spot-a']);
});

test('with a synthetic $12 floor cap: a third floor slot would not fit, a pace breach never retires the floor', () => {
  const p = { ...r8gOnly(loadSpotPolicy()), fleet: { ...loadSpotPolicy().fleet, minWorkers: 3, floorDailyCapUsd: 12 } };
  const two = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z', 0.26), worker('spot-b', 'ready', '2026-12-15T00:10:00Z', 0.26)] };
  // (0.26 + 0.26 + the cheapest cap 0.35) × 24 = 20.88 > 12
  expect(guardSpot(two, facts({ load: { 'spot-a': 1, 'spot-b': 1 } }) as never, p, NOW).map(c => c.deny)).toEqual(['floor cap: $20.88/day > $12/day']);
  const p2 = at3m(r8gOnly(loadSpotPolicy()));
  expect(guardSpot(two, facts({ load: { 'spot-a': 1, 'spot-b': 1 }, runRateUsd: 8.12 }) as never, p2, NOW).map(c => [c.action, c.allowed, c.deny])).toEqual([['launch', false, 'runaway: budget pace $3456 > $2143']]);
});

test('budget pace: above the floor a launch is denied at month end over budget, and a breach shrinks the newest worker', () => {
  const p = at3m(r8gOnly(loadSpotPolicy()));
  const two = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z'), worker('spot-b', 'ready', '2026-12-15T00:10:00Z')] };
  const slots = { stages: { test: { cap: 7, blocked: 'host-room', kpi: { waitPerSlot: 12 } } } };
  const d = demandExtra(slots, p, 3)!;
  // (12 − 2) × 7 = 70 queued beyond target · × 3 min ÷ (3 slots × 30 min) = 2.33 → 3
  expect([d.extra, d.why]).toEqual([3, 'test 12/slot × cap 7 · gate 3분 → +3']);
  // pace = 0 + 0 + (4 + 0.426 + 0.35) × 400 = 1910.4 ≤ 2142.86 → allowed
  expect(guardSpot(two, facts({ load: { 'spot-a': 1, 'spot-b': 1 }, demand: d, autoscale: sustainedPressure, runRateUsd: 4 }) as never, p, NOW).map(c => [c.action, c.allowed, c.deny ?? null])).toEqual([['launch', true, null]]);
  // 5 $/h on-demand: (5 + 0.426) × 400 = 2170.4 > 2142.86 before any new launch.
  expect(guardSpot(two, facts({ load: { 'spot-a': 1, 'spot-b': 1 }, demand: d, runRateUsd: 5 }) as never, p, NOW).map(c => c.deny)).toEqual(['runaway: budget pace $2170 > $2143']);
  const three = { ...emptyFleet(), workers: [...two.workers, worker('spot-c', 'ready', '2026-12-15T00:20:00Z')] };
  expect(guardSpot(three, facts({ load: { 'spot-a': 1, 'spot-b': 1, 'spot-c': 1 }, placed: {}, desk: {}, runRateUsd: 6 }) as never, p, NOW)[0]).toEqual(
    { action: 'retire', host: 'spot-b', allowed: true, why: 'budget pace $2656 > $2143 (월 3000000원) — shrink' });
  // SPOT-JOIN-GRACE: spot-c turned ready inside fleet.idle.join_grace_min → the shrink takes the newest worker past it · grace 0 = the newest
  expect(guardSpot(three, facts({ load: { 'spot-a': 1, 'spot-b': 1, 'spot-c': 1 }, placed: {}, desk: {}, runRateUsd: 6 }) as never,
    { ...p, fleet: { ...p.fleet, joinGraceMin: 0 } }, NOW)[0]?.host).toBe('spot-c');
  expect(paceUsd(facts({ runRateUsd: null }) as never, three)).toBeNull();
});

test('SPOT-IMPL-CEILING-DEMAND: a stage at its ceiling counts only where the policy lists «ceiling» (impl) — never for land/test', () => {
  const p = loadSpotPolicy();
  expect(p.demand.stages.find(s => s.stage === 'impl')!.blocked).toEqual(['host-room', 'ceiling']);
  expect(p.demand.stages.find(s => s.stage === 'test')!.blocked).toEqual(['host-room']);
  // the live shape of 12-06 03:20Z: impl 31.25/slot at ceiling 16 → demand (sim scene «pressure → scale-out»)
  const live = { stages: { impl: { cap: 16, blocked: 'ceiling', kpi: { waitPerSlot: 31.25 } }, land: { cap: 5, blocked: 'ceiling', kpi: { waitPerSlot: 9 } } } };
  const d = demandExtra(live, p, 1.5)!;
  expect(d.extra).toBe(8);   // (31.25 − 2) × 16 × 1.5 ÷ (3 × 30) = 7.8 → 8 · land «ceiling» adds nothing
  expect(d.why).toBe('impl 31.25/slot × cap 16 · gate 1.5분 → +8');
  // idle (no wait) → no demand (sim scene «idle → scale-in» rides the guard's idle rule)
  expect(demandExtra({ stages: { impl: { cap: 16, blocked: 'ceiling', kpi: { waitPerSlot: 0 } } } }, p, 1.5)).toEqual({ extra: 0, why: 'no stage waiting on host room' });
  expect(() => parseSpotPolicy(readFileSync(spotPolicyPath(), 'utf8').replace('blocked: [host-room, ceiling]', 'blocked: []'))).toThrow(/blocked must be a non-empty list/);
});

test('gate time couples the pool: a faster gate wants fewer workers for the same queue', () => {
  const p = loadSpotPolicy();
  const slots = { stages: { land: { cap: 7, blocked: 'host-room', kpi: { waitPerSlot: 12 } }, impl: { cap: 16, blocked: 'host-room', kpi: { waitPerSlot: 21.27 } } } };
  // SPOT-IMPLEMENT-ROLE: impl is on — its host-room queue adds workers too (max_workers ⊕ budget pace still cap the pool)
  expect(demandExtra(slots, p, 3)).toEqual({ extra: 14, tscDemand: true, why: 'land 12/slot × cap 7 · gate 3분 → +3 · impl 21.27/slot × cap 16 · gate 3분 → +11' });
  expect(demandExtra(slots, p, 0.6)).toEqual({ extra: 4, tscDemand: true, why: 'land 12/slot × cap 7 · gate 0.6분 → +1 · impl 21.27/slot × cap 16 · gate 0.6분 → +3' });
  expect(demandExtra(null, p)).toBeNull();
  const now = Date.parse('2026-12-04T00:00:00Z');
  expect(gateMinutes([{ mtimeMs: now - 3_600_000, minutes: 3 }, { mtimeMs: now - 600_000, minutes: 1.8 }, { mtimeMs: now - 3 * 3_600_000, minutes: 9 }, { mtimeMs: now, minutes: 'x' }], 2, new Date(now))).toBe(2.4);
  expect(gateMinutes([], 2, new Date(now))).toBeNull();
});

test('hours left in the KST month', () => {
  expect(hoursLeftInMonth(new Date('2026-12-31T14:00:00Z'))).toBe(1);   // 23:00 KST on the last day
  expect(hoursLeftInMonth(new Date('2026-11-30T15:00:00Z'))).toBe(744);  // 00:00 KST 12-01 → 31 days
});

test('phases (CEO 07:11): HQ on a cloud VM = spot first · floor 2; HQ back home = local first · floor 0 · each CEO card raised once', async () => {
  const p = loadSpotPolicy();
  expect([phasePolicy(p, 'hq_on_cloud').fleet.minWorkers, phasePolicy(p, 'hq_on_cloud').launchWhen.requireOnDemandPoolExhausted]).toEqual([2, false]);
  expect([phasePolicy(p, 'hq_local').fleet.minWorkers, phasePolicy(p, 'hq_local').launchWhen.requireOnDemandPoolExhausted]).toEqual([0, true]);
  expect(phasePolicy(p, null).fleet.minWorkers).toBe(2);
  const root = tmp(); const raised: string[] = []; const posts: string[] = [];
  spawnSync('mkdir', ['-p', join(root, 'spot-workers')]);
  writeFileSync(join(root, 'spot-workers', 'facts.json'), JSON.stringify(facts({ phase: 'hq_local', runRateUsd: 4.36 })));
  const d = { root, now: NOW, policy: p, raiseCard: (c: { key: string }) => { raised.push(c.key); return true; }, post: (_f: string, _t: string, b: string) => { posts.push(b); return true; } };
  const { runSpotNode } = await import('./spot-workers');
  await runSpotNode('status', d as never); await runSpotNode('status', d as never);
  expect(raised).toEqual(['stop-cloud-hq', 'delete-replaced-disks']);
  expect([posts.length, posts[0]!.endsWith('국면 hq_local · CEO 카드 stop-cloud-hq,delete-replaced-disks'), posts[1]!.endsWith('국면 hq_local')]).toEqual([2, true, true]);
});

test('step-down (CEO 07:15/07:17): no step on the clock alone — held ≥ 1 h · landings · gate wait · local room; most expensive / reserved first', () => {
  const plan = loadSpotPolicy().stepdown!;
  const led = { startedAt: '2026-12-04T00:00:00Z', step: 0, stepAt: '2026-12-04T00:00:00Z', base: { landedPerH: 10, waitP50: 20 }, draining: {}, stopped: [], holds: [] };
  const at = (h: number) => new Date(Date.parse('2026-12-04T00:00:00Z') + h * 3_600_000);
  expect(stepDecision(plan, led, at(0.5), { landedLastH: 12, landedPerH: 10, waitP50: 20, localLoad: 0.5 })).toEqual({ choice: 'stay', to: 0, why: 'step 0 held 0.5/1h' });
  expect(stepDecision(plan, led, at(2), { landedLastH: 8, landedPerH: 10, waitP50: 20, localLoad: 0.5 }).why).toBe('landed 8/h < 0.9 × base 10/h — hold');
  expect(stepDecision(plan, led, at(2), { landedLastH: 10, landedPerH: 10, waitP50: 26, localLoad: 0.5 }).why).toBe('gate wait p50 26 > 1.25 × base 20 — hold');
  expect(stepDecision(plan, led, at(2), { landedLastH: 10, landedPerH: 10, waitP50: 20, localLoad: 1.4 }).why).toBe('local load/cpu 1.4 > 1 — local hosts full, hold');
  expect(stepDecision(plan, led, at(2), { landedLastH: 10, landedPerH: 10, waitP50: 20, localLoad: 0.5 }).choice).toBe('advance');
  expect(stepDecision(plan, { ...led, step: 4 }, at(9), { landedLastH: 10, landedPerH: 10, waitP50: 20, localLoad: 0.5 }).why).toBe('last step 4');
  const vm = (host: string, usd: number, o: Partial<{ protect: boolean; provider: string; status: string; inMap: boolean }> = {}) => ({ host, status: 'running', hourlyUsd: usd, inMap: true, protect: false, provider: 'gcp', ...o });
  expect(onDemandWorkers([vm('w-a', 1.28, { provider: 'aws' }), vm('w-b', 1.87), vm('hq', 2), vm('keep', 0.25, { protect: true }), vm('win', 0.42, { provider: 'azure' }), vm('off', 1, { status: 'stopped' }), vm('fleet-x', 0.2)], ['hq'], new Set(['fleet-x'])).map(v => v.host))
    .toEqual(['w-b', 'w-a']);
});

test('spots are fleet pool workers (CEO 12-04): ready ones = preemptible child-harness join rows · written with the ledger · the pool reads this file', () => {
  expect(loadFleetPoolPolicy().joinFile).toBe(`RES/graph-state/spot-workers/${POOL_BODIES_FILE}`);
  const f = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z'), worker('spot-b', 'draining', '2026-12-15T00:00:00Z'), worker('spot-c', 'onboarding', '2026-12-15T00:00:00Z')] };
  expect(poolBodies(f)).toEqual([{ id: 'spot-a/child-harness', kind: 'child-harness', host: 'spot-a', universe: 'prod', preemptible: true }]);
  const root = mkdtempSync(join(tmpdir(), 'spot-pool-'));
  try {
    saveFleet({ root, now: NOW }, f);
    expect(readFileSync(join(root, 'spot-workers', POOL_BODIES_FILE), 'utf8')).toContain('"host": "spot-a"');
    f.workers[0]!.state = 'retired' as never; saveFleet({ root, now: NOW }, f);
    expect(readFileSync(join(root, 'spot-workers', POOL_BODIES_FILE), 'utf8')).not.toContain('spot-a');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('load alone does not deny expansion · jobs per spot = its pregate receipts since launch', () => {
  const p = loadSpotPolicy();
  const two = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z'), worker('spot-b', 'ready', '2026-12-15T00:10:00Z')] };
  const want = { demand: { extra: 3, why: 'test wait 9 > 2' }, autoscale: sustainedPressure };
  expect(guardSpot(two, facts({ ...want, load: { 'spot-a': 1, 'spot-b': 0.05 } }) as never, p, NOW).map(c => [c.action, c.allowed])).toEqual([['launch', true]]);
  expect(guardSpot(two, facts({ ...want, load: { 'spot-a': 1, 'spot-b': 1 } }) as never, p, NOW).map(c => [c.action, c.allowed])).toEqual([['launch', true]]);
  const at = Date.parse('2026-12-15T00:05:00Z');
  expect(jobsByHost([{ name: '42589-abc-spot-a', mtimeMs: at }, { name: '42590-def-spot-a', mtimeMs: at - 3_600_000 }, { name: '42591-123-gcp4', mtimeMs: at }, { name: '42592-9-spot-b', mtimeMs: at + 600_000 }], two.workers))
    .toEqual({ 'spot-a': 1, 'spot-b': 1 });
});

test('zone spread (12-04 live: both pilots in one zone were reclaimed together): a lately preempted zone goes last, then the fuller zone', () => {
  const p = r8gOnly(loadSpotPolicy());
  const prices = { 'aws-spot-r8g-2xl-c': 0.213, 'aws-spot-r8g-2xl-a': 0.26, 'aws-spot-r8g-2xl-b': 0.259 };
  const base = { prices, onDemand: { 'r8g.2xlarge': 0.56848 }, hold: null, spentUsd: 0 };
  const ids = (x: { usable: Array<{ offer: { id: string } }> }) => x.usable.map(u => u.offer.id).filter(i => i.startsWith('aws-spot'));
  expect(ids(rankOffers(p, base))).toEqual(['aws-spot-r8g-2xl-c', 'aws-spot-r8g-2xl-b', 'aws-spot-r8g-2xl-a']);   // price
  expect(ids(rankOffers(p, { ...base, liveByZone: { 'ap-northeast-2c': 1 } }))).toEqual(['aws-spot-r8g-2xl-b', 'aws-spot-r8g-2xl-a', 'aws-spot-r8g-2xl-c']);
  expect(ids(rankOffers(p, { ...base, preemptedZones: new Set(['ap-northeast-2c']) }))).toEqual(['aws-spot-r8g-2xl-b', 'aws-spot-r8g-2xl-a', 'aws-spot-r8g-2xl-c']);
});

test('capacity-optimized (08:03 live: r8g.2xlarge placement score 1/10 everywhere): the cloud score ranks first, then cool zone, spread, price', () => {
  const p = loadSpotPolicy();
  const prices = Object.fromEntries(p.offers.filter(o => o.market === 'spot' && o.provider === 'aws').map(o => [o.id, 0.2]));
  prices['aws-spot-m7g-2xl-d'] = 0.13;
  const scores = Object.fromEntries(Object.keys(prices).map(id => [id, id.includes('r8g') ? 1 : 3]));
  const r = rankOffers(p, { prices, onDemand: { 'r8g.2xlarge': 0.56848, 'm7g.2xlarge': 0.4, 'r7g.2xlarge': 0.5, 'm8g.2xlarge': 0.45, 'c8g.2xlarge': 0.38 }, hold: null, spentUsd: 0, scores });
  const ids = r.usable.map(u => u.offer.id);
  expect(ids[0]).toBe('aws-spot-m7g-2xl-d');                                  // score 3 · cheapest
  expect(ids.indexOf('aws-spot-r8g-2xl-c')).toBeGreaterThan(ids.indexOf('aws-spot-c8g-2xl-a'));   // score 1 after every score 3
});

test('mass hold = different pools reclaimed together; one pool reclaimed at once is not a region-wide hold', () => {
  const p = loadSpotPolicy();
  const now = new Date('2026-12-04T00:00:00Z');
  const w = (host: string, type: string, zone: string) => ({ ...worker(host, 'gone', '2026-12-03T23:40:00Z'), type, zone });
  const samePool = { ...emptyFleet(), workers: [w('s1', 'r8g.2xlarge', 'ap-northeast-2c'), w('s2', 'r8g.2xlarge', 'ap-northeast-2c')],
    preemptions: [{ host: 's1', at: '2026-12-03T23:55:00Z', source: 'cloud' }, { host: 's2', at: '2026-12-03T23:55:00Z', source: 'cloud' }] };
  expect(massHold(samePool, p, now)).toBeNull();
  const twoPools = { ...samePool, workers: [w('s1', 'r8g.2xlarge', 'ap-northeast-2c'), w('s2', 'm7g.2xlarge', 'ap-northeast-2a')] };
  expect(massHold(twoPools, p, now)).toBe('mass preemption (2 pools in 30분) — spot held to 2026-12-04T00:55:00.000Z');
});

test('SPOT-JOIN-HQ-KEY: the actuator refuses a launch before any cloud call when the HQ key pair is missing', () => {
  const home = mkdtempSync(join(tmpdir(), 'spot-key-'));
  try {
    // the actuator pins PATH to $HOME/.bun/bin first — fake clouds there record every call
    const bin = join(home, '.bun', 'bin');
    spawnSync('mkdir', ['-p', bin]);
    for (const c of ['aws', 'gcloud', 'eln']) { writeFileSync(join(bin, c), `#!/bin/bash\necho "${c} $*" >> "${home}/calls.log"\n`); spawnSync('chmod', ['+x', join(bin, c)]); }
    const act = join(import.meta.dir, '..', '..', 'scripts', 'res', 'spot-actuator.sh');
    const offer = (key: string) => JSON.stringify({ provider: 'aws', market: 'spot', region: 'ap-northeast-2', zone: 'ap-northeast-2a', type: 'm7g.2xlarge', imageFamily: 'golden-aws', sshKey: key, joinBucket: 'b', joinKeySecret: 'SIM_KEY', tailnetTag: 'tag:sim' });
    const r = spawnSync('bash', [act, 'launch', 'spot-aws-test-k3y', offer(join(home, 'no-such-key'))], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(r.status).toBe(2);
    expect(r.stdout).toContain('missing');
    expect(() => readFileSync(join(home, 'calls.log'), 'utf8')).toThrow();   // no cloud / secret call was made
    // with a key pair present the launch goes past the guard (it reaches the secret door — the fake eln answers nothing)
    writeFileSync(join(home, 'k'), 'x'); writeFileSync(join(home, 'k.pub'), 'ssh-ed25519 AAAA test');
    const r2 = spawnSync('bash', [act, 'launch', 'spot-aws-test-k3y', offer(join(home, 'k'))], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(r2.stdout).not.toContain('missing on');
    expect(readFileSync(join(home, 'calls.log'), 'utf8')).toContain('eln secret env');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('SPOT-CATCHUP-TO-HQ: catch-up moves an old golden-image eln to the HQ commit · no HQ commit = check only', () => {
  const p = loadSpotPolicy();
  const sha = '91b5660089593eec2a6b5974ac8925f20f34b71c';
  expect(catchupArg(p, sha)).toMatchObject({ wantSha: sha, sourceDir: 'source/elanous-ready', aptPackages: ['ripgrep', 'zsh'] });
  const { nativePackages, repoPaths, checkoutScript } = catchupArg(p, null);
  expect(checkoutScript).toContain('git clone');
  expect(repoPaths).toContain(loadFleetConductorPolicy().placement.remoteRepo.replace(/^~\//, ''));
  expect(nativePackages).toContain('node-pty@^1.1.0');
  const checkOnly: ReturnType<typeof catchupArg> = { nativePackages, repoPaths, checkoutScript, aptPackages: ['ripgrep', 'zsh'],
    ...(p.onboard.gitIdentity ? { gitIdentity: p.onboard.gitIdentity } : {}) };
  expect(p.onboard.gitIdentity?.email).toContain('@');   // RESOURCE-READINESS-CONTRACT: catch-up carries the commit identity
  expect(catchupArg(p, null)).toEqual(checkOnly);
  expect(catchupArg(p, 'not-a-sha')).toEqual(checkOnly);
  expect(catchupArg({ ...p, onboard: { ...p.onboard, catchupSourceDir: null } }, sha)).toEqual(checkOnly);
  // the actuator: a worker already at the commit passes without touching the checkout; an older one runs the update, then must match
  const home = mkdtempSync(join(tmpdir(), 'spot-cu-'));
  try {
    const bin = join(home, '.bun', 'bin'); spawnSync('mkdir', ['-p', bin]);
    const state = join(home, 'ver');
    writeFileSync(state, '0.4.1-dev.0 261130_0742 ca0edd9d644ec5faea0991c0c54837edd2dfc2bb');
    // fake ssh: «eln --version» answers the state file; the update command flips it to the wanted commit and logs itself
    writeFileSync(join(bin, 'ssh'), `#!/bin/bash\ncmd="\${@: -1}"\nif [[ $cmd == "eln --version" ]]; then cat "${state}"; elif [[ $cmd == *spot/packages-missing* ]]; then :; elif [[ $cmd == "unshare -rn true"* ]]; then echo "$cmd" >> "${home}/userns.log"; else echo "$cmd" >> "${home}/ssh.log"; echo "0.4.6-dev.0 x ${sha}" > "${state}"; fi\n`);
    spawnSync('chmod', ['+x', join(bin, 'ssh')]);
    const act = join(import.meta.dir, '..', '..', 'scripts', 'res', 'spot-actuator.sh');
    const r = spawnSync('bash', [act, 'version', 'spot-aws-x', JSON.stringify({ wantSha: sha, sourceDir: 'source/elanous-ready' })], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(sha);
    expect(readFileSync(join(home, 'ssh.log'), 'utf8')).toContain(`git checkout -q --detach ${sha}`);
    // SPOT-SIM-USERNS: the sim network sandbox probe runs on every version check (not an update)
    expect(readFileSync(join(home, 'userns.log'), 'utf8')).toContain('unshare -rn true');
    rmSync(join(home, 'ssh.log'));
    const again = spawnSync('bash', [act, 'version', 'spot-aws-x', JSON.stringify({ wantSha: sha, sourceDir: 'source/elanous-ready' })], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(again.status).toBe(0);
    expect(() => readFileSync(join(home, 'ssh.log'), 'utf8')).toThrow();   // already there → no update
    const bad = spawnSync('bash', [act, 'version', 'spot-aws-x', JSON.stringify({ wantSha: 'f'.repeat(40), sourceDir: 'x; rm -rf ~' })], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(bad.status).toBe(2);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('SPOT-CATCHUP-NO-ACTOR: the remote self-update names an actor (ACTOR → TRACK → guardian-spot) · a refusal reason reaches the die line', () => {
  const sha = '91b5660089593eec2a6b5974ac8925f20f34b71c';
  const home = mkdtempSync(join(tmpdir(), 'spot-cu-actor-'));
  try {
    const bin = join(home, '.bun', 'bin'); mkdirSync(bin, { recursive: true });
    const state = join(home, 'ver');
    const reset = () => writeFileSync(state, '0.4.1-dev.0 261130_0742 ca0edd9d644ec5faea0991c0c54837edd2dfc2bb');
    // fake ssh: «eln --version» answers the state file · the catch-up command is logged; it «installs» only when it carries an actor
    // (the rail ledger's rule), else it prints the live 12-14 refusal and fails
    writeFileSync(join(bin, 'ssh'), `#!/bin/bash\ncmd="\${@: -1}"\nif [[ $cmd == "eln --version" ]]; then cat "${state}"; elif [[ $cmd == "unshare -rn true"* || $cmd == *spot/packages-missing* ]]; then :; else echo "$cmd" >> "${home}/ssh.log"; if [[ $cmd == *"ELANOUS_ACTOR="* ]]; then echo "0.4.6-dev.0 x ${sha}" > "${state}"; else echo "self-update: rail ledger refused: no actor"; exit 1; fi; fi\n`);
    chmodSync(join(bin, 'ssh'), 0o755);
    const act = join(import.meta.dir, '..', '..', 'scripts', 'res', 'spot-actuator.sh');
    const offer = JSON.stringify({ wantSha: sha, sourceDir: 'source/elanous-ready' });
    const base: Record<string, string> = { ...process.env as Record<string, string>, HOME: home };
    delete base.ELANOUS_ACTOR; delete base.ELANOUS_TRACK;
    const run = (env: Record<string, string>) => { reset(); rmSync(join(home, 'ssh.log'), { force: true }); return spawnSync('bash', [act, 'version', 'spot-aws-x', offer], { encoding: 'utf8', env }); };
    const bare = run(base);
    expect(bare.status).toBe(0);
    expect(readFileSync(join(home, 'ssh.log'), 'utf8')).toContain('ELANOUS_ACTOR=guardian-spot eln self-update');
    expect(run({ ...base, ELANOUS_TRACK: 'OP' }).status).toBe(0);
    expect(readFileSync(join(home, 'ssh.log'), 'utf8')).toContain('ELANOUS_ACTOR=OP eln self-update');
    expect(run({ ...base, ELANOUS_ACTOR: 'GUARDIAN', ELANOUS_TRACK: 'OP' }).status).toBe(0);
    expect(readFileSync(join(home, 'ssh.log'), 'utf8')).toContain('ELANOUS_ACTOR=GUARDIAN eln self-update');
    // an unshaped actor never reaches the remote command line — it falls through to the next source
    expect(run({ ...base, ELANOUS_ACTOR: 'x; rm -rf ~', ELANOUS_TRACK: '' }).status).toBe(0);
    expect(readFileSync(join(home, 'ssh.log'), 'utf8')).toContain('ELANOUS_ACTOR=guardian-spot eln self-update');
    expect(readFileSync(join(home, 'ssh.log'), 'utf8')).not.toContain('rm -rf');
    // a refusal on the worker surfaces its reason in the failure (12-14: the bare «catch-up … failed» hid «no actor» for hours)
    writeFileSync(join(bin, 'ssh'), `#!/bin/bash\ncmd="\${@: -1}"\nif [[ $cmd == "eln --version" ]]; then cat "${state}"; elif [[ $cmd == *spot/packages-missing* ]]; then :; else echo "self-update: rail ledger refused: no actor"; exit 1; fi\n`);
    const refused = run(base);
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain('rail ledger refused: no actor');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('SPOT-GATE-MIRROR: catch-up prepares the remote pregate mirror (bare · HEAD=main) · a bad path is refused', () => {
  const p = loadSpotPolicy();
  expect(catchupArg(p, null, '~/mirror/elanous-agent.git')).toMatchObject({ aptPackages: ['ripgrep', 'zsh'], gateMirror: '~/mirror/elanous-agent.git' });
  const home = mkdtempSync(join(tmpdir(), 'spot-gm-'));
  try {
    const bin = join(home, '.bun', 'bin'); spawnSync('mkdir', ['-p', bin]);
    const remoteHome = join(home, 'remote');
    // fake ssh: runs the remote command locally with HOME = a scratch «remote» home (the mirror step is real git)
    writeFileSync(join(bin, 'ssh'), `#!/bin/bash\ncmd="\${@: -1}"\nif [[ $cmd == "eln --version" ]]; then echo "0.4.8-dev.0 x ${'a'.repeat(40)}"; elif [[ $cmd == "unshare -rn true"* ]]; then true; else mkdir -p "${remoteHome}"; HOME="${remoteHome}" bash -c "$cmd"; fi\n`);
    spawnSync('chmod', ['+x', join(bin, 'ssh')]);
    const act = join(import.meta.dir, '..', '..', 'scripts', 'res', 'spot-actuator.sh');
    const r = spawnSync('bash', [act, 'version', 'spot-aws-x', JSON.stringify({ gateMirror: '~/mirror/elanous-agent.git' })], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect([r.status, r.stderr.trim()]).toEqual([0, '']);
    const mirror = join(remoteHome, 'mirror', 'elanous-agent.git');
    expect(spawnSync('git', ['--git-dir', mirror, 'symbolic-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim()).toBe('refs/heads/main');
    expect(spawnSync('git', ['--git-dir', mirror, 'rev-parse', '--is-bare-repository'], { encoding: 'utf8' }).stdout.trim()).toBe('true');
    const again = spawnSync('bash', [act, 'version', 'spot-aws-x', JSON.stringify({ gateMirror: '~/mirror/elanous-agent.git' })], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(again.status).toBe(0);   // idempotent
    const bad = spawnSync('bash', [act, 'version', 'spot-aws-x', JSON.stringify({ gateMirror: '~/x; rm -rf ~' })], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(bad.status).toBe(2);
    // review #43972 must-fix 2: an existing NON-bare repository at the path is refused before anything is written (its HEAD stays)
    const work = join(remoteHome, 'work');
    spawnSync('git', ['init', '-q', '-b', 'dev', work]);
    const nonBare = spawnSync('bash', [act, 'version', 'spot-aws-x', JSON.stringify({ gateMirror: '~/work' })], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect(nonBare.status).toBe(1);
    expect(spawnSync('git', ['-C', work, 'symbolic-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim()).toBe('refs/heads/dev');
    // an existing bare mirror whose HEAD is not main is set to main (Terra #43972 r2) — its objects and refs are kept
    const blob = spawnSync('git', ['--git-dir', mirror, 'hash-object', '-w', '--stdin'], { input: 'kept', encoding: 'utf8' }).stdout.trim();
    spawnSync('git', ['--git-dir', mirror, 'update-ref', 'refs/keep/blob', blob]);
    spawnSync('git', ['--git-dir', mirror, 'symbolic-ref', 'HEAD', 'refs/heads/keep']);
    expect(spawnSync('bash', [act, 'version', 'spot-aws-x', JSON.stringify({ gateMirror: '~/mirror/elanous-agent.git' })], { encoding: 'utf8', env: { ...process.env, HOME: home } }).status).toBe(0);
    expect(spawnSync('git', ['--git-dir', mirror, 'symbolic-ref', 'HEAD'], { encoding: 'utf8' }).stdout.trim()).toBe('refs/heads/main');
    expect(spawnSync('git', ['--git-dir', mirror, 'rev-parse', 'refs/keep/blob'], { encoding: 'utf8' }).stdout.trim()).toBe(blob);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('SPOT-GATE-MIRROR-SEED: an empty mirror is seeded once from the worker checkout (main) · a mirror with refs is untouched', () => {
  const home = mkdtempSync(join(tmpdir(), 'spot-gm-seed-'));
  try {
    const bin = join(home, '.bun', 'bin'); spawnSync('mkdir', ['-p', bin]);
    const remoteHome = join(home, 'remote');
    writeFileSync(join(bin, 'ssh'), `#!/bin/bash\ncmd="\${@: -1}"\nif [[ $cmd == "eln --version" ]]; then echo "0.4.8-dev.0 x ${'a'.repeat(40)}"; elif [[ $cmd == "unshare -rn true"* ]]; then true; else mkdir -p "${remoteHome}"; HOME="${remoteHome}" bash -c "$cmd"; fi\n`);
    spawnSync('chmod', ['+x', join(bin, 'ssh')]);
    const repo = join(remoteHome, 'repo');
    spawnSync('git', ['init', '-q', '-b', 'main', repo]);
    spawnSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'one']);
    const head = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    const act = join(import.meta.dir, '..', '..', 'scripts', 'res', 'spot-actuator.sh');
    const arg = JSON.stringify({ gateMirror: '~/mirror/elanous-agent.git', repoDir: repo });
    const r = spawnSync('bash', [act, 'version', 'spot-aws-x', arg], { encoding: 'utf8', env: { ...process.env, HOME: home } });
    expect([r.status, r.stderr.trim()]).toEqual([0, '']);
    const mirror = join(remoteHome, 'mirror', 'elanous-agent.git');
    expect(spawnSync('git', ['--git-dir', mirror, 'rev-parse', 'refs/heads/main'], { encoding: 'utf8' }).stdout.trim()).toBe(head);
    // a second commit in the checkout does not move a mirror that already has refs
    spawnSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'two']);
    expect(spawnSync('bash', [act, 'version', 'spot-aws-x', arg], { encoding: 'utf8', env: { ...process.env, HOME: home } }).status).toBe(0);
    expect(spawnSync('git', ['--git-dir', mirror, 'rev-parse', 'refs/heads/main'], { encoding: 'utf8' }).stdout.trim()).toBe(head);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('spot catch-up prepares an empty home before native install and passes the first batch probe', async () => {
  const home = tmp();
  mkdirSync(join(home, 'bin'));
  workerFixture(home);
  for (const name of ['gh', 'codex']) writeFileSync(join(home, name), '#!/bin/sh\nexit 0', { mode: 0o755 });
  const out = join(home, '.local/share/elanous/current/node_modules/elanous/apps/pwa/out');
  mkdirSync(out, { recursive: true }); writeFileSync(join(out, 'index.html'), 'page');
  const origin = join(home, 'origin');
  const url = loadFleetConductorPolicy().placement.repoUrl;
  const env = {
    HOME: home, ELANOUS_SEAT_STATE: home, PATH: home + ':' + process.env.PATH, ELANOUS_CLOUD_CLI_DIR: home,
    GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${origin}.insteadOf`, GIT_CONFIG_VALUE_0: url,
  };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: home, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main', origin);
  writeFileSync(join(origin, 'package.json'), '{"name":"fixture","private":true}');
  writeFileSync(join(origin, 'bun.lock'), 'lock');
  git('-C', origin, 'add', 'package.json', 'bun.lock');
  git('-C', origin, '-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'seed');
  mkdirSync(join(home, 'addon'));
  writeFileSync(join(home, 'addon/package.json'), '{"name":"fixture-addon","version":"1.0.0"}');
  writeFileSync(join(home, 'eln'), '#!/bin/sh\necho aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n', { mode: 0o700 });
  // Run the remote scripts locally. Supply an offline package at the SSH boundary and
  // acknowledge the image's OS checks without running privileged commands on the test host.
  writeFileSync(join(home, 'ssh'), `#!/bin/bash
cd "$HOME" || exit 1
cmd="\${@: -1}"
case "$cmd" in
  "dpkg -s "*|"unshare -rn "*) exit 0 ;;
esac
bun() { [ "$1" = install ] && return 0; "$REAL_BUN" "$1" "$2" "$3" "$HOME/addon" || return; for p in "\${@:4}"; do mkdir -p "node_modules/\${p%@*}" && : > "node_modules/\${p%@*}/index.js"; done; }
export -f bun
exec bash -c "$cmd"
`, { mode: 0o700 });
  const host = 'spot-sim';
  const repo = join(home, 'fleet-repo');
  expect(existsSync(repo)).toBe(false);
  const result = await catchupStep({
    policy: loadSpotPolicy(),
    spot(step: string, target: string, offer: unknown) {
      return spawnSync('bash', ['scripts/res/spot-actuator.sh', step, target, JSON.stringify(offer)],
        { encoding: 'utf8', env: { ...env, REAL_BUN: process.execPath } });
    },
  } as unknown as SpotDeps, host);
  expect(result.status, result.stderr).toBe(0);
  expect(existsSync(join(home, 'source/elanous-ready/.git/elanous-source-tree-managed'))).toBe(true);
  expect(existsSync(join(repo, 'node_modules/fixture-addon/package.json'))).toBe(true);
  expect(git('-C', repo, 'rev-parse', 'HEAD')).toBe(git('-C', origin, 'rev-parse', 'main'));
  let calls = 0;
  const remote = liveBatchRemote(url, 10000, {
    exec(argv) {
      calls++;
      return spawn('sh', ['-c', argv.at(-1)!.replace(/^bash -lc /, 'bash -c ')], { cwd: home, env });
    },
  });
  expect(await remote.ready(host)).toBe(true);
  expect(calls).toBe(1);
});

test('SPOT-GATE-MIRROR: an unreadable gate-remote config fails the catch-up step — never a silent skip (review #43972 must-fix 1)', async () => {
  const calls: string[] = [];
  const d = { policy: loadSpotPolicy(), gateMirror: () => { throw new Error('config.json: bad gateRemote'); },
    spot: (step: string) => { calls.push(step); return { status: 0, stdout: '{}', stderr: '' }; } } as unknown as SpotDeps;
  const r = await catchupStep(d, 'spot-aws-x');
  expect([r.status, r.stderr, calls]).toEqual([1, 'gate mirror config unreadable: config.json: bad gateRemote', []]);
});

test('BURST-UNTIL: the pace horizon ends at the burst window (a runtime fact file), then falls back to month end', () => {
  const p = loadSpotPolicy();
  expect(p.budget.burstFile).toBe('burst.json');
  const root = mkdtempSync(join(tmpdir(), 'spot-burst-'));
  try {
    expect(readBurstUntil(root, p)).toBeNull();
    spawnSync('mkdir', ['-p', join(root, 'spot-workers')]);
    writeFileSync(join(root, 'spot-workers', 'burst.json'), JSON.stringify({ until: '2026-12-15T00:00:00+09:00', by: 'OP', why: 'CEO 12-06 13:3x' }));
    const until = readBurstUntil(root, p);
    expect(until).toBe('2026-12-14T15:00:00.000Z');
    const now = new Date('2026-12-06T04:00:00.000Z');
    expect(paceHours(now, until)).toBe(203);                       // 12-06 13:00 → 12-15 00:00 KST
    expect(paceHours(now, null)).toBe(hoursLeftInMonth(now));
    expect(paceHours(new Date('2026-12-20T00:00:00.000Z'), until)).toBe(hoursLeftInMonth(new Date('2026-12-20T00:00:00.000Z')));
    // budget scene: 8 spot ($0.2/h) ⊕ aws2 ($1.28/h) on $384 spent — refused on the month pace, admitted inside the burst window
    const spent = 373 + 11; const rate = 0.357 + 1.28 + 8 * 0.2;
    expect(spent + rate * hoursLeftInMonth(now)).toBeGreaterThan(2143);
    expect(spent + rate * paceHours(now, until)).toBeLessThan(2143);
    writeFileSync(join(root, 'spot-workers', 'burst.json'), '{"until":"soon"}');
    expect(readBurstUntil(root, p)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('SPOT-STEPDOWN-NOOP-GOAL (12-06: 72/83 «goal not met» once the plan ended): every step-down tick writes stepdown-tick.json — the graph goal — and never touches stepdown.json on a no-op', async () => {
  const { runSpotNode, STEPDOWN_TICK_FILE } = await import('./spot-workers');
  const trig = readFileSync('graphs/triggers/guardian-spot-stepdown.yaml', 'utf8');
  expect(trig).toContain(`path: '{seatState}/RES/graph-state/spot-workers/${STEPDOWN_TICK_FILE}'`);
  const root = tmp(); spawnSync('mkdir', ['-p', join(root, 'spot-workers')]);
  const tick = () => JSON.parse(readFileSync(join(root, 'spot-workers', STEPDOWN_TICK_FILE), 'utf8'));
  // HQ home: the plan ended → none, but the tick is written
  writeFileSync(join(root, 'spot-workers', 'facts.json'), JSON.stringify(facts({ phase: 'hq_local' })));
  expect((await runSpotNode('stepdown', { root, now: NOW, policy: loadSpotPolicy() } as never)).outcome).toBe('none');
  expect(tick()).toEqual({ at: NOW.toISOString(), outcome: 'none', why: 'HQ home — the plan ended (phase hq_local)', step: null });
  expect(spawnSync('test', ['-e', join(root, 'spot-workers', 'stepdown.json')]).status).toBe(1);   // the plan in force is not invented
  // no plan at all → none, tick written
  const later = new Date(NOW.getTime() + 15 * 60_000);
  expect((await runSpotNode('stepdown', { root, now: later, policy: { ...loadSpotPolicy(), stepdown: null } } as never)).outcome).toBe('none');
  expect(tick()).toMatchObject({ at: later.toISOString(), outcome: 'none', why: 'no stepdown plan' });
  // plan running (HQ on cloud) → ok, tick carries the step
  writeFileSync(join(root, 'spot-workers', 'facts.json'), JSON.stringify(facts({ phase: 'hq_on_cloud' })));
  expect((await runSpotNode('stepdown', { root, now: later, policy: loadSpotPolicy() } as never)).outcome).toBe('ok');
  expect(tick()).toMatchObject({ outcome: 'ok', step: 0 });
});

test('watch starts eight probes concurrently and records the unanswered worker before its deadline', async () => {
  const root = tmp();
  const base = loadSpotPolicy();
  const policy = { ...base, watch: { ...base.watch, concurrency: 8, deadlineS: 0.5, writeReserveS: 0.3 } };
  const workers = Array.from({ length: 8 }, (_, i) => worker(`spot-${i}`, 'ready', NOW.toISOString()));
  saveFleet({ root, now: NOW }, { ...emptyFleet(), workers });
  const started: string[] = [];
  const ready = Promise.withResolvers<void>();
  const spotAsync: NonNullable<SpotDeps['spotAsync']> = async (step, host) => {
    if (step === 'notice') {
      started.push(host);
      if (started.length === workers.length) ready.resolve();
      if (host === 'spot-0') return new Promise(() => {});
      await ready.promise;
      return { status: 1, stdout: '', stderr: '' };
    }
    return { status: 0, stdout: '{"state":"running"}', stderr: '' };
  };
  const start = performance.now();
  const result = await nodeWatch({ root, now: NOW, policy, spotAsync } as SpotDeps);
  expect(performance.now() - start).toBeLessThan(policy.watch.deadlineS * 1000);
  expect(started).toHaveLength(8);
  expect(result).toMatchObject({ outcome: 'quiet', skipped: ['spot-0'] });
  expect(JSON.parse(readFileSync(join(root, 'spot-workers', 'watch-last.json'), 'utf8')).skipped).toEqual(['spot-0']);
});

test('SPOT-WATCH-RECLAIM-TIME-1 baseline: 13:17 reclaim observed at 16:30 blocks 16:48 spot offers on origin/main', async () => {
  const root = tmp();
  const basePolicy = loadSpotPolicy();
  const policy = { ...basePolicy, watch: { ...basePolicy.watch, concurrency: 4, deadlineS: 1, writeReserveS: 0.2 } };
  const reclaimedAt = '2026-12-08T13:17:00.000Z';
  const observedAt = new Date('2026-12-08T16:30:00.000Z');
  const offerCheckAt = new Date('2026-12-08T16:48:00.000Z');
  const launchedAt = '2026-12-08T12:00:00.000Z';
  // origin/main 441b6e6c5d7b3ea32ca3def0983b035fe3ef6138: spot-workers.ts matches this checkout byte-for-byte.
  // Replacing the ranked market assertion below with toContain('spot'), then running
  // bun test src/res-graphs/spot-workers.test.ts -t 'SPOT-WATCH-RECLAIM-TIME-1 baseline'
  // exited 1 with:
  // error: expect(received).toContain(expected)
  // Expected to contain: "spot"
  // Received: [ "on-demand" ]
  // 0 pass; 33 filtered out; 1 fail. The green characterization below records a bug, not a fix.
  // The simulated cloud reports only terminal state, not a reclaim timestamp.
  expect([(observedAt.getTime() - Date.parse(reclaimedAt)) / 60_000, (offerCheckAt.getTime() - observedAt.getTime()) / 60_000]).toEqual([193, 18]);

  saveFleet({ root, now: observedAt }, {
    ...emptyFleet(),
    workers: [
      { ...worker('spot-a', 'ready', launchedAt), offerId: 'aws-spot-r8g-2xl-a', zone: 'ap-northeast-2a' },
      { ...worker('spot-b', 'ready', launchedAt), offerId: 'aws-spot-r8g-2xl-b', zone: 'ap-northeast-2b' },
    ],
  });

  const spotAsync: NonNullable<SpotDeps['spotAsync']> = async (step) => {
    if (step === 'notice') return { status: 1, stdout: '', stderr: '' };
    if (step === 'cloud') {
      return {
        status: 0,
        stdout: JSON.stringify({ state: observedAt.getTime() >= Date.parse(reclaimedAt) ? 'terminated' : 'running', reason: 'Server.SpotInstanceTermination' }),
        stderr: '',
      };
    }
    return { status: 1, stdout: '', stderr: '' };
  };

  const watchResult = await nodeWatch({
    root,
    now: observedAt,
    policy,
    spotAsync,
    facts: { register() {}, retire() {} },
    meter() {},
  } as unknown as SpotDeps);

  expect((watchResult.gone as string[]).slice().sort()).toEqual(['spot-a', 'spot-b']);
  const fleet = loadFleet(root);
  // origin/main nodeWatch stamps noticeAt/preemptions[].at with d.now (16:30) rather than reclaimedAt (13:17).
  expect(fleet.preemptions.map(p => [p.host, p.at]).sort()).toEqual([
    ['spot-a', '2026-12-08T16:30:00.000Z'],
    ['spot-b', '2026-12-08T16:30:00.000Z'],
  ]);

  const hold = massHold(fleet, policy, offerCheckAt);
  expect(hold).toBe('mass preemption (2 pools in 30분) — spot held to 2026-12-08T17:30:00.000Z');

  const ranked = rankOffers(r8gOnly(basePolicy), {
    prices: { 'aws-spot-r8g-2xl-a': 0.2, 'aws-spot-r8g-2xl-b': 0.2, 'aws-spot-r8g-2xl-c': 0.2 },
    onDemand: { 'r8g.2xlarge': 0.56848 },
    hold,
    spentUsd: 0,
  });
  expect(ranked.usable.map(u => u.offer.market)).toEqual(['on-demand']);
  expect(ranked.skipped.filter(s => s.why === hold)).toHaveLength(5);
  const actualReclaimFleet = { ...fleet, preemptions: fleet.preemptions.map(p => ({ ...p, at: reclaimedAt, t: reclaimedAt })) };
  const actualReclaimHold = massHold(actualReclaimFleet, policy, offerCheckAt);
  expect(actualReclaimHold).toBeNull();
  const withoutHold = rankOffers(r8gOnly(basePolicy), {
    prices: { 'aws-spot-r8g-2xl-a': 0.2, 'aws-spot-r8g-2xl-b': 0.2, 'aws-spot-r8g-2xl-c': 0.2 },
    onDemand: { 'r8g.2xlarge': 0.56848 }, hold: actualReclaimHold, spentUsd: 0,
  });
  expect(withoutHold.usable.map(u => u.offer.id)).toEqual([
    'aws-spot-r8g-2xl-c', 'aws-spot-r8g-2xl-a', 'aws-spot-r8g-2xl-b', 'aws-od-r8g-2xl-b',
  ]);
  console.log('SPOT-WATCH-RECLAIM-TIME-1', JSON.stringify({
    reclaimedAt, observedAt: observedAt.toISOString(), offerCheckAt: offerCheckAt.toISOString(),
    recordedAt: fleet.preemptions.map(p => p.at), hold,
    usable: ranked.usable.map(u => u.offer.id),
    counterfactualHold: actualReclaimHold, counterfactualUsable: withoutHold.usable.map(u => u.offer.id),
  }));
});

test('SPOT-WATCH-RECLAIM-TIME-2: cloud transition and notice times become t while seenAt stays detection time, and hold uses only t', async () => {
  const root = tmp();
  const basePolicy = loadSpotPolicy();
  const policy = { ...basePolicy, watch: { ...basePolicy.watch, concurrency: 4, deadlineS: 1, writeReserveS: 0.2 } };
  const reclaimedAt = '2026-12-08T13:17:00.000Z';
  const observedAt = new Date('2026-12-08T16:30:00.000Z');
  const offerCheckAt = new Date('2026-12-08T16:48:00.000Z');
  const launchedAt = '2026-12-08T12:00:00.000Z';

  saveFleet({ root, now: observedAt }, {
    ...emptyFleet(),
    workers: [
      { ...worker('spot-a', 'ready', launchedAt), offerId: 'aws-spot-r8g-2xl-a', zone: 'ap-northeast-2a' },
      { ...worker('spot-b', 'ready', launchedAt), offerId: 'aws-spot-r8g-2xl-b', zone: 'ap-northeast-2b' },
      { ...worker('spot-c', 'ready', launchedAt), offerId: 'gcp-spot-c2d-16-c', provider: 'gcp', zone: 'asia-northeast3-c', type: 'c2d-highcpu-16' },
    ],
  });

  const spotAsync: NonNullable<SpotDeps['spotAsync']> = async (step, host) => {
    if (step === 'notice' && host === 'spot-a') {
      return {
        status: 0,
        stdout: JSON.stringify({ schema: 1, host: 'spot-a', reason: 'spot-preempt', source: 'aws-instance-action', noticeAt: reclaimedAt, goneBy: '2026-12-08T13:19:00.000Z' }),
        stderr: '',
      };
    }
    if (step === 'cloud' && host === 'spot-b') {
      return {
        status: 0,
        stdout: JSON.stringify({ state: 'terminated', transitionTime: reclaimedAt, reason: 'Server.SpotInstanceTermination' }),
        stderr: '',
      };
    }
    if (step === 'cloud' && host === 'spot-c') {
      return {
        status: 0,
        stdout: JSON.stringify({ state: 'terminated', lastStopTimestamp: reclaimedAt, reason: 'Preempted' }),
        stderr: '',
      };
    }
    return { status: 1, stdout: '', stderr: '' };
  };

  await nodeWatch({
    root,
    now: observedAt,
    policy,
    spotAsync,
    facts: { register() {}, retire() {} },
    meter() {},
  } as unknown as SpotDeps);

  const fleet = loadFleet(root);
  expect(fleet.preemptions.slice().sort((a, b) => a.host.localeCompare(b.host))).toEqual([
    { host: 'spot-a', at: reclaimedAt, t: reclaimedAt, seenAt: '2026-12-08T16:30:00.000Z', source: 'aws-instance-action', timeSource: 'notice' },
    { host: 'spot-b', at: reclaimedAt, t: reclaimedAt, seenAt: '2026-12-08T16:30:00.000Z', source: 'cloud-api:terminated:Server.SpotInstanceTermination', timeSource: 'cloud' },
    { host: 'spot-c', at: reclaimedAt, t: reclaimedAt, seenAt: '2026-12-08T16:30:00.000Z', source: 'cloud-api:terminated:Preempted', timeSource: 'cloud' },
  ]);

  // Policy hold uses only t (13:17), so by 16:48 no hold is active even though seenAt is 16:30.
  expect(massHold(fleet, policy, offerCheckAt)).toBeNull();
  // Seen-only rows without t/at never trigger policy hold; policy window around 13:17 uses only t.
  const seenOnlyFleet = {
    ...fleet,
    preemptions: [
      { host: 'spot-a', seenAt: '2026-12-08T16:30:00.000Z', source: 'cloud' },
      { host: 'spot-b', seenAt: '2026-12-08T16:30:00.000Z', source: 'cloud' },
    ],
  };
  expect(massHold(seenOnlyFleet, policy, offerCheckAt)).toBeNull();
  expect(massHold(fleet, policy, new Date('2026-12-08T13:45:00.000Z'))).toBe('mass preemption (3 pools in 30분) — spot held to 2026-12-08T14:17:00.000Z');
});

test('SPOT-WATCH-RECLAIM-TIME-2: missing cloud reclaim time falls back to t=seenAt with source=seen', async () => {
  const root = tmp();
  const basePolicy = loadSpotPolicy();
  const policy = { ...basePolicy, watch: { ...basePolicy.watch, concurrency: 4, deadlineS: 1, writeReserveS: 0.2 } };
  const observedAt = new Date('2026-12-08T16:30:00.000Z');
  const launchedAt = '2026-12-08T12:00:00.000Z';

  saveFleet({ root, now: observedAt }, {
    ...emptyFleet(),
    workers: [
      { ...worker('spot-a', 'ready', launchedAt), offerId: 'aws-spot-r8g-2xl-a', zone: 'ap-northeast-2a' },
      { ...worker('spot-b', 'ready', launchedAt), offerId: 'aws-spot-r8g-2xl-b', zone: 'ap-northeast-2b' },
    ],
  });

  const spotAsync: NonNullable<SpotDeps['spotAsync']> = async (step) =>
    step === 'cloud'
      ? { status: 0, stdout: JSON.stringify({ state: 'terminated', reason: 'Server.SpotInstanceTermination' }), stderr: '' }
      : { status: 1, stdout: '', stderr: '' };

  await nodeWatch({
    root,
    now: observedAt,
    policy,
    spotAsync,
    facts: { register() {}, retire() {} },
    meter() {},
  } as unknown as SpotDeps);

  const fleet = loadFleet(root);
  expect(fleet.preemptions.slice().sort((a, b) => a.host.localeCompare(b.host))).toEqual([
    { host: 'spot-a', at: '2026-12-08T16:30:00.000Z', t: '2026-12-08T16:30:00.000Z', seenAt: '2026-12-08T16:30:00.000Z', source: 'seen', timeSource: 'seen' },
    { host: 'spot-b', at: '2026-12-08T16:30:00.000Z', t: '2026-12-08T16:30:00.000Z', seenAt: '2026-12-08T16:30:00.000Z', source: 'seen', timeSource: 'seen' },
  ]);
  expect(massHold(fleet, policy, new Date('2026-12-08T16:48:00.000Z'))).toBe(
    'mass preemption (2 pools in 30분) — spot held to 2026-12-08T17:30:00.000Z',
  );
});

test('SPOT-OD-FALLBACK-ERROR-EMPTY-1: explicit fixed launch retains evidence for exit 254 InsufficientInstanceCapacity', async () => {
  const root = tmp();
  const dir = join(root, 'spot-workers');
  mkdirSync(dir, { recursive: true });
  const at = NOW.toISOString();
  writeFileSync(join(dir, 'facts.json'), JSON.stringify({
    at,
    autoscale: { at, pressureOn: true, sustained: true, why: 'wait', onDemandStartAllowed: false },
    demand: { extra: 1, why: 'test wait' },
    monthSpendUsd: 0,
    runRateUsd: 0,
    spotMonthUsd: 0,
    hoursLeft: 400,
    load: {},
    rates: 'vm\tr8g.2xlarge\tap-northeast-2\tlinux\t0.56848\n',
    phase: 'hq_local',
    step: null,
    preempted: [],
    activeHost: null,
  }));

  const fakeActuator = join(root, 'fake-spot-actuator.sh');
  writeFileSync(fakeActuator, [
    '#!/bin/bash',
    'step=$1',
    'offer=${3:-"{}"}',
    'case "$step" in',
    '  price) echo \'{"usd":0.2}\'; exit 0 ;;',
    '  score) echo \'{"score":3}\'; exit 0 ;;',
    '  quota) echo \'{"pool":"od","available":100,"units":8}\'; exit 0 ;;',
    '  launch)',
    '    if grep -q \'"market":"on-demand"\' <<<"$offer"; then',
    '      echo "An error occurred (InsufficientInstanceCapacity) when calling the RunInstances operation: Insufficient capacity." >&2',
    '      exit 254',
    '    fi',
    '    echo "no stock: InsufficientInstanceCapacity" >&2',
    '    exit 4 ;;',
    '  *) echo "{}"; exit 0 ;;',
    'esac',
    '',
  ].join('\n'));
  chmodSync(fakeActuator, 0o755);

  const policy = r8gOnly(loadSpotPolicy());
  const prevActuator = process.env.ELANOUS_SPOT_ACTUATOR;
  process.env.ELANOUS_SPOT_ACTUATOR = fakeActuator;
  try {
    const live = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } });
    const deps: SpotDeps = {
      ...live,
      root,
      now: NOW,
      policy,
      ratesTsv: () => 'vm\tr8g.2xlarge\tap-northeast-2\tlinux\t0.56848\n',
      meter: () => {},
    };
    const res = await nodeLaunch({ ...deps, fixed: true }, policy.offers.find(o => o.market === 'on-demand')!);
    expect(res.outcome).toBe('fail');
    expect(res.tried).toEqual(['aws-od-r8g-2xl-b:254']);
    // Baseline evidence on origin/main: failure result and failure rows omit `error` and return the generic capacity fallback `why`.
    expect('error' in res).toBe(false);
    expect(res.why).toBe('no usable capacity within price, budget and quota');

    const workers = loadFleet(root).workers;
    const odWorker = workers.find(w => w.offerId === 'aws-od-r8g-2xl-b');
    expect(odWorker?.host.startsWith('fixed-')).toBe(true);
    expect(odWorker?.state).toBe('failed');
    expect(odWorker?.why).toContain('exit 254: An error occurred (InsufficientInstanceCapacity)');
    expect(odWorker ? ('error' in odWorker) : true).toBe(false);

    const failEvents = readFileSync(join(dir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>)
      .filter(ev => ev.kind === 'launch-fail');
    const odFailEvent = failEvents.find(ev => ev.offer === 'aws-od-r8g-2xl-b');
    expect(odFailEvent).toMatchObject({
      kind: 'launch-fail',
      offer: 'aws-od-r8g-2xl-b',
      exit: 254,
      tail: expect.stringContaining('InsufficientInstanceCapacity'),
    });
    expect(odFailEvent ? ('error' in odFailEvent) : true).toBe(false);
  } finally {
    if (prevActuator === undefined) delete process.env.ELANOUS_SPOT_ACTUATOR;
    else process.env.ELANOUS_SPOT_ACTUATOR = prevActuator;
  }
});

test('SPOT-RETIRE-ALL-DUE: a retire decision ends every retire the guard allowed this tick · a busy spot and a manual host stay one', async () => {
  const root = tmp(); const p = loadSpotPolicy(); const offerId = p.offers[0]!.id;
  const row = (host: string) => ({ ...worker(host, 'ready', '2026-12-15T00:00:00Z'), offerId, instanceId: `i-${host}` });
  saveFleet({ root, now: NOW }, { ...emptyFleet(), workers: [row('spot-a'), row('spot-b'), row('spot-c'), row('spot-busy')] });
  const dir = join(root, 'spot-workers');
  writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ ts: NOW.toISOString(), candidates: [
    { action: 'retire', host: 'spot-a', allowed: true, why: 'idle 31/30분' }, { action: 'retire', host: 'spot-b', allowed: true, why: 'idle 31/30분' },
    { action: 'retire', host: 'spot-c', allowed: true, why: 'idle 31/30분' }, { action: 'launch', host: null, allowed: false, deny: 'runaway', why: 'want 0' }] }));
  writeFileSync(join(dir, 'decision.json'), JSON.stringify({ ts: NOW.toISOString(), choice: 'retire', host: 'spot-a', decidedBy: 'jev' }));
  const terminated: string[] = [];
  const deps = { root, now: NOW, policy: p, facts: { register() {}, retire() {} }, meter() {},
    spot: (step: string, host: string) => { if (step === 'terminate') terminated.push(host); return { status: 0, stdout: '{}', stderr: '' }; } } as unknown as SpotDeps;
  expect((await runSpotNode('retire', deps)).done).toEqual(expect.arrayContaining(['spot-a', 'spot-b', 'spot-c']));
  expect(terminated.sort()).toEqual(['spot-a', 'spot-b', 'spot-c']);
  expect(loadFleet(root).workers.map(w => `${w.host}:${w.state}`)).toEqual(['spot-a:retired', 'spot-b:retired', 'spot-c:retired', 'spot-busy:ready']);
  // Manual retirement cannot bypass GUARDIAN.
  const root2 = tmp(); saveFleet({ root: root2, now: NOW }, { ...emptyFleet(), workers: [row('spot-a'), row('spot-b')] });
  mkdirSync(join(root2, 'spot-workers'), { recursive: true });
  writeFileSync(join(root2, 'spot-workers', 'candidates.json'), JSON.stringify({ ts: NOW.toISOString(), candidates: [{ action: 'retire', host: 'spot-b', allowed: true, why: 'idle' }] }));
  writeFileSync(join(root2, 'spot-workers', 'decision.json'), JSON.stringify({ ts: NOW.toISOString(), choice: 'retire', host: 'spot-b' }));
  const { runDrill } = await import('./spot-workers');
  terminated.length = 0;
  expect((await runDrill('drill-retire', { ...deps, root: root2 } as SpotDeps, 'spot-a')).outcome).toBe('error');
  expect(terminated).toEqual([]);
});

test('SPOT-ZOMBIE-BUSY: a spot running a capsule is not a zombie — absent from the registry ⊕ placed batch or load keeps it · a quiet one still retires', () => {
  const p = loadSpotPolicy();
  expect(p.fleet.zombieBusyLoadPerCpu).toBeGreaterThan(0); expect(p.fleet.zombieRespectPlaced).toBe(true);
  const fleet = () => ({ ...emptyFleet(), workers: [worker('spot-capsule', 'ready', '2026-12-15T00:00:00Z'), worker('spot-hot', 'ready', '2026-12-15T00:00:00Z'), worker('spot-quiet', 'ready', '2026-12-15T00:00:00Z')] });
  // 12-11 22:49 live: load 15 on 8 vCPU failed the lease probes → registry reflex retire → «zombie» → terminated mid-capsule
  const f = facts({ worldHosts: ['msb1'], load: { 'spot-capsule': 0.01, 'spot-hot': 1.9, 'spot-quiet': 0.01 }, placed: { 'spot-capsule': 1 } });
  const c = guardSpot(fleet(), f as never, p, NOW).filter(x => x.action === 'retire');
  expect(c.filter(x => x.allowed).map(x => x.host)).toEqual(['spot-quiet']);
  expect(c.filter(x => !x.allowed).map(x => `${x.host}:${x.deny}`)).toEqual(['spot-capsule:zombie but busy (placed 1) — kept', 'spot-hot:zombie but busy (load/cpu 1.90) — kept']);
  // Terra #45364 must-fix: quiet must be observed — an unread conductor ledger or load sample holds the kill
  expect(guardSpot(fleet(), facts({ worldHosts: [], load: { 'spot-capsule': 0.01, 'spot-hot': 0.01 }, placed: null }) as never, p, NOW).filter(x => x.action === 'retire').map(x => `${x.host}:${x.allowed}:${x.deny ?? ''}`))
    .toEqual(['spot-capsule:false:zombie but unobserved (conductor ledger unread) — kept', 'spot-hot:false:zombie but unobserved (conductor ledger unread) — kept', 'spot-quiet:false:zombie but unobserved (conductor ledger unread · load unread) — kept']);
  expect(guardSpot(fleet(), facts({ worldHosts: [], load: {}, placed: {} }) as never, p, NOW).filter(x => x.action === 'retire' && x.allowed)).toEqual([]);
  // the registry knows them all → no zombie call at all
  expect(guardSpot(fleet(), facts({ worldHosts: ['spot-capsule', 'spot-hot', 'spot-quiet'], load: { 'spot-capsule': 0.5, 'spot-hot': 1.9, 'spot-quiet': 0.5 } }) as never, p, NOW).filter(x => x.action === 'retire')).toEqual([]);
  // past max_life_h a placed batch still has to finish
  const oldFleet = { ...emptyFleet(), workers: [worker('spot-capsule', 'ready', '2026-12-14T00:00:00Z')] };
  expect(guardSpot(oldFleet, facts({ worldHosts: [], load: { 'spot-capsule': 1.9 }, placed: { 'spot-capsule': 1 } }) as never, p, NOW).filter(x => x.action === 'retire' && x.allowed).map(x => x.host)).toEqual([]);
});

test('SPOT-IDLE-NO-PLACEMENT: a spot with no batch and no desk job is idle whatever its housekeeping load · unread ledgers keep the load rule', () => {
  const p = loadSpotPolicy();
  expect(p.fleet.idleWhenUnplaced).toBe(true);
  // 12-11 23:57 live: 7 spots launched 23:18 · 0 conductor batches ⊕ 0 desk jobs · rail self-update / bun install lifted every load to 1
  const three = () => {
    const f = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z'), worker('spot-b', 'ready', '2026-12-15T00:10:00Z'), worker('spot-c', 'ready', '2026-12-15T00:20:00Z')] };
    f.workers.forEach(w => { (w as { idleSince?: string }).idleSince = '2026-12-14T23:00:00Z'; });
    return f;
  };
  const busyLoad = { 'spot-a': 1, 'spot-b': 1, 'spot-c': 1 };
  const retired = (over: Record<string, unknown>, pol = p) => guardSpot(three(), facts({ load: busyLoad, ...over }) as never, pol, NOW).filter(c => c.action === 'retire' && c.allowed).map(c => c.host);
  // before: load 1 everywhere → nobody idle
  expect(retired({}, { ...p, fleet: { ...p.fleet, idleWhenUnplaced: false } })).toEqual([]);
  // after: both ledgers read and empty → the idle clock runs → one above the floor retires, the reason names it
  expect(retired({ placed: {}, desk: {} })).toEqual(['spot-a']);
  expect(guardSpot(three(), facts({ load: busyLoad, placed: {}, desk: {} }) as never, p, NOW).find(c => c.action === 'retire')?.why).toContain('no batch · no desk job');
  // a placed batch or a running desk job keeps that spot — the next unplaced one goes
  expect(retired({ placed: { 'spot-a': 1 }, desk: {} })).toEqual(['spot-b']);
  // SPOT-JOIN-GRACE: spot-c turned ready inside fleet.idle.join_grace_min — not idle yet · grace 0 = the old rule
  expect(retired({ placed: {}, desk: { 'spot-a': 2, 'spot-b': 1 } })).toEqual([]);
  expect(retired({ placed: {}, desk: { 'spot-a': 2, 'spot-b': 1 } }, { ...p, fleet: { ...p.fleet, joinGraceMin: 0 } })).toEqual(['spot-c']);
  // fail closed: an unread conductor ledger or desk ledger leaves the load-only rule (load 1 = busy)
  expect(retired({ placed: null, desk: {} })).toEqual([]);
  expect(retired({ placed: {}, desk: null })).toEqual([]);
  // a lease always keeps the spot
  expect(guardSpot(three(), facts({ load: busyLoad, placed: {}, desk: {}, leases: ['spot-a', 'spot-b', 'spot-c'].map(h => ({ id: `L-${h}`, host: h, state: 'active', endsAt: '2026-12-16T00:00:00Z' })) }) as never, p, NOW)
    .filter(c => c.action === 'retire' && c.allowed)).toEqual([]);
});

test('spot smoke requires the remote task PASS receipt', () => {
  const home = tmp();
  const bin = join(home, '.bun', 'bin');
  mkdirSync(bin, { recursive: true });
  const ssh = join(bin, 'ssh');
  const policy = loadSpotPolicy();
  const offer = JSON.stringify({ ...taskArg(policy, policy.onboard.smokeTests), repoDir: policy.providers.repoSubdir });
  for (const [receipt, status] of [
    ['SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=2 rc=0', 0],
    ['ssh returned without running the task', 1],
    ['SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=2 rc=1', 1],
    ['SPOT_TASK sha=not-a-commit secs=2 rc=0', 1],
  ] as const) {
    writeFileSync(ssh, `#!/bin/sh\ncat >/dev/null\necho '${receipt}'\n`, { mode: 0o700 });
    const result = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'smoke', 'spot-sim', offer], {
      encoding: 'utf8', env: { ...process.env, HOME: home },
    });
    expect(result.status).toBe(status);
    expect(JSON.parse(result.stdout)).toMatchObject(status === 0 ? { task: receipt } : { error: 'task PASS receipt missing on spot-sim' });
  }
});

// ── review r1 (#45486): preemption during onboarding · shared files under concurrent onboardings · the task clock ──
const onboarded = (host: string) => ({ outcome: 'registered' as const, host, steps: [{ step: 'smoke' as const, rc: 0, tail: '' }],
  detection: { os: 'linux', cpus: 8, ramGiB: 64, container: false, wsl: false }, receipt: { ready: true, board: true, pregatePool: true, catalog: true } });
const onboardingFleet = (root: string) => saveFleet({ root, now: NOW }, { ...emptyFleet(), workers: [{ ...worker('spot-a', 'onboarding', NOW.toISOString()), offerId: loadSpotPolicy().offers[0]!.id }] });
const turn = (root: string, state: string) => { const f = loadFleet(root); f.workers[0]!.state = state as 'ready'; saveFleet({ root, now: NOW }, f); };

test('onboard: a preemption the watch writes during the smoke is never overwritten with ready · nothing is published', async () => {
  const root = tmp(); onboardingFleet(root);
  const registered: string[] = [];
  const deps = { root, now: NOW, policy: loadSpotPolicy(), meter() {}, facts: { register(h: string) { registered.push(h); }, retire() {} },
    onboard: (host: string) => { turn(root, 'draining'); return onboarded(host); } } as unknown as SpotDeps;
  expect(await nodeOnboard(deps, 'spot-a')).toMatchObject({ outcome: 'fail', host: 'spot-a', step: 'register' });
  expect(loadFleet(root).workers.map(w => `${w.host}:${w.state}`)).toEqual(['spot-a:draining']);
  expect(registered).toEqual([]);
});

test('onboard: SPOT-WORK-KINDS-EXPAND — the spot row declares the policy tags (capability:userns opens e4-evidence ⊕ sim-scene)', async () => {
  const root = tmp(); onboardingFleet(root);
  const rows: Array<Record<string, unknown>> = [];
  const deps = { root, now: NOW, policy: loadSpotPolicy(), meter() {},
    facts: { register(_h: string, row: Record<string, unknown>) { rows.push(row); }, retire() {} },
    onboard: (host: string) => onboarded(host) } as unknown as SpotDeps;
  expect(await nodeOnboard(deps, 'spot-a')).toMatchObject({ outcome: 'ok', host: 'spot-a' });
  expect(rows.map(r => [r.preemptible, r.tags])).toEqual([[true, ['capability:userns', 'billing:spot', 'cloud:aws']]]);
  const p = loadSpotPolicy();
  expect([spotRowTags(p, 'spot'), spotRowTags(p, 'on-demand')]).toEqual([['capability:userns', 'billing:spot'], ['capability:userns', 'billing:ondemand']]);
  const none = parseSpotPolicy(POLICY.replace(/^  register_tags: .*\n/m, '').replace(/^  billing_tag: .*\n/m, ''));
  expect(spotRowTags(none, 'spot')).toEqual([]);
  // HOST-CLASS-FROM-LEDGER: the provider is the worker's own offer — the ledger names it, no reader infers it from the name
  expect(spotRowTags(none, 'spot', 'gcp')).toEqual(['cloud:gcp']);
});

test('SPOT-WORK-KINDS-EXPAND revert: the ready rows follow the policy tags each tick · a person\'s row is never touched · no write when equal', () => {
  const root = tmp(); const path = join(root, 'policy.json');
  editFactsPolicy(path, (h) => { h['spot-a'] = { roles: ['gate'], note: 'guardian-spot spot x', tags: ['capability:userns', 'billing:spot', 'cloud:aws'] }; h['minim5'] = { roles: ['gate'], note: 'person', tags: ['capability:userns'] }; });
  const p = loadSpotPolicy();
  saveFleet({ root, now: NOW }, { ...emptyFleet(), workers: [{ ...worker('spot-a', 'ready', NOW.toISOString()), offerId: p.offers[0]!.id }, { ...worker('minim5', 'ready', NOW.toISOString()), offerId: p.offers[0]!.id }] });
  const facts = { register() {}, retire() {}, retag: (h: string, t: readonly string[]) => retagFactsRow(path, h, t) };
  // the real resource-facts reader (the gate desk's tag source · live.ts f.tags) sees the declared tag on the spot row
  const tagsOf = (h: string) => resourceFacts({ policyFile: path, ledgerPath: join(root, 'none.jsonl'), fresh: true }).hosts.find(x => x.host === h)?.tags ?? [];
  expect(tagsOf('spot-a')).toContain('capability:userns');
  expect(syncSpotRowTags({ root, policy: p, facts })).toEqual([]);              // equal → no change
  const reverted = parseSpotPolicy(POLICY.replace(/^  register_tags: .*\n/m, '').replace(/^  billing_tag: .*\n/m, ''));
  expect(syncSpotRowTags({ root, policy: reverted, facts })).toEqual(['spot-a']);
  const hosts = JSON.parse(readFileSync(path, 'utf8')).hosts;
  expect([hosts['spot-a'].tags, hosts['minim5'].tags]).toEqual([['cloud:aws'], ['capability:userns']]);
  expect(tagsOf('spot-a')).not.toContain('capability:userns');
});

test('onboard: publish ⊕ ready run under the fleet lock nodeWatch applies under — a preemption cannot land in between', async () => {
  const root = tmp(); onboardingFleet(root);
  const lockHeld: boolean[] = [];
  const held = () => existsSync(join(root, 'spot-workers', 'fleet.lock'));
  const deps = { root, now: NOW, policy: loadSpotPolicy(), meter() {},
    facts: { register() { lockHeld.push(held()); }, retire() {} },
    onboard: (host: string) => onboarded(host) } as unknown as SpotDeps;
  expect(await nodeOnboard(deps, 'spot-a')).toMatchObject({ outcome: 'ok', host: 'spot-a' });
  expect(lockHeld).toEqual([true]);
  expect(held()).toBe(false);
  expect(loadFleet(root).workers[0]!.state).toBe('ready');
});

test('shared files: two processes onboarding different hosts at once keep every facts row and every ledger row', () => {
  const root = tmp(); const policy = join(root, 'facts', 'policy.json');
  const writer = (tag: string) => `
    import { editFactsPolicy } from ${JSON.stringify(join(process.cwd(), 'src/res-graphs/spot-workers.ts'))};
    import { appendOnboardLedger } from ${JSON.stringify(join(process.cwd(), 'src/res-graphs/onboard-door.ts'))};
    for (let i = 0; i < 25; i++) {
      editFactsPolicy(${JSON.stringify(policy)}, hosts => { hosts['${tag}-' + i] = { note: 'guardian-spot' }; });
      appendOnboardLedger(${JSON.stringify(root)}, { host: '${tag}-' + i, at: new Date().toISOString(), outcome: 'registered', requester: 'guardian-spot', reason: 'race' });
    }`;
  const scripts = ['a', 'b'].map(tag => { const f = join(root, `${tag}.ts`); writeFileSync(f, writer(tag)); return f; });
  const done = spawnSync('bash', ['-c', `bun ${scripts[0]} & bun ${scripts[1]} & wait`], { encoding: 'utf8', timeout: 60_000 });
  expect(done.status).toBe(0);
  const hosts = Object.keys((JSON.parse(readFileSync(policy, 'utf8')) as { hosts: Record<string, unknown> }).hosts).sort();
  const rows = (JSON.parse(readFileSync(join(root, 'onboard-ledger.json'), 'utf8')) as Array<{ host: string }>).map(r => r.host).sort();
  const want = ['a', 'b'].flatMap(t => Array.from({ length: 25 }, (_, i) => `${t}-${i}`)).sort();
  expect(hosts).toEqual(want);
  expect(rows).toEqual(want);
  editFactsPolicy(policy, h => { delete h['a-0']; });
  expect(Object.keys((JSON.parse(readFileSync(policy, 'utf8')) as { hosts: Record<string, unknown> }).hosts)).toHaveLength(49);
}, 60_000);

test('task clock: the guardian waits the actuator\'s whole policy budget · a 150 s task (synthetic clock) is not cut at 120 s', () => {
  const p = loadSpotPolicy(); const b = p.onboard.taskBudgetS;
  expect(spotStepTimeoutMs('smoke', p)).toBe(taskTimeoutMs(p));
  expect(spotStepTimeoutMs('task', p)).toBe((b.fetch + b.install + b.test + b.margin) * 1000);
  expect(spotStepTimeoutMs('auth', p)).toBe(120_000);
  // synthetic clock: each phase inside its own budget, 150 s in all — the wait must outlast it (the old default cut it at 120 s)
  const phases = { fetch: 10, install: 40, test: 100 };
  expect(phases.fetch <= b.fetch && phases.install <= b.install && phases.test <= b.test).toBe(true);
  expect((phases.fetch + phases.install + phases.test) * 1000).toBeGreaterThan(120_000);
  expect((phases.fetch + phases.install + phases.test) * 1000).toBeLessThan(spotStepTimeoutMs('smoke', p));
  // a task using every phase to its budget still ends inside the wait
  expect((b.fetch + b.install + b.test) * 1000).toBeLessThan(spotStepTimeoutMs('smoke', p));
  expect(() => parseSpotPolicy(POLICY.replace('install: 600', 'install: soon'))).toThrow('install must be');
});

test('task clock: the actuator runs each phase under the policy budget it was handed · no budget = no run', () => {
  const home = tmp(); const bin = join(home, '.bun', 'bin'); mkdirSync(bin, { recursive: true });
  const seen = join(home, 'script.txt');
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\ncat > ${seen}\necho 'SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=150 rc=0'\n`, { mode: 0o700 });
  const p = loadSpotPolicy();
  const arg = { ...taskArg(p, ['x.test.ts']), budget: { fetchS: 7, installS: 11, testS: 13 } };
  const ok = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'smoke', 'spot-sim', JSON.stringify(arg)], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  expect(ok.status).toBe(0);
  const script = readFileSync(seen, 'utf8');
  expect([/timeout 7 git fetch/, /timeout 11 bun install/, /timeout 13 bun test/].map(r => r.test(script))).toEqual([true, true, true]);
  const { budget: _b, ...noBudget } = arg;
  const refused = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'smoke', 'spot-sim', JSON.stringify(noBudget)], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  expect(refused.status).toBe(2);
});

const doorDeps = (root: string, health: string[], onSmoke: () => void, lockAtReady: boolean[] = []) => {
  const ok = (stdout: string) => ({ status: 0, stdout, stderr: '' });
  return { root, now: NOW, policy: loadSpotPolicy(), meter() {}, facts: { register() {}, retire() {} },
    onboardSafety: { sourceTree: () => ({ id: 'source_tree_fresh', ok: true, remediated: false, detail: 'fresh' }),
      registryHealth: (_h: string, v: string) => { health.push(v); if (v === 'ready') lockAtReady.push(existsSync(join(root, 'spot-workers', 'fleet.lock'))); } },
    resAsync: async (step: string) => step === 'detect'
      ? ok(JSON.stringify({ os: 'linux-ubuntu', cpus: 8, ramGiB: 32, ramBytes: 34359738368, container: 'none', wsl: false }) + '\n')
      : ok('{}\n'),
    res: () => ok('{}\n'),
    spot: () => ok('{}\n'),
    spotAsync: async (step: string) => {
      if (step === 'smoke') { onSmoke(); return ok('{"task":"SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=150 rc=0"}\n'); }
      return ok('{}\n');
    },
  } as unknown as SpotDeps;
};

test('onboard (door path): a preemption during the smoke never reaches the registry · ready.json · pregate pool', async () => {
  const root = tmp(); onboardingFleet(root);
  const health: string[] = [];
  expect(await nodeOnboard(doorDeps(root, health, () => turn(root, 'gone')), 'spot-a')).toMatchObject({ outcome: 'fail', host: 'spot-a', step: 'register' });
  expect(loadFleet(root).workers[0]!.state).toBe('gone');
  expect(health).toEqual(['onboarding']);
  expect(loadReady(root)['spot-a']?.state).toBe('failed');
  expect(existsSync(join(root, 'burst-hosts.json')) ? readFileSync(join(root, 'burst-hosts.json'), 'utf8') : '[]').not.toContain('spot-a');
});

test('onboard (door path): a PASS writes the registry ready inside the fleet lock and the row ready', async () => {
  const root = tmp(); onboardingFleet(root);
  const health: string[] = []; const lockAtReady: boolean[] = [];
  expect(await nodeOnboard(doorDeps(root, health, () => {}, lockAtReady), 'spot-a')).toMatchObject({ outcome: 'ok', host: 'spot-a' });
  expect(health).toEqual(['onboarding', 'ready']);
  expect(lockAtReady).toEqual([true]);
  expect(loadFleet(root).workers[0]!.state).toBe('ready');
  expect(loadReady(root)['spot-a']?.state).toBe('ready');
});

test('task clock at the process boundary: liveDeps waits the policy budget, not a fixed default (scaled synthetic clock)', async () => {
  const root = tmp(); const actuator = join(root, 'actuator.sh');
  // the fake worker task sleeps the seconds the offer names — 1.5 s fits a 2.5 s budget, 4 s does not
  writeFileSync(actuator, '#!/bin/sh\nsleep "$(printf %s "$3" | sed -n \'s/.*"work":\\([0-9.]*\\).*/\\1/p\')"\necho \'{"task":"SPOT_TASK sha=0123456789abcdef0123456789abcdef01234567 secs=1 rc=0"}\'\n', { mode: 0o700 });
  const real = loadSpotPolicy();
  const scaled = { ...real, onboard: { ...real.onboard, taskBudgetS: { fetch: 0.5, install: 0.5, test: 1, margin: 0.5 } } };
  const prev = process.env.ELANOUS_SPOT_ACTUATOR; process.env.ELANOUS_SPOT_ACTUATOR = actuator;
  try {
    const live = liveDeps({ input: { vars: { seatState: root, stateRoot: root } }, policy: scaled });
    expect((await live.spotAsync!('smoke', 'spot-sim', { work: 1.5 })).status).toBe(0);
    expect((await live.spotAsync!('smoke', 'spot-sim', { work: 4 })).status).not.toBe(0);
    expect(live.spot('task', 'spot-sim', { work: 1.5 }).status).toBe(0);
  } finally { if (prev === undefined) delete process.env.ELANOUS_SPOT_ACTUATOR; else process.env.ELANOUS_SPOT_ACTUATOR = prev; }
  // the same wiring under the checked-in policy: a task over 120 s is inside the wait
  expect(spotStepTimeoutMs('smoke', real)).toBeGreaterThan(150_000);
}, 30_000);

test('retire vs onboarding: a retire that claimed a stuck onboarding row is never undone by a PASS landing during the terminate', async () => {
  const root = tmp(); onboardingFleet(root);
  let release!: () => void; const terminating = new Promise<void>(r => { release = r; });
  let entered!: () => void; const inTerminate = new Promise<void>(r => { entered = r; });
  const retireDeps = { root, now: NOW, policy: loadSpotPolicy(), meter() {}, facts: { register() {}, retire() {} },
    spot: () => ({ status: 0, stdout: '{}', stderr: '' }),
    spotAsync: async (step: string) => { if (step === 'terminate') { entered(); await terminating; } return { status: 0, stdout: '{}', stderr: '' }; } } as unknown as SpotDeps;
  const retiring = nodeRetire(retireDeps, 'spot-a');
  await inTerminate;
  const registered: string[] = [];
  const onboardDeps = { ...retireDeps, facts: { register(h: string) { registered.push(h); }, retire() {} }, onboard: (host: string) => onboarded(host) } as unknown as SpotDeps;
  expect(await nodeOnboard(onboardDeps, 'spot-a')).toMatchObject({ outcome: 'fail', why: 'no onboarding worker' });
  release();
  expect((await retiring).done).toEqual(['spot-a']);
  expect(registered).toEqual([]);
  expect(loadFleet(root).workers[0]!.state).toBe('failed');
  expect(loadReady(root)['spot-a']?.state ?? 'absent').not.toBe('ready');
});

test('watch: a fleet lock held past the wait by another process still records the tick (skipped) and fails, not throws', async () => {
  const root = tmp(); const policy = loadSpotPolicy();
  saveFleet({ root, now: NOW }, { ...emptyFleet(), workers: [{ ...worker('spot-a', 'ready', NOW.toISOString()), offerId: policy.offers[0]!.id }] });
  const lock = join(root, 'spot-workers', 'fleet.lock');
  // Keep heartbeating until explicitly killed, even when the CI host is heavily delayed.
  const holder = Bun.spawn([process.execPath, '-e', `const fs = require('node:fs'); const p = ${JSON.stringify(lock)}; fs.writeFileSync(p, ''); setInterval(() => { const now = new Date(); fs.utimesSync(p, now, now); }, 500);`]);
  try {
    while (!existsSync(lock)) await Bun.sleep(20);
    const spotAsync = async (step: string) => step === 'notice'
      ? { status: 0, stdout: JSON.stringify({ schema: 1, host: 'spot-a', reason: 'spot-preempt', source: 'aws-instance-action', noticeAt: NOW.toISOString(), goneBy: new Date(NOW.getTime() + 120_000).toISOString() }), stderr: '' }
      : { status: 0, stdout: '{"state":"running"}', stderr: '' };
    const result = await nodeWatch({ root, now: NOW, policy, spotAsync, facts: { register() {}, retire() {} } } as unknown as SpotDeps);
    expect(result).toMatchObject({ outcome: 'fail', skipped: ['spot-a'], error: expect.stringContaining('lock') });
    expect(JSON.parse(readFileSync(join(root, 'spot-workers', 'watch-last.json'), 'utf8'))).toMatchObject({ skipped: ['spot-a'], lockError: expect.stringContaining('lock') });
  } finally { holder.kill(); }
}, 60_000);

test('retire vs onboarding: a PASS committed before the retire claim is retired from its fresh ready row — ready.json failed, pool and facts dropped', async () => {
  const root = tmp(); onboardingFleet(root);
  const retired: string[] = [];
  const deps = { root, now: NOW, policy: loadSpotPolicy(), meter() {}, facts: { register() {}, retire(h: string) { retired.push(h); } },
    spot: () => ({ status: 0, stdout: '{}', stderr: '' }), spotAsync: async () => ({ status: 0, stdout: '{}', stderr: '' }) } as unknown as SpotDeps;
  // the retire decision was read while the row was still onboarding; the PASS lands first (ready.json ready ⊕ pool row)
  markReady(root, 'spot-a', 'ready', 'onboard pass', NOW);
  registerBurstHost(root, { id: 'L', host: 'spot-a', ttlMin: 60, budgetUsd: null, reason: 'x', requester: 'guardian-spot', state: 'active', requestedAt: NOW.toISOString(), startedAt: NOW.toISOString(), endsAt: NOW.toISOString() }, 2);
  turn(root, 'ready');
  expect((await nodeRetire(deps, 'spot-a')).done).toEqual(['spot-a']);
  expect(loadFleet(root).workers[0]!.state).toBe('retired');
  expect(loadReady(root)['spot-a']?.state).toBe('failed');
  expect(readFileSync(join(root, 'burst-hosts.json'), 'utf8')).not.toContain('spot-a');
  expect(retired).toEqual(['spot-a']);
});

test('RESOURCE-LADDER: the spot graph guard requires fresh, sustained local pressure for demand', async () => {
  const root = tmp();
  const dir = join(root, 'spot-workers');
  mkdirSync(dir);
  const deps = { root, now: NOW, policy: loadSpotPolicy() } as SpotDeps;
  const demand = { extra: 3, why: 'host room', stageLocal: true, hold: false };
  const evaluate = async (autoscale: typeof sustainedPressure | null) => {
    writeFileSync(join(dir, 'facts.json'), JSON.stringify(facts({ demand, autoscale, phase: 'hq_local' })));
    return runSpotNode('guard', deps);
  };
  for (const autoscale of [null, { ...sustainedPressure, sustained: false }, { ...sustainedPressure, pressureOn: false },
    { ...sustainedPressure, at: '2020-01-01T00:00:00Z' }, { ...sustainedPressure, at: '2099-01-01T00:00:00Z' }]) {
    expect(await evaluate(autoscale)).toEqual({ outcome: 'none', allowed: [] });
    const { candidates } = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8'));
    expect(candidates.map((candidate: { deny?: string }) => candidate.deny)).toEqual(['local pressure not observed sustained']);
  }
  expect(await evaluate(sustainedPressure)).toEqual({ outcome: 'candidates', allowed: ['launch:-'] });
});

test('RESOURCE-LADDER: the launch wave cannot exceed the pilot floor without sustained pressure', async () => {
  for (const [autoscale, expected] of [[null, ['spot-test-1', 'spot-test-2']], [sustainedPressure, ['spot-test-1', 'spot-test-2', 'spot-test-3']]] as const) {
    const root = tmp();
    const dir = join(root, 'spot-workers');
    mkdirSync(dir);
    writeFileSync(join(dir, 'facts.json'), JSON.stringify(facts({
      phase: 'hq_on_cloud', autoscale, demand: { extra: 3, why: 'queued work' },
    })));
    const policy = loadSpotPolicy();
    let sequence = 0;
    const deps: SpotDeps = {
      ...liveDeps({ input: { vars: { seatState: root, stateRoot: root } } }),
      root, now: NOW, policy: { ...policy, offers: policy.offers.filter(offer => offer.id === 'aws-spot-r8g-2xl-c') },
      ratesTsv: () => '',
      newHost: () => `spot-test-${++sequence}`,
      newWorkHold: () => null,
      meter: () => {},
      meshPeers: () => [],
      spotAsync: async (step, host) => {
        const replies = {
          price: { usd: 0.1 },
          score: { score: 3 },
          quota: { pool: 'spot', available: 100, units: 8 },
          launch: { instanceId: host },
        };
        if (!(step in replies)) throw new Error(`Unexpected actuator step: ${step}`);
        return { status: 0, stdout: JSON.stringify(replies[step as keyof typeof replies]), stderr: '' };
      },
    };
    expect(await runSpotNode('launch', deps)).toMatchObject({ outcome: 'ok', hosts: [...expected] });
  }
});

// GUARDIAN-SCALE-DESK-SUSTAINED (12-15 02:22–10:2x KST live): test-run 568 queued · oldest 174 min · the lease pool refused every desk ask
// «빈 후보 호스트 없음 · 목적별 유료 호스트 1 · 카탈로그·보류 검사 통과 0» and the ladder guard denied every spot launch because the gate
// hosts' CPU (26%) never showed pressure for a lane those hosts cannot run. A desk ask the lease pool left unfilled IS that pressure.
const deskRows = (decision: 'refused' | 'partial' | 'approved' | null, at = '2026-12-15T00:52:00Z', expiresAt = '2026-12-15T01:02:00Z') => {
  const req = { v: 1, id: 'request-test-run-up', type: 'request', at, by: 'GATE-DESK', why: '대기 목표 초과 120분 지속', kind: 'scale-up', lane: 'test-run', slots: 4, // 출처: 12-15 10:08 KST capacity.jsonl 요청 +4(리터럴)
    reason: { queued: 568, oldestAgeMin: 174, estMin: 2.1, targetMin: 10, running: 4, room: 15, needSlots: 81 }, ttlMin: 10, expiresAt };
  if (!decision) return [req] as never[];
  return [req, { v: 1, id: 'response-test-run-up', type: 'response', at, by: 'GUARDIAN', why: '빈 후보 호스트 없음 · 목적별 유료 호스트 1 · 카탈로그·보류 검사 통과 0 · 활성 임대 0',
    requestId: req.id, requestKind: 'scale-up', lane: 'test-run', decision, grantedSlots: decision === 'partial' ? 2 : decision === 'approved' ? 4 : 0, hosts: [], leaseIds: [], costEstKrw: 0 }] as never[];
};
// These three pin the sustained ladder on the desk's step-capped ask (+4); the queue-depth reading is SPOT-WANT-FROM-QUEUE-DEPTH's own test.
const stepAsk = (p: ReturnType<typeof loadSpotPolicy>) => ({ ...p, demand: { ...p.demand, deskNeedFromQueue: false } });
test('GUARDIAN-SCALE-DESK-SUSTAINED: a desk ask the lease pool left unfilled is sustained local pressure · one still waiting for its answer is not', () => {
  const p = stepAsk(loadSpotPolicy());
  expect(deskAsk(deskRows('refused'), NOW, p)?.sustained).toBe(true);
  expect(deskAsk(deskRows('partial'), NOW, p)?.sustained).toBe(true);
  expect(deskAsk(deskRows('approved'), NOW, p)).toBeNull();
  // unanswered inside its TTL: L1 (the lease pool) has not been tried yet — demand, but not the ladder's step to spot
  expect(deskAsk(deskRows(null, '2026-12-15T00:58:00Z', '2026-12-15T01:08:00Z'), NOW, p)).toMatchObject({ workers: 2 });
  expect(deskAsk(deskRows(null, '2026-12-15T00:58:00Z', '2026-12-15T01:08:00Z'), NOW, p)?.sustained).toBeUndefined();
  // unanswered past its TTL: the lease pool did not fill it in time → sustained
  expect(deskAsk(deskRows(null, '2026-12-15T00:45:00Z', '2026-12-15T00:55:00Z'), NOW, p)?.sustained).toBe(true);
});

test('SPOT-DESK-SUSTAINED-HISTORY: the desk re-asks before the spot tick reads the answer — an earlier unfilled ask in the window keeps it sustained', () => {
  const p = stepAsk(loadSpotPolicy());
  // 12-16 shape (출처: capacity.jsonl 11:24:15 request → 11:29:08 refused · spot tick 11:28:50 read the 11:24 ask unanswered): the earlier
  // ask was refused, the newest ask is still inside its TTL with no answer yet
  const earlier = deskRows('refused', '2026-12-15T00:40:00Z', '2026-12-15T00:50:00Z').map((r: { id: string; requestId?: string }) => ({ ...r, id: `${r.id}-earlier`, ...(r.requestId ? { requestId: 'request-test-run-up-earlier' } : {}) }));
  const waiting = deskRows(null, '2026-12-15T00:58:00Z', '2026-12-15T01:08:00Z');
  const ask = deskAsk([...earlier, ...waiting] as never[], NOW, p);
  expect(ask).toMatchObject({ workers: 2, sustained: true });
  expect(ask?.why).toContain('earlier ask unfilled');
  // an earlier ask the pool APPROVED is not L1 tried-and-failed — the waiting re-ask stays unsustained
  const approved = deskRows('approved', '2026-12-15T00:40:00Z', '2026-12-15T00:50:00Z').map((r: { id: string; requestId?: string }) => ({ ...r, id: `${r.id}-earlier`, ...(r.requestId ? { requestId: 'request-test-run-up-earlier' } : {}) }));
  expect(deskAsk([...approved, ...waiting] as never[], NOW, p)?.sustained).toBeUndefined();
  // a refusal older than desk_ask_max_age_min does not count
  const old = deskRows('refused', '2026-12-14T22:00:00Z', '2026-12-14T22:10:00Z').map((r: { id: string; requestId?: string }) => ({ ...r, id: `${r.id}-old`, ...(r.requestId ? { requestId: 'request-test-run-up-old' } : {}) }));
  expect(deskAsk([...old, ...waiting] as never[], NOW, p)?.sustained).toBeUndefined();
  // refused → approved → waiting re-ask: the last settled ask was filled → reset (no spot growth on a pool that answered)
  const at = (id: string, when: string, until: string, d: 'refused' | 'approved') => deskRows(d, when, until).map((r: { id: string; requestId?: string }) => ({ ...r, id: `${r.id}-${id}`, ...(r.requestId ? { requestId: `request-test-run-up-${id}` } : {}) }));
  const refusedThenApproved = [...at('r', '2026-12-15T00:30:00Z', '2026-12-15T00:40:00Z', 'refused'), ...at('a', '2026-12-15T00:45:00Z', '2026-12-15T00:55:00Z', 'approved'), ...waiting];
  expect(deskAsk(refusedThenApproved as never[], NOW, p)?.sustained).toBeUndefined();
  // approved → refused → waiting: the last settled ask was unfilled → sustained
  const approvedThenRefused = [...at('a', '2026-12-15T00:30:00Z', '2026-12-15T00:40:00Z', 'approved'), ...at('r', '2026-12-15T00:45:00Z', '2026-12-15T00:55:00Z', 'refused'), ...waiting];
  expect(deskAsk(approvedThenRefused as never[], NOW, p)?.sustained).toBe(true);
  // another lane's refusal does not make this lane sustained
  const otherLane = earlier.map((r: Record<string, unknown>) => ({ ...r, lane: 'pregate', id: `${String(r.id)}-pg`, ...(r.requestId ? { requestId: 'request-test-run-up-earlier-pg' } : {}) }));
  expect(deskAsk([...otherLane, ...waiting] as never[], NOW, p)?.why).not.toContain('test-run +2 (queue 568 · room 15 · unanswered · earlier ask unfilled)');
  // the guard: the same 12-16 facts now allow the launch instead of «local pressure not observed sustained»
  const two = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z'), worker('spot-b', 'ready', '2026-12-15T00:10:00Z')] };
  const cpuHigh = { at: NOW.toISOString(), pressureOn: false, sustained: false, why: 'gate load/cpu 104% ≥ 85%', onDemandStartAllowed: false };
  const stage = { extra: 0, why: 'impl cap 2 · local room 0', stageLocal: true as const };
  const busy = { load: { 'spot-a': 1, 'spot-b': 1 }, desk: { 'spot-a': 1, 'spot-b': 1 } };
  expect(guardSpot(two, facts({ ...busy, demand: withDeskAsk(stage, ask), autoscale: cpuHigh }) as never, p, NOW).map(c => [c.action, c.allowed, c.deny ?? null])).toEqual([['launch', true, null]]);
  // the same guard over each order's OWN deskAsk: refused → approved → waiting = no launch · approved → refused → waiting = launch
  const guard = (rows: unknown[]) => guardSpot(two, facts({ ...busy, demand: withDeskAsk(stage, deskAsk(rows as never[], NOW, p)), autoscale: cpuHigh }) as never, p, NOW)
    .map(c => [c.action, c.allowed, c.deny ?? null]);
  expect(guard(refusedThenApproved)).toEqual([['launch', false, 'local pressure not observed sustained']]);
  expect(guard(approvedThenRefused)).toEqual([['launch', true, null]]);
});

test('GUARDIAN-SCALE-DESK-SUSTAINED: the 12-15 scene — stage demand 0 · CPU pressure off · refused desk ask → the guard allows the launch and the wave fills the desk ask', async () => {
  const p = stepAsk(loadSpotPolicy());
  const two = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z'), worker('spot-b', 'ready', '2026-12-15T00:10:00Z')] };
  const cpuOff = { at: NOW.toISOString(), pressureOn: false, sustained: false, why: 'gate load/cpu 26%', onDemandStartAllowed: false }; // 출처: 12-15 status.json(리터럴)
  const stage = { extra: 0, why: 'impl cap 24 · local room 24', stageLocal: true as const };
  const busy = { load: { 'spot-a': 1, 'spot-b': 1 }, desk: { 'spot-a': 1, 'spot-b': 1 } };
  const refused = withDeskAsk(stage, deskAsk(deskRows('refused'), NOW, p));
  expect(guardSpot(two, facts({ ...busy, demand: refused, autoscale: cpuOff }) as never, p, NOW).map(c => [c.action, c.allowed, c.deny ?? null])).toEqual([['launch', true, null]]);
  // the same ask still waiting for the lease pool: the ladder holds (L1 first)
  const waiting = withDeskAsk(stage, deskAsk(deskRows(null, '2026-12-15T00:58:00Z', '2026-12-15T01:08:00Z'), NOW, p));
  expect(guardSpot(two, facts({ ...busy, demand: waiting, autoscale: cpuOff }) as never, p, NOW).map(c => c.deny)).toEqual(['local pressure not observed sustained']);
  // the launch wave: the desk's ⌈4 ÷ slots_per_worker⌉ workers, not the pilot floor (0 at the local HQ)
  for (const [rows, expected] of [[deskRows('refused'), ['spot-test-1', 'spot-test-2']], [deskRows(null, '2026-12-15T00:58:00Z', '2026-12-15T01:08:00Z'), []]] as const) {
    const root = tmp();
    mkdirSync(join(root, 'spot-workers'));
    writeFileSync(join(root, 'spot-workers', 'facts.json'), JSON.stringify(facts({ phase: 'hq_local', autoscale: cpuOff, demand: withDeskAsk(null, deskAsk(rows, NOW, p)) })));
    let sequence = 0;
    const deps: SpotDeps = {
      ...liveDeps({ input: { vars: { seatState: root, stateRoot: root } } }),
      root, now: NOW, policy: { ...p, offers: p.offers.filter(offer => offer.id === 'aws-spot-r8g-2xl-c') },
      ratesTsv: () => '', newHost: () => `spot-test-${++sequence}`, newWorkHold: () => null, meter: () => {}, meshPeers: () => [],
      spotAsync: async (step, host) => {
        const replies = { price: { usd: 0.1 }, score: { score: 3 }, quota: { pool: 'spot', available: 100, units: 8 }, launch: { instanceId: host } };
        if (!(step in replies)) throw new Error(`Unexpected actuator step: ${step}`);
        return { status: 0, stdout: JSON.stringify(replies[step as keyof typeof replies]), stderr: '' };
      },
    };
    const out = await runSpotNode('launch', deps) as { hosts?: string[] };
    expect(out.hosts ?? []).toEqual([...expected]);
  }
});

test('quarantine autostop retires an explicitly off running spot after the grace period', async () => {
  const root = tmp();
  const worldLedgerPath = resourceLedgerPath(root);
  mkdirSync(dirname(worldLedgerPath), { recursive: true });
  writeFileSync(worldLedgerPath, JSON.stringify({ event: 'world-actor', at: NOW.toISOString(), by: 'OP',
    actor: { id: 'host:spot-a', kind: 'host', host: 'spot-a', mode: 'owner', registered: true, declaredState: 'off' } }) + '\n');
  const policy = loadSpotPolicy();
  const onDemand = policy.offers.find(o => o.provider === 'aws' && o.market === 'on-demand')!;
  const workers = [
    worker('spot-a', 'ready', NOW.toISOString()),
    worker('spot-b', 'ready', NOW.toISOString()),
    { ...worker('spot-c', 'ready', NOW.toISOString()), market: onDemand.market, offerId: onDemand.id },
  ];
  writeFileSync(worldLedgerPath, JSON.stringify({ event: 'world-actor', at: NOW.toISOString(), by: 'OP',
    actor: { id: 'host:spot-c', kind: 'host', host: 'spot-c', mode: 'owner', registered: true, declaredState: 'off' } }) + '\n', { flag: 'a' });
  saveFleet({ root, now: NOW }, { ...emptyFleet(), workers });
  const terminated: string[] = [];
  const removed: string[] = [];
  const stops: unknown[] = [];
  const deps = { root, worldLedgerPath, policy, now: NOW,
    spotAsync: async (step: string, host: string) => {
      if (step === 'terminate') {
        terminated.push(host);
        if (terminated.length === 1) return { status: 1, stdout: '{}', stderr: 'instance deleted; SSH alias removal failed' };
      }
      const state = terminated.includes(host) ? 'gone' : 'running';
      return { status: 0, stdout: step === 'cloud' ? JSON.stringify({ state }) : '{}', stderr: '' };
    },
    meter(row: unknown) { stops.push(row); }, facts: { retire(host: string) { removed.push(host); } },
    jev: () => { throw new Error('quarantine must not depend on Jev'); },
  } as unknown as SpotDeps;
  await runSpotNode('watch', deps);
  expect(terminated).toEqual([]);
  deps.now = new Date('2026-12-15T01:30:00Z');
  await runSpotNode('watch', deps);
  writeFileSync(join(root, 'spot-workers', 'facts.json'), JSON.stringify(facts({ at: deps.now.toISOString(), load: { 'spot-a': 1, 'spot-b': 1, 'spot-c': 1 } })));
  expect(await runSpotNode('guard', deps)).toMatchObject({ outcome: 'candidates', allowed: ['retire:spot-a'] });
  expect(await runSpotNode('decide', deps)).toMatchObject({ outcome: 'retire' });
  expect(await runSpotNode('retire', deps)).toMatchObject({ outcome: 'fail', failed: ['spot-a'] });
  expect(removed).toEqual([]);
  expect(stops).toEqual([]);
  await runSpotNode('watch', deps);
  expect(await runSpotNode('guard', deps)).toMatchObject({ outcome: 'candidates', allowed: ['retire:spot-a'] });
  expect(await runSpotNode('decide', deps)).toMatchObject({ outcome: 'retire' });
  expect(await runSpotNode('retire', deps)).toMatchObject({ outcome: 'ok', done: ['spot-a'] });
  expect(terminated).toEqual(['spot-a', 'spot-a']);
  expect(removed).toEqual(['spot-a']);
  expect(stops).toHaveLength(1);
  expect(loadFleet(root).workers.map(w => w.state)).toEqual(['retired', 'ready', 'ready']);
});

// SPOT-GATE-TOOLS-ZSH (12-14 14:5x): the spot gate hosts (Ubuntu 24.04 golden-aws) had no zsh, so every pregate that runs a `#!/bin/zsh`
// script (scripts/train/test_serve_watchdog.py → train-auto-loop.sh) read FileNotFoundError — an environment red charged to the PR.
// Every interpreter a scripts/ shebang names outside the image base must be in providers.apt_packages; the real actuator catch-up
// installs them with a dpkg-lock wait and fails the onboarding when they stay missing (ssh is the only stubbed boundary).
test('SPOT-GATE-TOOLS-ZSH: every gate interpreter a scripts/ shebang names is in apt_packages · a new shell is detected', () => {
  const root = join(import.meta.dir, '..', '..');
  const files = spawnSync('git', ['ls-files', 'scripts'], { cwd: root, encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  const heads = files.map(f => { try { return readFileSync(join(root, f), 'utf8').slice(0, 160).split('\n')[0] ?? ''; } catch { return ''; } });
  const needed = gateInterpreters(heads);
  expect(needed).toContain('zsh');   // the 12-14 case is still in the tree (train-auto-loop.sh)
  const apt = loadSpotPolicy().providers.aptPackages;
  expect(needed.filter(x => !apt.includes(x))).toEqual([]);
  expect(gateInterpreters(['#!/usr/bin/env -S fish --login', '#!/bin/bash', '#!/usr/bin/env bun', '#!/usr/bin/env node'])).toEqual(['fish']);
});

test('SPOT-GATE-TOOLS-ZSH: the actuator catch-up waits for a held dpkg lock and fails «packages missing» when they never install', () => {
  const home = mkdtempSync(join(tmpdir(), 'spot-apt-'));
  try {
    const bin = join(home, '.bun', 'bin'); mkdirSync(bin, { recursive: true });
    const log = join(home, 'ssh.log');
    const act = join(import.meta.dir, '..', '..', 'scripts', 'res', 'spot-actuator.sh');
    const pk = catchupArg(loadSpotPolicy(), null).aptPackages;
    const run = (aptLine: string) => {
      rmSync(log, { force: true });
      writeFileSync(join(bin, 'ssh'), ['#!/bin/bash', 'cmd="${@: -1}"',
        'if [[ $cmd == "eln --version" ]]; then echo "0.4.15-dev.0 x 91b5660089593eec2a6b5974ac8925f20f34b71c"; exit 0; fi',
        'if [[ $cmd == "unshare -rn true"* ]]; then exit 0; fi', `echo "$cmd" >> "${log}"`, `if [[ $cmd == *"dpkg -s"* ]]; then ${aptLine}; fi`, 'exit 0', ''].join('\n'));
      chmodSync(join(bin, 'ssh'), 0o755);
      return spawnSync('bash', [act, 'version', 'spot-aws-x', JSON.stringify({ aptPackages: pk })], { encoding: 'utf8', env: { ...process.env as Record<string, string>, HOME: home } });
    };
    // the dpkg lock is held: an apt that does not wait fails · the actuator's waits → pass, and the line carries every package
    const locked = run('[[ $cmd == *"DPkg::Lock::Timeout="* ]] && exit 0 || exit 1');
    expect(locked.status).toBe(0);
    const line = readFileSync(log, 'utf8').split('\n').find(l => l.includes('dpkg -s')) ?? '';
    expect(line).toContain('DPkg::Lock::Timeout=');
    for (const p of pk) expect(line).toContain(p);
    // the packages never install → the onboarding fails with the package names
    const missing = run('exit 1');
    expect(missing.status).toBe(1);
    expect(missing.stdout + missing.stderr).toContain(`packages missing on spot-aws-x: ${pk.join(' ')}`);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('SPOT-WANT-FROM-QUEUE-DEPTH: a refused ask counts the desk\'s queue-depth need · approved is filled · flag off = the step', () => {
  const p = loadSpotPolicy();
  expect(p.demand.deskNeedFromQueue).toBe(true);
  expect(deskAsk(deskRows('refused'), NOW, p)?.workers).toBe(Math.ceil(81 / p.demand.slotsPerWorker));
  expect(deskAsk(deskRows('partial'), NOW, p)?.workers).toBe(Math.ceil((81 - 2) / p.demand.slotsPerWorker));
  expect(deskAsk(deskRows('approved'), NOW, p)).toBeNull();
  expect(deskAsk(deskRows('refused'), NOW, stepAsk(p))?.workers).toBe(Math.ceil(4 / p.demand.slotsPerWorker));
});

// SPOT-ONBOARD-CATCHUP-TIMEOUT 첫 조각 r1 m2: the real onboarding door writes the step rows (not just the pure wrapper)
const stepRows = (root: string) => (existsSync(join(root, 'spot-workers', 'events.jsonl')) ? readFileSync(join(root, 'spot-workers', 'events.jsonl'), 'utf8') : '')
  .trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>).filter(r => r.kind === 'onboard-step');
test('onboard (door path) writes onboard-step start/end rows: catchup end · a failing auth with its tail · a smoke that never returns = start without end', async () => {
  const root = tmp(); onboardingFleet(root);
  const base = doorDeps(root, [], () => {});
  const failAuth = { ...base, spotAsync: async (step: string, host: string, arg: unknown) => step === 'auth'
    ? { status: 1, stdout: '', stderr: 'gh auth status: not logged in' } : (base as unknown as { spotAsync: (s: string, h: string, a: unknown) => Promise<unknown> }).spotAsync(step, host, arg) } as unknown as SpotDeps;
  expect(await nodeOnboard(failAuth, 'spot-a')).toMatchObject({ outcome: 'fail', host: 'spot-a' });
  const rows = stepRows(root);
  expect(rows.some(r => r.step === 'catchup' && r.phase === 'end' && r.rc === 0 && typeof r.ms === 'number')).toBe(true);
  expect(rows.find(r => r.step === 'auth' && r.phase === 'end')).toMatchObject({ rc: 1, err: 'gh auth status: not logged in' });
  // a smoke that never returns (the node is killed at its timeout): its start row is on disk, no end row
  const root2 = tmp(); onboardingFleet(root2);
  const base2 = doorDeps(root2, [], () => {});
  const hang = { ...base2, spotAsync: async (step: string, host: string, arg: unknown) => step === 'smoke'
    ? new Promise(() => {}) : (base2 as unknown as { spotAsync: (s: string, h: string, a: unknown) => Promise<unknown> }).spotAsync(step, host, arg) } as unknown as SpotDeps;
  void nodeOnboard(hang, 'spot-a');
  for (let i = 0; i < 100 && !stepRows(root2).some(r => r.step === 'smoke'); i++) await new Promise(r => setTimeout(r, 20));
  const smoke = stepRows(root2).filter(r => r.step === 'smoke');
  expect(smoke.map(r => r.phase)).toEqual(['start']);
});

test('SPOT-WANT-FROM-QUEUE-DEPTH r1: spots that turn ready after the ask do not lift the target again (no ratchet over the ask\'s 45 min)', () => {
  const p = loadSpotPolicy();
  const stage = { extra: 0, why: 'impl cap 2 · local room 0', stageLocal: true as const };
  const cpuOff = { at: NOW.toISOString(), pressureOn: false, sustained: false, why: 'gate load/cpu 26%', onDemandStartAllowed: false };
  // asked 00:52Z · need 9 (> ask 4) → ⌈9 ÷ 3⌉ = 3 workers above the ready of then (kept under max_workers so the cap does not hide a ratchet)
  const rows = (deskRows('refused') as Array<Record<string, unknown>>).map(r => r.type === 'request' ? { ...r, reason: { ...(r.reason as object), needSlots: 9 } } : r);
  const demand = withDeskAsk(stage, deskAsk(rows as never[], NOW, p));
  expect(demand?.desk?.needAskedAt).toBe('2026-12-15T00:52:00Z');
  const want = (workers: ReturnType<typeof worker>[]) => {
    const busy = Object.fromEntries(workers.map(w => [w.host, 1]));
    return scaleUpInspection({ ...emptyFleet(), workers }, facts({ load: busy, desk: busy, demand, autoscale: cpuOff }) as never, p, NOW).want;
  };
  const before = [worker('spot-a', 'ready', '2026-12-15T00:00:00Z'), worker('spot-b', 'ready', '2026-12-15T00:10:00Z')];
  const first = want(before);
  expect(first).toBe(2 + Math.ceil(9 / p.demand.slotsPerWorker));
  // the same ask one tick later: three spots launched for it are ready now → the target stays (they fill the need, not add to it)
  const later = [...before, ...['c', 'd', 'e'].map(h => worker(`spot-${h}`, 'ready', '2026-12-15T00:56:00Z'))];
  expect(want(later)).toBe(first);
});

test('unused spot TTL restarts after a gap, unread work, or work completed between samples', () => {
  const p = loadSpotPolicy();
  const host = p.offers.find(o => o.market === 'spot')!.id;
  const time = (min: number) => new Date(NOW.getTime() + min * 60_000);
  const iso = (min: number) => time(min).toISOString();
  const fleet = { ...emptyFleet(), workers: [{ ...worker(host, 'ready', iso(0)), instanceId: host, zeroWorkSince: undefined as string | undefined }] };
  const sample = (min: number, extra = {}) => {
    guardSpot(fleet, facts({ at: iso(min), desk: {}, placed: {}, ...extra }), p, time(min));
    return fleet.workers[0]!.zeroWorkSince;
  };
  expect(sample(0)).toBe(iso(0));
  expect(sample(2, { batchCompletedAt: { [host]: iso(1) } })).toBe(iso(1));
  expect(sample(4, { deskCompletedAt: { [host]: iso(3) } })).toBe(iso(3));
  expect(sample(5, { placed: null })).toBeUndefined();
  expect(sample(6)).toBe(iso(6));
  expect(sample(7, { desk: null })).toBeUndefined();
  expect(sample(8)).toBe(iso(8));
  const gap = 9 + p.launchWhen.maxFactAgeMin;
  expect(sample(gap)).toBe(iso(gap));
});

test('SPOT-READINESS-REPLACE: a ready spot the readiness contract says to replace is returned (busy-loaded or not) · a leased one waits · unread = no retire', () => {
  const p = loadSpotPolicy();
  const fleet = () => ({ ...emptyFleet(), workers: [worker('spot-broken', 'ready', '2026-12-15T00:00:00Z'), worker('spot-good', 'ready', '2026-12-15T00:00:00Z')] });
  const f = facts({ worldHosts: ['spot-broken', 'spot-good'], load: { 'spot-broken': 1.5, 'spot-good': 1.5 }, readinessReplace: { 'spot-broken': 'spot-vm not-ready 20m ≥ 15m (node)' } });
  const c = guardSpot(fleet(), f as never, p, NOW).filter(x => x.action === 'retire' && x.allowed);
  expect(c.map(x => x.host)).toEqual(['spot-broken']);
  expect(c[0]!.why).toContain('readiness replace (spot-vm not-ready 20m');
  expect(guardSpot(fleet(), facts({ worldHosts: ['spot-broken', 'spot-good'], load: { 'spot-broken': 1.5, 'spot-good': 1.5 }, readinessReplace: null }) as never, p, NOW)
    .filter(x => x.action === 'retire' && x.allowed)).toEqual([]);
});

test('launch: an on-demand AWS offer reaches run-instances under set -u and maps optional offer disks (SPOT-ACTUATOR-ONDEMAND-BASH32)', () => {
  const home = tmp();
  const bin = join(home, '.local', 'bin');
  spawnSync('mkdir', ['-p', bin, join(home, '.ssh')]);
  writeFileSync(join(home, '.ssh', 'k'), 'x'); writeFileSync(join(home, '.ssh', 'k.pub'), 'ssh-ed25519 AAAA hq');
  const log = join(home, 'aws.log');
  writeFileSync(join(bin, 'eln'), "#!/bin/bash\necho \"export TS_JOIN='abc'\"\n", { mode: 0o755 });
  writeFileSync(join(bin, 'aws'), `#!/bin/bash
case "$1 $2" in
  "s3 cp") cat >/dev/null ;;
  "s3 presign") echo 'https://example.invalid/k' ;;
  "ec2 describe-images") echo 'ami-1' ;;
  "ec2 run-instances") printf '%s\\n' "$@" > ${JSON.stringify(log)}; echo 'i-1' ;;
  "ec2 wait") exit 0 ;;
  "ec2 describe-instances") echo '1.2.3.4' ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
  const offer = (extra: Record<string, unknown>) => JSON.stringify({ fixed: true, provider: 'aws', market: 'on-demand', region: 'ap-northeast-2', zone: 'ap-northeast-2b',
    type: 'r7i.4xlarge', imageFamily: 'golden', subnet: 's', keyName: 'k', securityGroup: 'g', sshKey: join(home, '.ssh', 'k'),
    joinBucket: 'b', joinKeySecret: 'TS_JOIN', tailnetTag: 'tag:spot', node: { version: '', url: '', sha256: '', target: '/x' }, ...extra });
  const env = { ...process.env, HOME: home, PATH: bin + ':' + process.env.PATH };
  const refused = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', 'spot-aws-od1', offer({})], { encoding: 'utf8', env });
  expect(refused.status).toBe(2);
  const plain = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', 'fixed-aws-od1', offer({})], { encoding: 'utf8', env });
  expect([plain.status, plain.stderr.includes('unbound')]).toEqual([0, false]);
  const args = readFileSync(log, 'utf8').split('\n');
  expect(args).not.toContain('--instance-market-options');
  expect(args).not.toContain('--block-device-mappings');
  const disks = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', 'fixed-aws-od2', offer({ rootGb: 100, dataGb: 300 })], { encoding: 'utf8', env });
  expect(disks.status).toBe(0);
  const a2 = readFileSync(log, 'utf8').split('\n');
  expect(JSON.parse(a2[a2.indexOf('--block-device-mappings') + 1]!).map((b: { Ebs: { VolumeSize: number } }) => b.Ebs.VolumeSize)).toEqual([100, 300]);
  const bad = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'launch', 'fixed-aws-od3', offer({ rootGb: '1;rm' })], { encoding: 'utf8', env });
  expect(bad.status).toBe(2);
});

// SPOT-DECIDE-LAUNCH-FIRST (12-22 16:10): one idle spot to retire and 27 checks waiting split the answer 0.69 against 0.70, and neither happened.
test('SPOT-DECIDE-LAUNCH-FIRST: an unsure answer between two allowed actions launches; one allowed action still waits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-launch-first-'));
  try {
    mkdirSync(join(root, 'spot-workers'), { recursive: true });
    const now = new Date('2026-12-22T07:10:45Z');
    const retire = { action: 'retire', host: 'spot-a', allowed: true, why: 'idle' }, launch = { action: 'launch', host: null, allowed: true, why: 'want 9' };
    const decide = async (candidates: unknown[], probabilities: Record<string, number>) => {
      writeFileSync(join(root, 'spot-workers', 'candidates.json'), JSON.stringify({ ts: now.toISOString(), candidates }));
      const deps = { root, now, policy: loadSpotPolicy(), jev: async () => ({ ok: true, probabilities, threshold: 0.7, model: 'sim' }) } as unknown as SpotDeps;
      return await runSpotNode('decide', deps);
    };
    expect(await decide([retire, launch], { retire: 0.69, launch: 0.31 })).toMatchObject({ outcome: 'launch', decidedBy: 'launch-first' });
    expect(await decide([retire, launch], { retire: 0.96 })).toMatchObject({ outcome: 'retire', decidedBy: 'jev' });
    expect(await decide([retire], { retire: 0.69 })).toMatchObject({ outcome: 'keep', decidedBy: 'jev-low-confidence' });
    expect(await decide([retire, { ...launch, allowed: false }], { retire: 0.69 })).toMatchObject({ outcome: 'keep' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
