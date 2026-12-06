// LLM-SPEND-METERING E4 sim (0.4.3 P0 · owner GUARDIAN):
// Verifies per-call identity, purpose, token, and USD spend metering on the allocation lease ledger:
//   - `eln alloc top --provider openai-codex` shows per-seat tokens & USD
//   - OpenRouter paid calls show per-seat / per-loop-agent paidUsd
//   - `logAgentTurnUsage` live hook meters directly into the ledger
//   - unattributed share ≤ 5%
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logAgentTurnUsage } from '../../llm.js';
import {
  allocView,
  byWho,
  formatTopSpendTable,
  inferSpendPurpose,
  meterLlmCallSpend,
  meteringKpi,
  resolveSpendIdentity,
  topConsumers,
} from './index.js';

const dirs: string[] = [];
const prevEnv = {
  meterPath: process.env.ELANOUS_SPEND_METER_PATH,
  seat: process.env.ELANOUS_SEAT,
  track: process.env.ELANOUS_TRACK,
  agent: process.env.ELANOUS_AGENT_ID,
};

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  if (prevEnv.meterPath === undefined) delete process.env.ELANOUS_SPEND_METER_PATH; else process.env.ELANOUS_SPEND_METER_PATH = prevEnv.meterPath;
  if (prevEnv.seat === undefined) delete process.env.ELANOUS_SEAT; else process.env.ELANOUS_SEAT = prevEnv.seat;
  if (prevEnv.track === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = prevEnv.track;
  if (prevEnv.agent === undefined) delete process.env.ELANOUS_AGENT_ID; else process.env.ELANOUS_AGENT_ID = prevEnv.agent;
});

