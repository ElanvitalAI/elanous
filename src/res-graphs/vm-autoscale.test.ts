import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { decideAutoscale, hostRate, loadPerCpu, monthSpendUsd, parseCloudState, parseVmAutoscalePolicy, pressureNow, ruleProposal, vmAutoscalePolicyPath } from './vm-autoscale';
import type { AutoscaleFacts, Candidate, JevAsk } from './vm-autoscale';

const policyText = readFileSync(vmAutoscalePolicyPath(), 'utf8');
const policy = parseVmAutoscalePolicy(policyText);
const now = new Date('2026-12-15T00:00:00Z');
const facts = (): AutoscaleFacts => ({ at: now.toISOString(), snapshotAt: now.toISOString(), stageSlotsAt: now.toISOString(), vms: [], hosts: [], stages: [], leases: [], monthSpendUsd: 0, startRates: {} });
const stop: Candidate = { host: 'gcp3', action: 'stop', due: true, allowed: true, why: 'idle', idleMin: 30 };
const start: Candidate = { host: 'aws2', action: 'start', due: true, allowed: true, why: 'backlog' };
// 출처: #42352 — graphs/policies/jev-sites.yaml guardian.vm-autoscale threshold (a literal here, independent of the product file)
const JEV_THRESHOLD = 0.7;
const answer = (probabilities: Record<string, number>): JevAsk => async () => ({ ok: true, probabilities, threshold: JEV_THRESHOLD, model: 'fake' });

describe('autoscale pure decisions', () => {
  test('strict policy loader', () => {
    expect(policy.startRole).toBe('gate');
    const missing = parse(policyText); delete missing.budget.monthly_krw;
    expect(() => parseVmAutoscalePolicy(stringify(missing))).toThrow('monthly_krw');
    const bad = parse(policyText); bad.schema = 2;
    expect(() => parseVmAutoscalePolicy(stringify(bad))).toThrow('schema');
  });
  test('fresh host, stale fallback, and no load', () => {
    const f = facts();
    f.hosts.push({ host: 'gcp3', ncpu: 16, load1: 0.8, loadAt: now.toISOString(), hq: false, healthy: true, gate: false });
    f.vms.push({ host: 'gcp3', signal: 'load5/cpu=7%' } as AutoscaleFacts['vms'][number]);
    expect(loadPerCpu('gcp3', f, policy, now)).toBe(0.05);
    f.hosts[0]!.loadAt = '2026-12-14T00:00:00Z';
    expect(loadPerCpu('gcp3', f, policy, now)).toBe(0.07);
    f.vms[0]!.signal = ''; expect(loadPerCpu('gcp3', f, policy, now)).toBeNull();
  });
  test('stage pressure requires fresh host-room; gate load is independent', () => {
    const f = facts(); f.stages = [{ stage: 'test', waitPerSlot: 4, blocked: 'host-room' }];
    expect(pressureNow(f, policy, now).on).toBe(true);
    f.stages[0]!.blocked = null; expect(pressureNow(f, policy, now).on).toBe(false);
    f.stages[0]!.blocked = 'host-room'; f.stageSlotsAt = '2026-12-14T00:00:00Z';
    expect(pressureNow(f, policy, now).on).toBe(false);
    f.hosts = [{ host: 'gate', ncpu: 20, load1: 17, loadAt: now.toISOString(), hq: false, healthy: true, gate: true }];
    expect(pressureNow(f, policy, now).on).toBe(true);
  });
  test('rule chooses start, then longest idle, otherwise keep', () => {
    const longer = { ...stop, host: 'gcp4', idleMin: 50 };
    expect(ruleProposal([stop, longer, start])).toMatchObject({ choice: 'start', host: 'aws2' });
    expect(ruleProposal([stop, longer])).toMatchObject({ choice: 'stop', host: 'gcp4' });
    expect(ruleProposal([{ ...stop, allowed: false }])).toMatchObject({ choice: 'keep', host: null });
  });
  test('rates, KST month accounting and cloud state', () => {
    const map = 'aws2\taws\telanous-aws2\tap-northeast-2\tr7i.4xlarge\tlinux\t-';
    const rates = 'vm\tr7i.4xlarge\taws\tlinux\t1.06';
    expect(hostRate(map, rates, 'aws2')).toBe(1.06);
    expect(hostRate(map.replace('r7i.4xlarge', 'unknown'), rates, 'aws2')).toBeNull();
    const samples = [{ ts: '2026-12-01T00:00:00Z', hourlyUsd: 1.2 }, { ts: '2026-12-02T00:00:00Z', hourlyUsd: 1.2 }, { ts: '2026-11-30T14:59:00Z', hourlyUsd: 100 }].map(s => JSON.stringify(s)).join('\n');
    expect(monthSpendUsd(samples, 10, now)).toBeCloseTo(0.4);
    expect(parseCloudState('aws2        aws   elanous-aws2   i-0abc   r7i.4xlarge   stopped    $1.06/h')).toBe('stopped');
  });
  test('Jev decisions, fallback, and no candidate short circuit', async () => {
    const run = (c: Candidate[], ask: JevAsk) => decideAutoscale(c, facts(), { on: false, why: '' }, policy, ask);
    expect(await run([stop], answer({ stop: 0.9, keep: 0.1 }))).toMatchObject({ choice: 'stop', host: 'gcp3', decidedBy: 'jev', confidence: 0.9 });
    expect(await run([stop], answer({ stop: 0.6, keep: 0.4 }))).toMatchObject({ choice: 'keep', decidedBy: 'jev-low-confidence' });
    expect(await run([stop], answer({ start: 0.9, keep: 0.1 }))).toMatchObject({ choice: 'keep', decidedBy: 'jev-not-allowed' });
    expect(await run([stop], async () => ({ ok: false, reason: 'no-key', threshold: JEV_THRESHOLD }))).toMatchObject({ choice: 'stop', host: 'gcp3', decidedBy: 'rule-fallback' });
    let called = false;
    expect(await run([], async () => { called = true; return { ok: false, reason: 'unexpected', threshold: JEV_THRESHOLD }; })).toMatchObject({ choice: 'keep', decidedBy: 'no-candidate' });
    expect(called).toBe(false);
  });
});
