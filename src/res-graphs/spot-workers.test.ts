// GUARDIAN-SPOT-WORKERS — unit faces of src/res-graphs/spot-workers.ts and the spot actuator's refusals. Literal expectations
// (OPS-RULES 11) · no cloud CLI · no ssh · no LLM. The graph walks live in src/ux-sim/sim-world/fleet/guardian-spot-workers.ts.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFleet, liveDeps, loadFleet, loadSpotPolicy, massHold, noticeToFact, parseSpotPolicy, demandExtra, gateMinutes, guardSpot, hoursLeftInMonth, meshPeersFromWorld, paceUsd, phasePolicy, runSpotNode, stepDecision, onDemandWorkers, pruneGoingAway, rankOffers, saveFleet, writeGoingAway, poolBodies, jobsByHost, POOL_BODIES_FILE, spotPolicyPath, catchupArg, catchupStep, nodeWatch, type SpotDeps, paceHours, readBurstUntil } from './spot-workers';
import { loadFleetPoolPolicy } from '../worker/fleet-pool';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'spot-unit-')); dirs.push(d); return d; };
const POLICY = readFileSync('graphs/policies/guardian-spot-workers.yaml', 'utf8');
/** The r8g.2xlarge ⊕ gcp ⊕ on-demand subset — the tests that pin prices/caps of that shape (the diversified shapes are tested on their own). */
const r8gOnly = (p: ReturnType<typeof loadSpotPolicy>) => ({ ...p, offers: p.offers.filter(o => o.type === 'r8g.2xlarge' || o.provider === 'gcp') });

test('policy: the checked-in file parses · a missing number throws (never launches on a guess)', () => {
  const p = loadSpotPolicy();
  expect([p.fleet.maxWorkers, p.budget.monthlyKrw, p.offers.length, p.drillOffer.type, p.onboard.registerRoles]).toEqual([20, 3000000, 22, 'r8g.xlarge', ['gate', 'test', 'hand']]);
  expect(() => parseSpotPolicy(POLICY.replace('  horizon_h: 4', '  horizon_h: four'))).toThrow('budget.horizon_h must be a non-negative number');
  expect(() => parseSpotPolicy(POLICY.replace('provider: gcp, market: spot', 'provider: azure, market: spot'))).toThrow('provider must be aws|gcp');
});

test('rankOffers: cap · spike · gcp unpriced · budget · mass hold · spot before on-demand', () => {
  const p = r8gOnly(loadSpotPolicy());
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
  expect([l.status, l.stderr.trim()]).toEqual([2, 'host gcp4 is not a spot-* name']);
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
  const result = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'quota', '-', offer], { encoding: 'utf8', env: { ...process.env, HOME: home } });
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
  const result = spawnSync('bash', ['scripts/res/spot-actuator.sh', 'list', '-', offer], { encoding: 'utf8', env: { ...process.env, HOME: home } });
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
  const facts = { hosts: [h('w-a', ['gate', 'test']), h('w-b', ['review']), h('w-c', ['test'], 'unhealthy'), h('w-hq', ['test'], 'healthy', true), h('spot-aws-1', ['test']), h('w-d', ['gate'])] };
  expect(meshPeersFromWorld(['gate', 'test'], facts as never)).toEqual(['w-a', 'w-d']);
});

// ── standing duty (대표 12-04 06:39 · 06:41 · 07:02) ──
const NOW = new Date('2026-12-15T01:00:00Z');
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

test('the floor rides its own daily cap ($12): a third floor slot would not fit, a pace breach never retires the floor', () => {
  const p = { ...r8gOnly(loadSpotPolicy()), fleet: { ...loadSpotPolicy().fleet, minWorkers: 3 } };
  const two = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z', 0.26), worker('spot-b', 'ready', '2026-12-15T00:10:00Z', 0.26)] };
  // (0.26 + 0.26 + the cheapest cap 0.35) × 24 = 20.88 > 12
  expect(guardSpot(two, facts({ load: { 'spot-a': 1, 'spot-b': 1 } }) as never, p, NOW).map(c => c.deny)).toEqual(['floor cap: $20.88/day > $12/day']);
  const p2 = r8gOnly(loadSpotPolicy());
  expect(guardSpot(two, facts({ load: { 'spot-a': 1, 'spot-b': 1 }, runRateUsd: 8.12 }) as never, p2, NOW).map(c => [c.action, c.allowed, c.deny])).toEqual([['launch', false, 'runaway: budget pace $3456 > $2143']]);
});

