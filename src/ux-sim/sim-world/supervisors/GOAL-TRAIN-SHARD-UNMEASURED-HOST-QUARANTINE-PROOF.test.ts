import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTrainCheck } from '../../../land-graph/train/check.js';
import { adaptPolicy, ledgerSignals, parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { trainShardHealth } from '../../../land-graph/train/shard-health.js';
import { hostObservation, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { loadElanLedgerPolicy, rxPath } from '../../../kit/elan-ledger/index.js';

const graph = (file: string) => readFileSync(join(import.meta.dir, '../../../../graphs', file), 'utf8');
const policy = parseLandTrainPolicy(graph('policies/land-train.yaml'));
policy.check.shards = ['ratchet'];
policy.check.timeoutSec = 60; // 출처: #48794 장면 고정값(실측 아님 · 셰어드 한 번이 이 시간 안에 끝난다는 가정만)
const queue = 'ratchet: queued for guardian capacity';
const hosts = Array.from({ length: 3 }, (_, i) => ({ host: 'gate-' + i, spot: false }));

test('C1 E1 U1 · 12-21 queue burst and rc=2, one incident per host, clean probe restores placement', async () => {
  const root = mkdtempSync(join('/tmp', 'train-health-'));
  try {
    let now = Date.parse('2026-12-21T06:00:00+09:00');
    const health = trainShardHealth(root, policy.check.hostUnmeasuredBench!, () => now);
    const calls: string[] = [];
    const events: Record<string, unknown>[] = [];
    const check = createTrainCheck({ now: () => now, ledger: e => events.push(e), check: async () => { throw Error(); },
      shards: { health, pool: async () => hosts, ratchetPool: () => calls.length ? hosts : hosts.slice(0, 1),
        run: async (_, h, commit, _main, _cars, _signal, allowed) => {
          expect(allowed).toContain(h.host);
          calls.push(h.host);
          if (commit === 'probe' || h === hosts[2]) return { verdict: 'green', detail: 'passed' };
          now += policy.check.timeoutSec * 1000 + 1;
          return { verdict: 'unmeasured', detail: queue, signature: 'ratchet:no-free-slot' };
        } },
    }, policy);
    expect((await check('first', 'main', [], false)).verdict).toBe('green');
    expect(calls).toEqual(hosts.map(h => h.host));
    expect(health.blocked().size).toBe(0);
    await check('first', 'main', [], false);
    expect(calls.slice(3)).toEqual([hosts[2]!.host]);
    await check('second', 'main', [], false);
    // Remaining concurrent reports from the two queues (21 + 8 in total).
    for (const [i, count] of [21, 8].entries())
      for (let n = 2; n < count; n++) health.fail(hosts[i]!.host, 'ratchet', queue);
    health.fail(hosts[1]!.host, 'ratchet', 'rc=2 RATCHET_PREFLIGHT result=unmeasured reason=all-gate-hosts-unmeasured');
    expect(health.blocked()).toEqual(new Set(hosts.slice(0, 2).map(h => h.host)));
    const rx = readFileSync(rxPath(root, 'guardian', {}, loadElanLedgerPolicy()), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(rx).toHaveLength(2);
    for (const h of hosts.slice(0, 2)) expect(rx.some(r => r.actor === 'GUARDIAN' && r.symptom.includes(h.host) && r.symptom.includes(queue))).toBeTrue();
    await check('held', 'main', [], false);
    expect(calls.at(-1)).toBe(hosts[2]!.host);
    expect(recordHostObservations([hostObservation({ host: hosts[0]!.host, by: 'GUARDIAN', source: 'guardian:lease-probe',
      signal: 'probe', ok: true, at: new Date(++now).toISOString() })], resourceLedgerPath(root))).toBeTrue();
    await check('probe', 'main', [], false);
    expect(calls.at(-1)).toBe(hosts[0]!.host);
    expect(events.filter(e => e.event === 'train.shard-health-error')).toEqual([]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('E2 · single transient expires before the next failure', () => {
  const root = mkdtempSync(join('/tmp', 'train-transient-'));
  try {
    let now = Date.now();
    const limits = policy.check.hostUnmeasuredBench!;
    const health = trainShardHealth(root, limits, () => now);
    health.fail(hosts[0]!.host, 'ratchet', queue);
    expect(health.blocked().size).toBe(0);
    now += limits.windowMin * 60_000;
    health.fail(hosts[0]!.host, 'ratchet', queue);
    expect(health.blocked().size).toBe(0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('E3 · pre-existing main reds cannot fire host-failing', () => {
  const situations = parseTrainSituations(graph('land/train-situations.yaml'));
  const rows = Array.from({ length: 6 }, () => [{ event: 'train.shard', host: hosts[0]!.host, verdict: 'red' },
    { event: 'train.check', verdict: 'red' }, { event: 'train.main-red' }]).flat();
  const signals = ledgerSignals(rows, 20);
  expect(signals.mainRed).toBe(6);
  expect(adaptPolicy(policy, signals, situations).adjustments.some(a => a.knob === 'check.avoid_host')).toBeFalse();
});

test('immediate capacity refusal refreshes an exhausted gate pool once', async () => {
  for (const available of [true, false]) {
    let reads = 0;
    const calls: string[] = [];
    const check = createTrainCheck({
      now: () => 0, ledger: () => {}, check: async () => { throw Error('unexpected combined check'); },
      shards: {
        pool: async () => hosts,
        ratchetPool: () => hosts.slice(0, ++reads > 1 && available ? 2 : 1),
        run: async (_, h) => {
          calls.push(h.host);
          return h.host === 'gate-1' ? { verdict: 'green', detail: 'passed' }
            : { verdict: 'unmeasured', detail: queue, signature: 'ratchet:no-free-slot' };
        },
      },
    }, policy);
    expect((await check('queued', 'main', [], false)).verdict).toBe(available ? 'green' : 'unmeasured');
    expect(calls).toEqual(available ? ['gate-0', 'gate-1'] : ['gate-0']);
    expect(reads).toBe(2);
  }
});
