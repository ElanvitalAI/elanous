// SIM-WORLD supervisors · LLM-SPEND-LEASE-ISSUE (0.4.6 P1) — verifies codex rows receive
// values-free vault leases (0 no-lease-fallback), credit calls settle into spend-settle.jsonl,
// settled spend enforces daily spendCap, and revoked/expired leases fail closed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendSpendObservation } from '../../../nexus/llm-spend-policy/observations.js';
import { readSettledSpend } from '../../../nexus/llm-spend-policy/settle-ledger.js';
import { writeStoredSpendPolicy } from '../../../nexus/llm-spend-policy/store.js';
import { settleLlmCall } from '../../../oauth/llm-call-gate.js';
import { runLiveGate } from '../../../oauth/llm-call-live.js';
import { createInMemoryGuardStore } from '../../../oauth/llm-spend-guard.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

const baseTime = new Date(Date.UTC(2026, 11, 1, 5, 0, 0));
const futureIso = new Date(baseTime.getTime() + 2 * 60 * 60 * 1000).toISOString(); // Source: #41300 2h future lease expiry.

const supLlmSpendLeaseIssue: SimWorldScenario = {
  id: 'SUP-LLM-SPEND-LEASE-ISSUE',
  title: 'codex vault lease resolves cleanly (0 no-lease-fallback) + credit calls settle into spend-settle.jsonl and enforce spendCap + revoked lease fails closed',
  async run(ctx) {
    const policyDir = join(ctx.universeRoot, 'nexus', 'llm-spend-policy');
    const vaultRoot = join(ctx.universeRoot, 'vault-root');
    mkdirSync(policyDir, { recursive: true });
    mkdirSync(join(vaultRoot, 'secrets-lease', 'meta'), { recursive: true });

    await writeStoredSpendPolicy({
      actor: 'sim-spend',
      dir: policyDir,
      document: {
        providers: {
          'codex-default': { kind: 'subscription', provider: 'openai-codex', vault: 'oauth:codex:default', window: { hours: 5 }, capPct: 95, onExhausted: ['openrouter', 'stop'] }, // Source: #41300 mirrors defaultSpendPolicyDoc 5h subscription window.
          openrouter: { kind: 'credit', provider: 'openrouter', spendCap: { dailyUsd: 2 }, models: ['openrouter/sim/model'] },
        },
        roles: { review: { creditOk: true, prefer: ['openrouter/sim/model'] } },
        fallbackOrder: ['codex-default', 'openrouter'],
      },
    });

    // Active codex-default lease in secret-leases.json + active openrouter static lease meta
    writeFileSync(
      join(vaultRoot, 'secret-leases.json'),
      JSON.stringify({
        version: 1,
        leases: [
          {
            leaseId: 'sim-codex-lease-1',
            kind: 'oauth',
            provider: 'codex',
            account: 'default',
            target: { kind: 'config-dir', path: vaultRoot },
            owner: 'sim-owner',
            issuedAt: baseTime.getTime() - 60_000,
            expiresAt: Date.parse(futureIso),
          },
        ],
      }),
      'utf8',
    );
    writeFileSync(
      join(vaultRoot, 'secrets-lease', 'meta', 'openrouter_api_key.json'),
      JSON.stringify({ leaseId: 'sim-or-lease-1', cacheName: 'openrouter_api_key', expiresAt: futureIso }),
      'utf8',
    );

    await appendSpendObservation(
      { id: 'sim-win-ok', row: 'codex-default', provider: 'openai-codex', kind: 'window', source: 'real', observedAt: baseTime.toISOString(), usedPct: 20 },
      policyDir,
    );
    await appendSpendObservation(
      { id: 'sim-bal-ok', row: 'openrouter', provider: 'openrouter', kind: 'balance', source: 'real', observedAt: baseTime.toISOString(), usd: 40 },
      policyDir,
    );

    const common = {
      policyDir,
      now: () => baseTime,
      vaultLeases: { roots: [vaultRoot], now: () => baseTime },
      lowBalanceMailer: async () => {},
    };

    // 1) Codex row receives active lease -> chosen directly, 0 no-lease skips
    const r1 = await runLiveGate({ role: 'review', location: 'host', estimateUsd: 0.5, actor: 'sim' }, common);
    const noLeaseCount1 = r1.skipped.filter((s) => s.why.includes('no-lease')).length;
    if (r1.outcome === 'go') await settleLlmCall(r1.handle, { status: 'ok' });

    // 2) Exhaust codex-default -> openrouter chosen -> settled $1.60 into spend-settle.jsonl
    await appendSpendObservation(
      { id: 'sim-win-full', row: 'codex-default', provider: 'openai-codex', kind: 'window', source: 'real', observedAt: baseTime.toISOString(), usedPct: 100 },
      policyDir,
    );
    const r2 = await runLiveGate({ role: 'review', location: 'host', models: ['openrouter/sim/model'], estimateUsd: 1.6, actor: 'sim' }, common);
    let r2Settled = false;
    if (r2.outcome === 'go') {
      const s2 = await settleLlmCall(r2.handle, { status: 'ok', actualUsd: 1.6 });
      r2Settled = s2.committed && s2.spendRecorded;
    }
    const settled = await readSettledSpend(policyDir);

    // 3) Next credit call ($0.60) exceeds $2.00 daily cap -> fail-closed stop
    const r3 = await runLiveGate({ role: 'review', location: 'host', models: ['openrouter/sim/model'], estimateUsd: 0.6, actor: 'sim' }, common);

    // 4) Revoke codex lease -> fail-closed stop with no-lease:revoked
    writeFileSync(
      join(vaultRoot, 'secret-leases.json'),
      JSON.stringify({
        version: 1,
        leases: [
          {
            leaseId: 'sim-codex-lease-1',
            kind: 'oauth',
            provider: 'codex',
            account: 'default',
            target: { kind: 'config-dir', path: vaultRoot },
            owner: 'sim-owner',
            issuedAt: baseTime.getTime() - 60_000,
            expiresAt: Date.parse(futureIso),
            revokedAt: baseTime.getTime() - 1000,
          },
        ],
      }),
      'utf8',
    );
    await appendSpendObservation(
      { id: 'sim-win-reset', row: 'codex-default', provider: 'openai-codex', kind: 'window', source: 'real', observedAt: baseTime.toISOString(), usedPct: 5 },
      policyDir,
    );
    const r4 = await runLiveGate(
      { role: 'authoring', location: 'host', actor: 'sim' },
      { ...common, memory: createInMemoryGuardStore() },
    );

    ctx.recorder.event('llm-spend-lease-issue', {
      r1Outcome: r1.outcome,
      r1Row: r1.outcome === 'go' ? r1.row : null,
      noLeaseCount1,
      r2Outcome: r2.outcome,
      r2Row: r2.outcome === 'go' ? r2.row : null,
      r2Settled,
      settledCount: settled.length,
      r3Outcome: r3.outcome,
      r4Outcome: r4.outcome,
    });

    const ok =
      r1.outcome === 'go' && r1.row === 'codex-default' && noLeaseCount1 === 0
      && r2.outcome === 'go' && r2.row === 'openrouter' && r2Settled
      && settled.length === 1 && settled[0]!.row === 'openrouter' && settled[0]!.usd === 1.6
      && r3.outcome === 'stop' && r3.reason.includes('spend-cap-exceeded:today')
      && r4.outcome === 'stop' && r4.reason.includes('no-lease:revoked');

    if (ok) return { ok: true };
    return fail('llm-spend-lease-issue invariant failed', JSON.stringify({ r1, r2, r2Settled, settled, r3, r4 }));
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [supLlmSpendLeaseIssue];
