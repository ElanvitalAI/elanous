// E4 simulation for LLM-POLICY-POD-SNAPSHOT (0.4.6 P1):
// Proves across 5 seeds that host `decideLlmAccounts` decisions (route order / demote, rotateAtPercent, skip, credits,
// quotaPolicy + revision/phase) travel in the Pod config-snapshot envelope and cause a Pod child (with
// `ELANOUS_SUBSTRATE=pod` and ZERO image policy-pack reads) to follow host demotions, skips, thresholds, and credits.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UserConfig } from '../../user-config/types.js';
import { loadLlmAccountPack, resetLlmAccountPackCache } from '../../kit/resource-facts/llm-accounts.js';
import {
  decidedPodAccountPolicy,
  resetAppliedBeats,
  resetLlmDecisionCache,
} from '../../kit/resource-facts/llm-decide.js';
import { setOverride } from '../../kit/resource-facts/llm-override.js';
import { recordLlmPolicyEvent } from '../../resource-ledger/resource-ledger.js';
import { decideCodexRotation, type RotationCandidate } from '../../oauth/codex-account-rotation.js';
import { resolveCodexAccountForRun, _resetCodexRotationPinForTesting, _setRotationConfigReaderForTesting, _setCodexAccountOutboundSenderForTesting } from '../../oauth/codex-account-store.js';
import { saveTokens } from '../../oauth/store.js';
import { writeQuotaSignal } from '../../budget/codex-reset-credit-state.js';
import { readCodexCreditAccounts } from '../../oauth/codex-credit-accounts.js';
import { resolveCodexQuotaPolicy } from '../../oauth/codex-quota-policy.js';
import { buildPodConfigSnapshot, verifyPodConfigSnapshotEnvelope } from './pod-config-snapshot.js';

const ENV_KEYS = [
  'LLM_ACCOUNT_POLICY_PACK',
  'LLM_ACCOUNT_POLICY_OVERLAY',
  'RESOURCE_FACTS_LEDGER',
  'ELANOUS_CODEX_QUOTA_POLICY',
  'ELANOUS_STATE_DIR',
  'ELANOUS_SUBSTRATE',
  'CODEX_HOME',
  'ELANOUS_CODEX_ACCOUNT',
] as const;

let tempDir = '';
const savedEnv: Record<string, string | undefined> = {};

function writeHostState(phase: string, levels: Record<string, string>, at: string): void {
  recordLlmPolicyEvent({
    event: 'llm-state',
    at,
    by: 'GUARDIAN',
    revision: null,
    phase,
    phaseSince: at,
    levels: Object.fromEntries(Object.entries(levels).map(([k, level]) => [k, { level: level as 'L0', since: at }])),
  }, process.env.RESOURCE_FACTS_LEDGER!);
  resetLlmDecisionCache();
}

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  // TMPDIR may point inside ~/.elanous; the ledger's test guard correctly refuses writes there.
  tempDir = mkdtempSync(join('/tmp', 'llm-policy-pod-snapshot-'));
  writeFileSync(join(tempDir, 'pack.yaml'), `version: 1
providers:
  openai-codex:
    order: [default, team, third]
    accounts:
      default: { subscription_cap_percent: 95, credits: false }
      team: { subscription_cap_percent: 95, credits: false }
      third: { subscription_cap_percent: 95, credits: false }
`, 'utf8');
  process.env.LLM_ACCOUNT_POLICY_PACK = join(tempDir, 'pack.yaml');
  process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(tempDir, 'overlay.yaml');
  process.env.RESOURCE_FACTS_LEDGER = join(tempDir, 'events.jsonl');
  process.env.ELANOUS_STATE_DIR = join(tempDir, 'state');
  delete process.env.ELANOUS_CODEX_QUOTA_POLICY;
  delete process.env.ELANOUS_SUBSTRATE;
  resetLlmAccountPackCache();
  resetLlmDecisionCache();
  resetAppliedBeats();
});