describe('LLM-SPEND-METERING — per-call identity, purpose, tokens, and cost metering', () => {
  test('alloc top --provider openai-codex reports per-seat tokens and USD with unattributed <= 5%', async () => {
    const root = mkdtempSync(join(tmpdir(), 'llm-spend-meter-'));
    dirs.push(root);
    const ledgerPath = join(root, 'resource-ledger', 'events.jsonl');
    let tick = Date.parse('2026-12-01T10:00:00.000Z');
    const clock = () => { tick += 1000; return new Date(tick); };

    // 20 attributed calls across seats & loop agents + 1 unattributed call => unattributed = 1/21 = 4.76% <= 5%
    const codexCalls = [
      { seat: 'WORKER-1', envKey: 'ELANOUS_TRACK', inTok: 1200, outTok: 400, usd: 0.04, site: 'agent-turn' },
      { seat: 'WORKER-1', envKey: 'ELANOUS_TRACK', inTok: 1800, outTok: 600, usd: 0.06, site: 'agent-turn' },
      { seat: 'WORKER-2', envKey: 'ELANOUS_SEAT_ID', inTok: 2000, outTok: 500, usd: 0.05, site: 'self-review' },
      { seat: 'WORKER-2', envKey: 'ELANOUS_SEAT_ID', inTok: 1500, outTok: 500, usd: 0.04, site: 'self-review' },
      { seat: 'WORKER-3', envKey: 'ELANOUS_ACTOR', inTok: 900, outTok: 300, usd: 0.02, site: 'compaction' },
      { seat: 'WORKER-3', envKey: 'ELANOUS_ACTOR', inTok: 600, outTok: 200, usd: 0.01, site: 'compaction' },
    ];
    for (const c of codexCalls) {
      const r = meterLlmCallSpend({
        provider: 'openai-codex',
        model: 'sim-codex-model',
        inputTokens: c.inTok,
        outputTokens: c.outTok,
        usd: c.usd,
        billing: 'paid',
        site: c.site,
      }, { path: ledgerPath, now: clock, env: { [c.envKey]: c.seat }, cwd: '/tmp' });
      expect(r.recorded).toBe(true);
      expect(r.tokens).toBe(c.inTok + c.outTok);
    }

    // Seat resolved via cwd `seat-state/<SEAT>` + loop agents via ELANOUS_AGENT_ID
    for (let i = 0; i < 6; i++) {
      meterLlmCallSpend({
        provider: 'openai-codex',
        model: 'sim-codex-model',
        inputTokens: 500,
        outputTokens: 250,
        usd: 0.015,
        billing: 'paid',
        site: 'judge-turn',
      }, { path: ledgerPath, now: clock, env: {}, cwd: '/tmp/work/seat-state/COORD-A/run' });
    }
    for (let i = 0; i < 4; i++) {
      meterLlmCallSpend({
        provider: 'openrouter',
        model: 'sim-or-model',
        inputTokens: 800,
        outputTokens: 200,
        usd: 0.03,
        billing: 'paid',
        site: 'loop-voice',
      }, { path: ledgerPath, now: clock, env: { ELANOUS_AGENT_ID: 'loop-steward' }, cwd: '/tmp' });
    }
    for (let i = 0; i < 4; i++) {
      meterLlmCallSpend({
        provider: 'openrouter',
        model: 'sim-or-model',
        inputTokens: 400,
        outputTokens: 100,
        usd: 0.01,
        billing: 'paid',
        seatHint: 'WORKER-4',
        site: 'domain-brief',
      }, { path: ledgerPath, now: clock, env: {}, cwd: '/tmp' });
    }
    // Single unattributed edge call
    meterLlmCallSpend({
      provider: 'openai-codex',
      model: 'sim-codex-model',
      inputTokens: 100,
      outputTokens: 50,
      usd: 0.005,
      billing: 'paid',
      site: 'agent-turn',
    }, { path: ledgerPath, now: clock, env: {}, cwd: '/tmp' });

    const view = await allocView({ path: ledgerPath, now: clock, snapshot: () => null });
    const kpi = meteringKpi(view.rows);
    expect(kpi.total).toBe(21);
    expect(kpi.unattributed).toBe(1);
    expect(kpi.unattributedShare).toBeCloseTo(1 / 21, 5);
    expect(kpi.unspecified).toBe(0);

    // `eln alloc top --provider openai-codex` (provider alias normalizes to 'codex')
    const codexTop = topConsumers(view.rows, view.policy, 'openai-codex');
    const byKey = new Map(codexTop.map(g => [g.key, g] as const));
    expect(byKey.get('seat:WORKER-1')).toMatchObject({ tokens: 4000, usd: 0.1 });
    expect(byKey.get('seat:WORKER-2')).toMatchObject({ tokens: 4500, usd: 0.09 });
    expect(byKey.get('seat:WORKER-3')).toMatchObject({ tokens: 2000, usd: 0.03 });
    expect(byKey.get('seat:COORD-A')).toMatchObject({ tokens: 4500, usd: 0.09 });

    const table = formatTopSpendTable(view.rows, view.policy, 'openai-codex');
    expect(table.text).toContain('seat:WORKER-1');
    expect(table.text).toContain('tok 4500');
    expect(table.text).toContain('미터링 KPI');

    // OpenRouter paid spend attributed to both loop-agent and seat
    const orTop = topConsumers(view.rows, view.policy, 'openrouter');
    const orByKey = new Map(orTop.map(g => [g.key, g] as const));
    expect(orByKey.get('loop-agent:loop-steward')).toMatchObject({ tokens: 4000, paidUsd: 0.12 });
    expect(orByKey.get('seat:WORKER-4')).toMatchObject({ tokens: 2000, paidUsd: 0.04 });

    // `byWho` aggregates across providers with non-zero tokens
    const allWho = byWho(view.rows, view.policy);
    expect(allWho.filter(g => g.tokens === 0)).toEqual([]);
    expect(allWho.reduce((sum, g) => sum + g.tokens, 0)).toBe(21150);
  });

  test('logAgentTurnUsage live hook meters spend into ELANOUS_SPEND_METER_PATH and infers purpose', async () => {
    const root = mkdtempSync(join(tmpdir(), 'llm-spend-hook-'));
    dirs.push(root);
    const ledgerPath = join(root, 'resource-ledger', 'events.jsonl');
    process.env.ELANOUS_SPEND_METER_PATH = ledgerPath;
    process.env.ELANOUS_TRACK = 'WORKER-HOOK';
    delete process.env.ELANOUS_SEAT;
    delete process.env.ELANOUS_AGENT_ID;

    logAgentTurnUsage('sim-model', { inputTokens: 320, outputTokens: 180, provider: 'openai' }, {
      providerName: 'openai-codex',
      site: 'self-review',
      role: 'review' as never,
    });

    const view = await allocView({ path: ledgerPath, snapshot: () => null });
    expect(view.rows.length).toBe(1);
    expect(view.rows[0]!.who.id).toBe('WORKER-HOOK');
    expect(view.rows[0]!.purpose.kind).toBe('review');
    expect(view.rows[0]!.usage).toMatchObject({ inputTokens: 320, outputTokens: 180, basis: 'caller' });

    expect(inferSpendPurpose({ site: 'compaction' }).kind).toBe('compaction');
    expect(inferSpendPurpose({ site: 'loop-voice' }).kind).toBe('voice');
    expect(inferSpendPurpose({ site: 'pregate' }).kind).toBe('gate');
    expect(resolveSpendIdentity({ env: {}, cwd: '/tmp', roleHint: 'guardian' })).toMatchObject({ kind: 'loop-agent', id: 'guardian' });
  });

  test('SPEND-METER-APPEND-ONLY: a fresh id appends without reading the ledger · a caller id is still de-duplicated', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spend-append-only-'));
    dirs.push(dir);
    const path = join(dir, 'events.jsonl');
    // a ledger the meter could not parse: a read inside the lock would throw (→ recorded:false) — the append path never reads it
    writeFileSync(path, '{not json\n');
    const fresh = meterLlmCallSpend({ provider: 'codex', model: 'gpt-6-luna', inputTokens: 10, outputTokens: 5 }, { path });
    expect(fresh.recorded).toBe(true);
    const clean = join(dir, 'clean.jsonl');
    const first = meterLlmCallSpend({ id: 'al-seat-turn-retry-000001', provider: 'codex', inputTokens: 1, outputTokens: 1 }, { path: clean });
    const again = meterLlmCallSpend({ id: 'al-seat-turn-retry-000001', provider: 'codex', inputTokens: 1, outputTokens: 1 }, { path: clean });
    expect([first.recorded, again.recorded]).toEqual([true, false]);
  });
});
