// GUARDIAN-SPOT-WORKERS — unit faces of src/res-graphs/spot-workers.ts and the spot actuator's refusals. Literal expectations
// (OPS-RULES 11) · no cloud CLI · no ssh · no LLM. The graph walks live in src/ux-sim/sim-world/fleet/guardian-spot-workers.ts.
import { afterEach, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFleet, loadFleet, loadSpotPolicy, massHold, noticeToFact, parseSpotPolicy, demandExtra, gateMinutes, guardSpot, hoursLeftInMonth, meshPeersFromWorld, paceUsd, phasePolicy, stepDecision, onDemandWorkers, pruneGoingAway, rankOffers, saveFleet, writeGoingAway, poolBodies, jobsByHost, POOL_BODIES_FILE } from './spot-workers';
import { loadFleetPoolPolicy } from '../worker/fleet-pool';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'spot-unit-')); dirs.push(d); return d; };
const POLICY = readFileSync('graphs/policies/guardian-spot-workers.yaml', 'utf8');
/** The r8g.2xlarge ⊕ gcp ⊕ on-demand subset — the tests that pin prices/caps of that shape (the diversified shapes are tested on their own). */
const r8gOnly = (p: ReturnType<typeof loadSpotPolicy>) => ({ ...p, offers: p.offers.filter(o => o.type === 'r8g.2xlarge' || o.provider === 'gcp') });

test('policy: the checked-in file parses · a missing number throws (never launches on a guess)', () => {
  const p = loadSpotPolicy();
  expect([p.fleet.maxWorkers, p.budget.monthlyKrw, p.offers.length, p.drillOffer.type, p.onboard.registerRoles]).toEqual([6, 3000000, 22, 'r8g.xlarge', ['gate', 'test', 'hand']]);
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
  expect(guardSpot(two, facts({ load: { 'spot-a': 1, 'spot-b': 1 }, runRateUsd: 8.12 }) as never, p2, NOW)).toEqual([]);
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
  // 5 $/h on-demand: (5 + 0.426 + 0.35) × 400 = 2310.4 > 2142.86 → denied (no shrink: two = the floor)
  expect(guardSpot(two, facts({ load: { 'spot-a': 1, 'spot-b': 1 }, demand: d, runRateUsd: 5 }) as never, p, NOW).map(c => c.deny)).toEqual(['budget pace: $2310 > $2143 at month end (월 3000000원)']);
  const three = { ...emptyFleet(), workers: [...two.workers, worker('spot-c', 'ready', '2026-12-15T00:20:00Z')] };
  expect(guardSpot(three, facts({ load: { 'spot-a': 1, 'spot-b': 1, 'spot-c': 1 }, runRateUsd: 6 }) as never, p, NOW)[0]).toEqual(
    { action: 'retire', host: 'spot-c', allowed: true, why: 'budget pace $2656 > $2143 (월 3000000원) — shrink' });
  expect(paceUsd(facts({ runRateUsd: null }) as never, three)).toBeNull();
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
