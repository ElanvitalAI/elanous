import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { loadPolicy, readInvestPerception, type LedgerRow } from '../../../kit/signal-receptors/index.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const POLICY_PATH = join(REPO, 'graphs/policies/signal-receptors.yaml');
const T0 = new Date('2026-12-09T12:00:00.000Z');
const minsAgo = (min: number): string => new Date(T0.getTime() - min * 60_000).toISOString();

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'INVEST-PERCEPTION-READ',
  title: 'Invest organ reads external signals with freshness, stale marking, missing-ledger reason, and 0 trade calls',
  async run(ctx) {
    const root = ctx.universeRoot;
    const cli = await simCli(['--config-dir', root, 'where'], { stateRoot: root, configRoot: root });
    if (cli.exitCode !== 0 || cli.stateRoot !== root) {
      return { ok: false, reason: 'test-universe isolation check failed', diff: JSON.stringify(cli) };
    }

    const policy = loadPolicy(POLICY_PATH);
    const windowMin = policy.defaults.invest_perception_window_min ?? policy.defaults.freshness_slo_min;

    // 1. Missing ledger -> empty list + reason + 0 trade calls
    const missing = readInvestPerception({ stateRoot: root, policyPath: POLICY_PATH, now: T0 });
    if (missing.ok || missing.status !== 'missing-ledger' || missing.signals.length !== 0 || missing.staleSignals.length !== 0 || !missing.reason || missing.tradeCalls !== 0) {
      return { ok: false, reason: 'missing-ledger contract failed', diff: JSON.stringify(missing) };
    }

    // 2. Fixture ledger: invest 3 (fresh) + TC 2 + old invest 1 (stale)
    const ledgerPath = join(root, policy.ledger);
    mkdirSync(dirname(ledgerPath), { recursive: true });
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

    const read = readInvestPerception({ stateRoot: root, policyPath: POLICY_PATH, now: T0 });
    const freshKeys = read.signals.map(s => s.key);
    const staleKeys = read.staleSignals.map(s => ({ key: s.key, stale: s.stale }));
    if (
      !read.ok
      || read.route !== 'invest'
      || JSON.stringify(freshKeys) !== JSON.stringify(['invest:1', 'invest:2', 'invest:3'])
      || read.signals.some(s => s.stale)
      || JSON.stringify(staleKeys) !== JSON.stringify([{ key: 'invest:old', stale: true }])
      || read.tradeCalls !== 0
    ) {
      return { ok: false, reason: 'invest perception read mismatch', diff: JSON.stringify({ freshKeys, staleKeys, tradeCalls: read.tradeCalls }) };
    }

    // 3. E1 malformed input -> single-line error reason, no throw
    const malformed = readInvestPerception({ stateRoot: '', now: new Date('invalid') } as never);
    if (malformed.ok || malformed.status !== 'invalid-input' || malformed.signals.length !== 0 || !malformed.reason || malformed.reason.includes('\n') || malformed.tradeCalls !== 0) {
      return { ok: false, reason: 'malformed input contract failed', diff: JSON.stringify(malformed) };
    }

    ctx.recorder.event('invest.perception.read', {
      freshCount: read.signals.length,
      staleCount: read.staleSignals.length,
      missingStatus: missing.status,
      malformedStatus: malformed.status,
      tradeCalls: read.tradeCalls,
    });
    return { ok: true };
  },
}];