afterEach(() => {
  _resetCodexRotationPinForTesting();
  _setRotationConfigReaderForTesting(null);
  _setCodexAccountOutboundSenderForTesting(null);
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  resetLlmAccountPackCache();
  resetLlmDecisionCache();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('LLM-POLICY-POD-SNAPSHOT', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    test(`seed ${seed}: Pod child rotation follows host demote, skip, rotateAtPercent, and credits from snapshot envelope`, () => {
      // 1. Host evaluates policy pack with active skip + demote overrides:
      //    - `default`: skipped (rotateAtPercent=0) & credits OFF
      //    - `team`: demoted (drops behind `third` in route order)
      //    - `third`: remains first routable account
      writeFileSync(
        join(tempDir, 'overlay.yaml'),
        [
          `# seed ${seed}`,
          'providers:',
          '  openai-codex:',
          '    accounts:',
          '      default: { credits: false }',
          '      third: { subscription_cap_percent: 80 }',
        ].join('\n') + '\n',
        'utf8',
      );
      writeHostState('normal', {
        'openai-codex:default': 'L0',
        'openai-codex:team': 'L0',
        'openai-codex:third': 'L0',
      }, '2026-12-02T01:00:00.000Z');
      expect(setOverride({ by: 'OP', scope: 'openai-codex:default', action: 'skip', why: `seed-${seed}-skip-default` })).toHaveProperty('event');
      expect(setOverride({ by: 'OP', scope: 'openai-codex:team', action: 'demote', why: `seed-${seed}-demote-team` })).toHaveProperty('event');
      resetLlmAccountPackCache();
      resetLlmDecisionCache();

      const hostDecision = decidedPodAccountPolicy('pod-snapshot');
      expect(hostDecision).toBeDefined();
      expect(typeof hostDecision!.revision).toBe('string');
      expect(hostDecision!.skipped).toContain('default');
      expect(hostDecision!.rotateAtPercent.default).toBe(0);
      expect(hostDecision!.rotateAtPercent.third).toBe(80);
      expect(hostDecision!.routeOrder.indexOf('third')).toBe(0);
      expect(hostDecision!.routeOrder).not.toContain('default');
      expect(hostDecision!.creditAccounts).toEqual([]);
      expect(hostDecision!.quotaPolicy).toBe('fallback');

      // 2. Host builds Pod config snapshot with a stale host config (opposite order, credits on, high secret values).
      const hostConfig = {
        llm: {
          fallbackChain: ['grok'],
          codexAccountOrder: ['default', 'team', 'third'],
          codexAccountRotationThresholdPercentByAccount: { default: 95, team: 95, third: 95 },
          codexQuotaPolicy: 'credits',
          codexCreditAccounts: ['default'],
          apiKey: 'secret-never-copy',
        },
        harness: { worktreeAddTimeoutSec: 900 },
      } as unknown as UserConfig;

      const snapshot = buildPodConfigSnapshot(hostConfig, {
        steps: ['codex-rotate', 'openrouter'],
        overage: 'stop',
        worktreeAddTimeoutSec: 1200,
        accountPolicy: hostDecision,
      });

      // Envelope carries BOTH effective values and policy revision, passes integrity check, and leaks zero secrets.
      const verification = verifyPodConfigSnapshotEnvelope(snapshot.envelopeJson, snapshot.configJson);
      expect(verification.ok).toBe(true);
      expect(verification.policy?.revision).toBe(hostDecision!.revision);
      expect(verification.policy?.phase).toBe('normal');
      expect(verification.policy?.routeOrder).toEqual(['third', 'team']);
      expect(verification.policy?.skipped).toEqual(['default']);
      expect(verification.policy?.rotateAtPercent).toEqual({ default: 0, team: 95, third: 80 });
      expect(verification.policy?.creditAccounts).toEqual([]);
      expect(verification.policy?.quotaPolicy).toBe('fallback');
      expect(snapshot.envelopeJson).not.toMatch(/secret-never-copy|apiKey/i);
      expect(snapshot.sources['llm.codexAccountOrder']).toBe('host-resource-facts');
      expect(snapshot.sources['llm.codexQuotaPolicy']).toBe('host-resource-facts');
      expect(snapshot.sources['llm.codexAccountRotationThresholdPercentByAccount.default']).toBe('host-resource-facts');

      // Tampering with envelope revision fails closed.
      const tamperedEnvelope = JSON.parse(snapshot.envelopeJson) as { policy: { revision: string } };
      tamperedEnvelope.policy.revision = 'tampered-rev';
      expect(verifyPodConfigSnapshotEnvelope(JSON.stringify(tamperedEnvelope), snapshot.configJson).ok).toBe(false);

      // 3. Simulate Pod child execution: ELANOUS_SUBSTRATE='pod' and NO policy pack on disk.
      process.env.ELANOUS_SUBSTRATE = 'pod';
      delete process.env.LLM_ACCOUNT_POLICY_PACK;
      resetLlmAccountPackCache();
      resetLlmDecisionCache();
      expect(loadLlmAccountPack().pack).toBeNull();

      const podConfig = JSON.parse(snapshot.configJson) as UserConfig;
      const candidates: RotationCandidate[] = [
        { name: 'default', storeKey: 'openai-codex', home: '/creds/codex-default', usedPercent: 5, reached: undefined },
        { name: 'team', storeKey: 'openai-codex:team', home: '/creds/codex-team', usedPercent: 10, reached: undefined },
        { name: 'third', storeKey: 'openai-codex:third', home: '/creds/codex-third', usedPercent: 15, reached: undefined },
      ];

      // (a) Starting on skipped `default` (even at 5% usage) -> immediately rotates away to `third` (host demoted `team`!).
      const fromSkipped = decideCodexRotation({
        enabled: true,
        explicit: false,
        current: { name: 'default', storeKey: 'openai-codex', home: '/creds/codex-default', source: 'default' },
        currentUsedPercent: 5,
        currentReached: undefined,
        resetCreditAvailability: 'unavailable',
        candidates,
        accountOrder: podConfig.llm?.codexAccountOrder,
        thresholdPercentByAccount: podConfig.llm?.codexAccountRotationThresholdPercentByAccount,
      });
      expect(fromSkipped.reason).toBe('rotated');
      expect(fromSkipped.to?.name).toBe('third');

      // (b) When `third` reaches its host-decided cap (80%) -> rotates to demoted `team`, NEVER to skipped `default`!
      const fromCappedThird = decideCodexRotation({
        enabled: true,
        explicit: false,
        current: { name: 'third', storeKey: 'openai-codex:third', home: '/creds/codex-third', source: 'default' },
        currentUsedPercent: 80,
        currentReached: undefined,
        resetCreditAvailability: 'unavailable',
        candidates: [
          candidates[0]!,
          candidates[1]!,
          { ...candidates[2]!, usedPercent: 80 },
        ],
        accountOrder: podConfig.llm?.codexAccountOrder,
        thresholdPercentByAccount: podConfig.llm?.codexAccountRotationThresholdPercentByAccount,
      });
      expect(fromCappedThird.reason).toBe('rotated');
      expect(fromCappedThird.to?.name).toBe('team');

      // Unknown usage must not make the host-skipped account eligible again.
      const unknownSkipped = decideCodexRotation({
        enabled: true,
        explicit: false,
        current: { name: 'third', storeKey: 'openai-codex:third', home: '/creds/codex-third', source: 'default' },
        currentUsedPercent: 80,
        currentReached: undefined,
        resetCreditAvailability: 'unavailable',
        candidates: [{ ...candidates[0]!, usedPercent: undefined }, candidates[1]!, { ...candidates[2]!, usedPercent: 80 }],
        accountOrder: podConfig.llm?.codexAccountOrder,
        thresholdPercentByAccount: podConfig.llm?.codexAccountRotationThresholdPercentByAccount,
      });
      expect(unknownSkipped.reason).toBe('rotated');
      expect(unknownSkipped.to?.name).toBe('team');

      // Exercise the actual Pod child resolver with an extra account absent from the host route.
      const storePath = join(tempDir, 'auth.json');
      const tokens = { accessToken: 'fixture', refreshToken: 'fixture', expiresAt: Date.now() + 3600000 };
      for (const [name, used] of [['default', 5], ['team', 10], ['third', 15], ['aardvark', 1]] as const) {
        const home = join(tempDir, `home-${name}`);
        mkdirSync(home, { recursive: true });
        saveTokens(name === 'default' ? 'openai-codex' : `openai-codex:${name}`, tokens, { authMode: 'chatgpt', codexHome: home, mirrorCodex: false }, storePath);
        writeQuotaSignal(undefined, used, home);
      }
      process.env.CODEX_HOME = join(tempDir, 'home-default');
      delete process.env.ELANOUS_CODEX_ACCOUNT;
      _setRotationConfigReaderForTesting(() => podConfig);
      _setCodexAccountOutboundSenderForTesting(() => true);
      const resolved = resolveCodexAccountForRun({ ...process.env, ELANOUS_RUN_ID: `pod-seed-${seed}` }, { storePath, counterPath: join(tempDir, 'counter.json') });
      expect(resolved.name).toBe('third');
      if (seed === 2) {
        _resetCodexRotationPinForTesting();
        const hostResolved = resolveCodexAccountForRun({ ...process.env, ELANOUS_SUBSTRATE: 'host', ELANOUS_RUN_ID: 'pod-seed-2' }, { storePath, counterPath: join(tempDir, 'host-counter.json') });
        expect(hostResolved.name).toBe('team');
      }

      // (c) Quota policy and credit allowlist inside Pod match host decision (`fallback` + empty credit list).
      expect(resolveCodexQuotaPolicy(podConfig.llm)).toEqual({ policy: 'fallback', source: 'config' });
      expect(readCodexCreditAccounts(() => podConfig.llm, () => undefined)).toEqual({ names: [], source: 'config' });
    });
  }
});
