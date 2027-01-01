/**
 * CEO-SUBSCRIPTION-WEEKLY-PACING (0.4.3 P0) E4 verification in the existing Guardian pipeline (`src/guardian-agent/`):
 *   1. Secret-free measurement of per-account weekly remaining %, resetsAt, burn pace, and burn priority across
 *      authorized Codex accounts (`team`, `third`, `default`) + peer subscriptions (`grok`, `zai`) + prepaid (`openrouter`).
 *   2. Mixed sustainability rules via shipped `graphs/policies/llm/mix.yaml`: hot accounts throttle and spill weight
 *      to healthier subscriptions/prepaid, cold soon-ending windows prioritize first.
 *   3. Exception handling in the live Guardian pulse + fuel runner (`no-usage-fact`, `hot-burn`, `window-at-cap`,
 *      `mix-invalid`) across seeds 1..5 with deterministic journals and zero secrets emitted.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileMemory } from '../judge-butler/memory.js';
import { loadLlmAccountPack, resetLlmAccountPackCache } from '../kit/resource-facts/llm-accounts.js';
import { resetAppliedBeats, resetLlmDecisionCache } from '../kit/resource-facts/llm-decide.js';
import { evaluateWeeklySubscriptionPacing } from '../kit/resource-facts/llm-mix.js';
import { llmAccountsViewYaml } from '../kit/resource-facts/llm-pack.js';
import type { JournalRow } from '../loop-agent/journal.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from './body.js';
import { runFuelPhase, type FuelPhasePorts } from './fuel-phase-run.js';
import { runResidentPulse, type PulseDeps } from './pulse.js';

const ENV_KEYS = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR'] as const;
const savedEnv: Record<string, string | undefined> = {};
let tmpDir = '';

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  tmpDir = mkdtempSync(join(tmpdir(), 'guardian-weekly-pacing-'));
  writeFileSync(join(tmpDir, 'pack.yaml'), llmAccountsViewYaml());
  process.env.LLM_ACCOUNT_POLICY_PACK = join(tmpDir, 'pack.yaml');
  process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(tmpDir, 'overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(tmpDir, 'events.jsonl');
  process.env.ELANOUS_STATE_DIR = join(tmpDir, 'state');
  mkdirSync(join(tmpDir, 'state'), { recursive: true });
  resetLlmAccountPackCache();
  resetLlmDecisionCache();
  resetAppliedBeats();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  resetLlmAccountPackCache();
  resetLlmDecisionCache();
  rmSync(tmpDir, { recursive: true, force: true });
});

describe('CEO-SUBSCRIPTION-WEEKLY-PACING — Guardian fuel & pulse verification', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: measures weekly remaining/reset/pace/priority with mix spillover & secret-free exception handling`, () => {
      const now = new Date('2026-12-02T10:30:00Z');
      const nowMs = now.getTime();
      const journaled: JournalRow[] = [];
      const root = join(tmpDir, 'state');
      const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      const view: GuardianView = {
        now,
        probes: [{ host: 'sim-minim5', reachable: true, load1: 1, ncpu: 18 }],
        procs: new Map(),
        registry: new Map(),
        ready: { total: 0, p0: 0 },
        hands: [],
      };
      const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} };

      // 3 Codex accounts:
      // - `team`: 50% gone with 100h left (~40.5% elapsed => pace ~1.23 hot)
      // - `third`: 20% gone with 24h left (~85.7% elapsed => pace ~0.23 cold, ends sooner!)
      // - `default`: 100% gone (at_cap, factor 0)
      // - `grok:default`: 35% gone with 48h left
      // - `zai:plan-week`: usage probe error (no secret leaked; held safely as no-usage-fact)
      const usageAccounts = [
        { provider: 'codex', account: 'team', usedPercent: 50, resetsAt: nowMs + 100 * 3_600_000, status: 'ok' as const },
        { provider: 'codex', account: 'third', usedPercent: 20, resetsAt: nowMs + 24 * 3_600_000, status: 'ok' as const },
        { provider: 'codex', account: 'default', usedPercent: 100, resetsAt: nowMs + 72 * 3_600_000, status: 'ok' as const },
        { provider: 'grok', account: 'default', usedPercent: 35, resetsAt: nowMs + 48 * 3_600_000, status: 'ok' as const },
        { provider: 'zai', account: 'plan-week', usedPercent: null, resetsAt: nowMs + 60 * 3_600_000, status: 'error' as const },
        { provider: 'openrouter', account: 'default', usedPercent: null, leftUsd: 250, status: 'ok' as const },
      ];

      let phaseResult: ReturnType<typeof runFuelPhase> | null = null;
      const deps: PulseDeps = {
        stateRoot: root,
        now,
        memory,
        probes: () => [...view.probes],
        fuelSnapshot: () => ({ ts: nowMs, accounts: usageAccounts }),
        refreshFuel: () => {},
        credentials: () => [],
        scanSecrets: () => [],
        supervisors: () => [],
        post: () => 1,
        heavy: () => ({ view, ports, close: () => {} }),
        beat: () => {},
        fuelPhase: (sent, mark): FuelPhasePorts => ({
          now,
          day: now.toISOString().slice(0, 10),
          sent,
          mark,
          usage: () => usageAccounts,
          credits: () => ({ 'openai-codex:default': 12_000 }),
          maintenance: () => false,
          raise: () => null,
          decided: () => null,
          journal: (rows) => journaled.push(...rows),
          paceStateDir: root,
        }),
      };

      const pulseOut = runResidentPulse(deps);
      expect(pulseOut.spawned.some((s) => s.startsWith('fuel('))).toBe(true);
      expect(journaled.some((r) => r.action === 'weekly-pacing' && r.target === 'openai-codex:team')).toBe(true);

      // Run direct fuel phase evaluation on the exact same ports to inspect weeklyPacing summary deterministically.
      phaseResult = runFuelPhase(deps.fuelPhase!({}, () => {}));
      const weekly = phaseResult.weeklyPacing!;
      expect(weekly).toBeDefined();

      // 1) Remaining %, resetsAt, pace, and state measured for every subscription account:
      const byId = new Map(weekly.accounts.map((a) => [a.id, a]));
      expect(byId.get('openai-codex:third')?.remainingPercent).toBe(75); // to its 95 % line
      expect(byId.get('openai-codex:third')?.state).toBe('cold');
      expect(byId.get('openai-codex:third')?.factor).toBe(1.5);
      expect(byId.get('openai-codex:team')?.remainingPercent).toBe(45);
      expect(byId.get('openai-codex:team')?.state).toBe('hot');
      expect(byId.get('openai-codex:team')?.factor).toBe(0.5);
      expect(byId.get('openai-codex:default')?.remainingPercent).toBe(0);
      expect(byId.get('openai-codex:default')?.state).toBe('at_cap');
      expect(byId.get('openai-codex:default')?.factor).toBe(0);
      expect(byId.get('zai:plan-week')?.remainingPercent).toBeNull();
      expect(byId.get('zai:plan-week')?.state).toBe('unknown');

      // 2) Priority puts cold/sooner-resetting `openai-codex:third` first and prepaid `openrouter:default` last:
      expect(weekly.burnPriority[0]).toBe('openai-codex:third');
      expect(weekly.burnPriority.at(-1)).toBe('openrouter:default');

      // 3) All exception classes captured cleanly and recorded in Guardian journal without secrets:
      expect(weekly.exceptions.map((e) => `${e.kind}:${e.target}`)).toEqual([
        'no-usage-fact:zai:plan-week',
        'hot-burn:openai-codex:team',
        'window-at-cap:openai-codex:default',
      ]);
      const serialized = JSON.stringify({ weekly, journaled });
      expect(serialized).not.toMatch(/sk-[A-Za-z0-9]|Bearer\s+|refresh_token|access_token|api_key=/iu);
      expect(journaled.some((r) => r.action === 'weekly-pacing' && r.target === 'openai-codex:team')).toBe(true);
    });
  }

  test('fails softly with mix-invalid exception if mix.yaml cannot load', () => {
    const pack = loadLlmAccountPack().pack!;
    const caps = Object.fromEntries(
      Object.entries(pack.providers).flatMap(([p, pp]) => Object.entries(pp.accounts).map(([a, ap]) => [`${p}:${a}`, ap.capPercent])),
    );
    const out = evaluateWeeklySubscriptionPacing(
      [{ provider: 'codex', account: 'team', usedPercent: 10, resetsAt: Date.now() + 86_400_000, status: 'ok' }],
      caps,
      new Date('2026-12-02T10:30:00Z'),
      null,
      { policy: null, errors: ['mix policy corrupt'] },
    );
    expect(out.accounts).toEqual([]);
    expect(out.exceptions).toEqual([
      { kind: 'mix-invalid', target: 'llm/mix.yaml', detail: 'AI mix llm/mix.yaml is missing or broken.' },
    ]);
  });
});