test('budget pace: above the floor a launch is denied at month end over budget, and a breach shrinks the newest worker', () => {
  const p = r8gOnly(loadSpotPolicy());
  const two = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z'), worker('spot-b', 'ready', '2026-12-15T00:10:00Z')] };
  const slots = { stages: { test: { cap: 7, blocked: 'host-room', kpi: { waitPerSlot: 12 } } } };
  const d = demandExtra(slots, p, 3)!;
  // (12 − 2) × 7 = 70 queued beyond target · × 3 min ÷ (3 slots × 30 min) = 2.33 → 3
  expect([d.extra, d.why]).toEqual([3, 'test 12/slot × cap 7 · gate 3분 → +3']);
  // pace = 0 + 0 + (4 + 0.426 + 0.35) × 400 = 1910.4 ≤ 2142.86 → allowed
  expect(guardSpot(two, facts({ load: { 'spot-a': 1, 'spot-b': 1 }, demand: d, runRateUsd: 4 }) as never, p, NOW).map(c => [c.action, c.allowed, c.deny ?? null])).toEqual([['launch', true, null]]);
  // 5 $/h on-demand: (5 + 0.426) × 400 = 2170.4 > 2142.86 before any new launch.
  expect(guardSpot(two, facts({ load: { 'spot-a': 1, 'spot-b': 1 }, demand: d, runRateUsd: 5 }) as never, p, NOW).map(c => c.deny)).toEqual(['runaway: budget pace $2170 > $2143']);
  const three = { ...emptyFleet(), workers: [...two.workers, worker('spot-c', 'ready', '2026-12-15T00:20:00Z')] };
  expect(guardSpot(three, facts({ load: { 'spot-a': 1, 'spot-b': 1, 'spot-c': 1 }, runRateUsd: 6 }) as never, p, NOW)[0]).toEqual(
    { action: 'retire', host: 'spot-c', allowed: true, why: 'budget pace $2656 > $2143 (월 3000000원) — shrink' });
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
  expect(demandExtra(slots, p, 3)).toEqual({ extra: 14, why: 'land 12/slot × cap 7 · gate 3분 → +3 · impl 21.27/slot × cap 16 · gate 3분 → +11' });
  expect(demandExtra(slots, p, 0.6)).toEqual({ extra: 4, why: 'land 12/slot × cap 7 · gate 0.6분 → +1 · impl 21.27/slot × cap 16 · gate 0.6분 → +3' });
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
  expect(onDemandWorkers([vm('w-a', 1.28, { provider: 'aws' }), vm('w-b', 1.87), vm('hq', 2), vm('keep', 0.25, { protect: true }), vm('win', 0.42, { provider: 'azure' }), vm('off', 1, { status: 'stopped' }), vm('spot-x', 0.2)], ['hq']).map(v => v.host))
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

test('idle spot = no add above the floor (CEO 12-04 «if idle, don\'t add more») · jobs per spot = its pregate receipts since launch', () => {
  const p = loadSpotPolicy();
  const two = { ...emptyFleet(), workers: [worker('spot-a', 'ready', '2026-12-15T00:00:00Z'), worker('spot-b', 'ready', '2026-12-15T00:10:00Z')] };
  const want = { demand: { extra: 3, why: 'test wait 9 > 2' } };
  expect(guardSpot(two, facts({ ...want, load: { 'spot-a': 1, 'spot-b': 0.05 } }) as never, p, NOW).map(c => c.deny)).toEqual(['spot spot-b idle (load/cpu 0.05) — no add above the floor']);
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
    const offer = (key: string) => JSON.stringify({ provider: 'aws', market: 'spot', region: 'ap-northeast-2', zone: 'ap-northeast-2a', type: 'm7g.2xlarge', imageFamily: 'golden-aws', sshKey: key, joinBucket: 'b' });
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
  expect(catchupArg(p, sha)).toEqual({ wantSha: sha, sourceDir: 'source/elanous-ready', aptPackages: ['ripgrep'] });
  expect(catchupArg(p, null)).toEqual({ aptPackages: ['ripgrep'] });
  expect(catchupArg(p, 'not-a-sha')).toEqual({ aptPackages: ['ripgrep'] });
  expect(catchupArg({ ...p, onboard: { ...p.onboard, catchupSourceDir: null } }, sha)).toEqual({ aptPackages: ['ripgrep'] });
  // the actuator: a worker already at the commit passes without touching the checkout; an older one runs the update, then must match
  const home = mkdtempSync(join(tmpdir(), 'spot-cu-'));
  try {
    const bin = join(home, '.bun', 'bin'); spawnSync('mkdir', ['-p', bin]);
    const state = join(home, 'ver');
    writeFileSync(state, '0.4.1-dev.0 261130_0742 ca0edd9d644ec5faea0991c0c54837edd2dfc2bb');
    // fake ssh: «eln --version» answers the state file; the update command flips it to the wanted commit and logs itself
    writeFileSync(join(bin, 'ssh'), `#!/bin/bash\ncmd="\${@: -1}"\nif [[ $cmd == "eln --version" ]]; then cat "${state}"; elif [[ $cmd == "unshare -rn true"* ]]; then echo "$cmd" >> "${home}/userns.log"; else echo "$cmd" >> "${home}/ssh.log"; echo "0.4.6-dev.0 x ${sha}" > "${state}"; fi\n`);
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

test('SPOT-GATE-MIRROR: catch-up prepares the remote pregate mirror (bare · HEAD=main) · a bad path is refused', () => {
  const p = loadSpotPolicy();
  expect(catchupArg(p, null, '~/mirror/elanous-agent.git')).toEqual({ aptPackages: ['ripgrep'], gateMirror: '~/mirror/elanous-agent.git' });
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
  const policy = { ...loadSpotPolicy(), watch: { concurrency: 8, deadlineS: 0.5, writeReserveS: 0.3 } };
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

test('SPOT-OD-FALLBACK-ERROR-EMPTY-1: reproduces missing failure error on on-demand launch exit 254 InsufficientInstanceCapacity', async () => {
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
    const res = await runSpotNode('launch', deps);
    expect(res.outcome).toBe('fail');
    expect(res.tried).toEqual(['aws-spot-r8g-2xl-c:4', 'aws-spot-r8g-2xl-a:4', 'aws-spot-r8g-2xl-b:4', 'aws-od-r8g-2xl-b:254']);
    // Baseline evidence on origin/main: failure result and failure rows omit `error` and return the generic capacity fallback `why`.
    expect('error' in res).toBe(false);
    expect(res.why).toBe('no usable capacity within price, budget and quota');

    const workers = loadFleet(root).workers;
    const odWorker = workers.find(w => w.offerId === 'aws-od-r8g-2xl-b');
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
  // drill-retire <host> (a person's manual door) still ends only that host
  const root2 = tmp(); saveFleet({ root: root2, now: NOW }, { ...emptyFleet(), workers: [row('spot-a'), row('spot-b')] });
  mkdirSync(join(root2, 'spot-workers'), { recursive: true });
  writeFileSync(join(root2, 'spot-workers', 'candidates.json'), JSON.stringify({ ts: NOW.toISOString(), candidates: [{ action: 'retire', host: 'spot-b', allowed: true, why: 'idle' }] }));
  writeFileSync(join(root2, 'spot-workers', 'decision.json'), JSON.stringify({ ts: NOW.toISOString(), choice: 'retire', host: 'spot-b' }));
  const { runDrill } = await import('./spot-workers');
  terminated.length = 0;
  await runDrill('drill-retire', { ...deps, root: root2 } as SpotDeps, 'spot-a');
  expect(terminated).toEqual(['spot-a']);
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
  // past max_life_h a busy zombie still ends (SPOT-LIFE-RETIRE-BUSY stands)
  const oldFleet = { ...emptyFleet(), workers: [worker('spot-capsule', 'ready', '2026-12-14T00:00:00Z')] };
  expect(guardSpot(oldFleet, facts({ worldHosts: [], load: { 'spot-capsule': 1.9 }, placed: { 'spot-capsule': 1 } }) as never, p, NOW).filter(x => x.action === 'retire' && x.allowed).map(x => x.host)).toEqual(['spot-capsule']);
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
  expect(retired({ placed: {}, desk: { 'spot-a': 2, 'spot-b': 1 } })).toEqual(['spot-c']);
  // fail closed: an unread conductor ledger or desk ledger leaves the load-only rule (load 1 = busy)
  expect(retired({ placed: null, desk: {} })).toEqual([]);
  expect(retired({ placed: {}, desk: null })).toEqual([]);
  // a lease always keeps the spot
  expect(guardSpot(three(), facts({ load: busyLoad, placed: {}, desk: {}, leases: ['spot-a', 'spot-b', 'spot-c'].map(h => ({ id: `L-${h}`, host: h, state: 'active', endsAt: '2026-12-16T00:00:00Z' })) }) as never, p, NOW)
    .filter(c => c.action === 'retire' && c.allowed)).toEqual([]);
});
