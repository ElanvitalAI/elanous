import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadPolicy, type LedgerRow } from './index.js';
import { readInvestPerception } from './invest-perception.js';

const REPO = resolve(import.meta.dir, '../../..');
const POLICY_PATH = join(REPO, 'graphs/policies/signal-receptors.yaml');
const T0 = new Date('2026-12-09T12:00:00.000Z');
const minsAgo = (min: number): string => new Date(T0.getTime() - min * 60_000).toISOString();

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('readInvestPerception', () => {
  test('reads 3 fresh invest signals, marks old invest signal stale, excludes TC, and makes 0 trade calls', () => {
    const root = mkdtempSync(join(tmpdir(), 'invest-perception-'));
    tempDirs.push(root);
    const policy = loadPolicy(POLICY_PATH);
    const ledgerPath = join(root, policy.ledger);
    mkdirSync(join(root, 'signals'), { recursive: true });
    const windowMin = policy.defaults.invest_perception_window_min ?? policy.defaults.freshness_slo_min;

    const rows: LedgerRow[] = [
      { t: 'run', at: minsAgo(5), receptor: 'market-macro', ok: true, credits: 2, items: 3, fresh: 3, errors: [] },
      {
        t: 'signal', key: 'invest:1', at: minsAgo(10), receptor: 'market-macro', topic: 'macro', entity: 'macro',
        change: 'Fed signals pause on rate hikes', severity: 'high', evidence_url: 'https://example.test/invest/1',
        confidence: 0.9, routes: ['invest'], published: minsAgo(10),
      },
      {
        t: 'signal', key: 'invest:2', at: minsAgo(20), receptor: 'market-macro', topic: 'macro', entity: 'macro',
        change: 'Treasury 10Y yield eases 6bps', severity: 'info', evidence_url: 'https://example.test/invest/2',
        confidence: 0.5, routes: ['invest'], published: minsAgo(20),
      },
      {
        t: 'signal', key: 'invest:3', at: minsAgo(30), receptor: 'market-macro', topic: 'macro', entity: 'macro',
        change: 'Dollar index slips after CPI print', severity: 'info', evidence_url: 'https://example.test/invest/3',
        confidence: 0.5, routes: ['invest'], published: minsAgo(30),
      },
      {
        t: 'signal', key: 'tc:1', at: minsAgo(10), receptor: 'toolchain-releases', topic: 'toolchain', entity: 'agy',
        change: 'agy 1.5.27 permission preset', severity: 'high', evidence_url: 'https://example.test/tc/1',
        confidence: 0.9, routes: ['TC', 'GUARDIAN'], published: minsAgo(10),
      },
      {
        t: 'signal', key: 'tc:2', at: minsAgo(15), receptor: 'toolchain-releases', topic: 'toolchain', entity: 'codex',
        change: 'codex release note', severity: 'info', evidence_url: 'https://example.test/tc/2',
        confidence: 0.5, routes: ['TC'], published: minsAgo(15),
      },
      {
        t: 'signal', key: 'invest:old', at: minsAgo(windowMin + 120), receptor: 'market-macro', topic: 'macro', entity: 'macro',
        change: 'Old macro headline outside freshness window', severity: 'info', evidence_url: 'https://example.test/invest/old',
        confidence: 0.5, routes: ['invest'], published: minsAgo(windowMin + 120),
      },
    ];
    writeFileSync(ledgerPath, `${rows.map(r => JSON.stringify(r)).join('\n')}\n`);

    const result = readInvestPerception({ stateRoot: root, policy, now: T0 });
    expect(result.ok).toBe(true);
    expect(result.route).toBe('invest');
    expect(result.signals.map(s => s.key)).toEqual(['invest:1', 'invest:2', 'invest:3']);
    expect(result.signals.every(s => !s.stale)).toBe(true);
    expect(result.staleSignals.map(s => ({ key: s.key, stale: s.stale }))).toEqual([{ key: 'invest:old', stale: true }]);
    expect(result.tradeCalls).toBe(0);
    expect(result.reason).toContain('3');
  });

  test('returns empty list and reason when signal ledger is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'invest-perception-missing-'));
    tempDirs.push(root);
    const policy = loadPolicy(POLICY_PATH);

    const result = readInvestPerception({ stateRoot: root, policy, now: T0 });
    expect(result.ok).toBe(false);
    expect(result.signals).toEqual([]);
    expect(result.staleSignals).toEqual([]);
    expect(result.reason.length).toBeGreaterThan(0);
    expect(result.reason).toContain('missing');
    expect(result.tradeCalls).toBe(0);
  });

  test('E1: returns a single-line error reason without throwing on malformed input', () => {
    const malformed = readInvestPerception({ stateRoot: '', now: new Date('invalid') } as never);
    expect(malformed.ok).toBe(false);
    expect(malformed.signals).toEqual([]);
    expect(malformed.reason.length).toBeGreaterThan(0);
    expect(malformed.reason).not.toContain('\n');
    expect(malformed.tradeCalls).toBe(0);

    const nullInput = readInvestPerception(null as never);
    expect(nullInput.ok).toBe(false);
    expect(nullInput.signals).toEqual([]);
    expect(nullInput.reason).not.toContain('\n');

    const badPolicy = readInvestPerception({
      stateRoot: '/tmp',
      policy: { schema: 'signal-receptors/1', ledger: 'signals/external.jsonl', receptors: [null], defaults: { freshness_slo_min: 60 } },
      now: T0,
    } as never);
    expect(badPolicy.ok).toBe(false);
    expect(badPolicy.status).toBe('invalid-input');
    expect(badPolicy.reason).not.toContain('\n');
    expect(badPolicy.tradeCalls).toBe(0);
  });
});
