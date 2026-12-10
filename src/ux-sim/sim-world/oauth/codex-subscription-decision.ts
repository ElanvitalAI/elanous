// TOS-SUBSCRIPTION-PATHS-REVIEW-3 — Live Codex path yields a credential-free decision record.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { writeAvailabilityState, writeQuotaSignal } from '../../../budget/codex-reset-credit-state.js';
import {
  getElanousConfigDirOverride,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import {
  buildCodexSubscriptionDecision,
  codexHealthCredential,
  isCodexUnauthorized,
  readCodexSubscriptionDecision,
  recordCodexSubscriptionDecision,
} from '../../../oauth/codex-account-health.js';
import {
  _setCodexAccountOutboundSenderForTesting,
  inspectCodexRotation,
  resolveCodexAccountForRun,
} from '../../../oauth/codex-account-store.js';
import { loadTokens, saveTokens } from '../../../oauth/store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CODEX-SUBSCRIPTION-DECISION',
    title: 'Live Codex path yields a credential-free decision record',
    async run(ctx) {
      const root = join(ctx.universeRoot, `codex-decision-${ctx.engine}-${ctx.seed}`);
      mkdirSync(root, { recursive: true });
      const prevConfig = getElanousConfigDirOverride();
      const prevState = process.env.ELANOUS_STATE_DIR;
      const prevSource = process.env.ELANOUS_STATE_DIR_SOURCE;

      try {
        process.env.ELANOUS_STATE_DIR = root;
        delete process.env.ELANOUS_STATE_DIR_SOURCE;
        setElanousConfigDir(root, 'programmatic');

        const storePath = join(root, 'auth.json');
        const homes: Record<string, string> = {};
        for (const name of ['default', 'team', 'third']) {
          homes[name] = join(root, name);
          mkdirSync(homes[name]!, { recursive: true });
          const key = name === 'default' ? 'openai-codex' : `openai-codex:${name}`;
          saveTokens(
            key,
            { accessToken: `sim-tok-${name}`, refreshToken: `sim-ref-${name}`, expiresAt: null },
            { mirrorCodex: false, codexHome: homes[name] },
            storePath,
          );
        }
        _setCodexAccountOutboundSenderForTesting(() => true);

        const zeroCredits = { balance: 0, hasCredits: false };
        writeAvailabilityState(0, homes.default);
        writeAvailabilityState(0, homes.team);
        writeQuotaSignal('usage_limit_reached', 100, homes.default, undefined, zeroCredits);
        writeQuotaSignal(undefined, 15, homes.team, undefined, zeroCredits);
        writeQuotaSignal('usage_limit_reached', 100, homes.third, undefined, zeroCredits);

        const env = { ELANOUS_CODEX_ACCOUNT: '', CODEX_HOME: homes.default } as unknown as NodeJS.ProcessEnv;
        const inspected = inspectCodexRotation(env, { storePath });
        const resolved = resolveCodexAccountForRun(env, { storePath });
        const stored = loadTokens(resolved.storeKey, storePath);
        const unauthorized = isCodexUnauthorized(
          storePath, resolved.storeKey, codexHealthCredential(stored?.tokens ?? {}), storePath,
        );

        const record = buildCodexSubscriptionDecision({
          selectedAccount: resolved.name,
          selectionReason: inspected.reason,
          selectionSource: resolved.source,
          rotationEnabled: inspected.enabled,
          explicit: inspected.explicit,
          knownAccountCount: inspected.knownAccountCount,
          accountNames: [inspected.current.name, ...inspected.candidates.map(c => c.name)],
          unauthorized,
          recordedAt: '2026-12-09T00:00:00.000Z',
        });
        const savedPath = recordCodexSubscriptionDecision(storePath, record);
        const persisted = readCodexSubscriptionDecision(storePath);
        const rawJson = readFileSync(savedPath, 'utf8');

        const singleRecord = buildCodexSubscriptionDecision({
          selectedAccount: 'default',
          selectionReason: 'explicit',
          selectionSource: 'env',
          rotationEnabled: false,
          explicit: true,
          knownAccountCount: 1,
          accountNames: ['default'],
          unauthorized: false,
          recordedAt: '2026-12-09T00:00:00.000Z',
        });

        const observed = {
          persistedMatches: isDeepStrictEqual(persisted, record),
          credentialFree: record.credentialFree && !/sim-tok-|sim-ref-|accessToken|refreshToken|idToken/u.test(rawJson),
          multiPath: record.observed.path,
          multiOperational: record.observed.liveOperational,
          multiSelected: record.observed.selectedAccount,
          multiReason: record.observed.selectionReason,
          multiVerdict: record.decision.verdict,
          multiRequiresApproval: record.decision.requiresOwnerApproval,
          multiApprover: record.decision.approver,
          multiApplied: record.decision.applied,
          singlePath: singleRecord.observed.path,
          singleOperational: singleRecord.observed.liveOperational,
          singleVerdict: singleRecord.decision.verdict,
          singleRequiresApproval: singleRecord.decision.requiresOwnerApproval,
          singleApplied: singleRecord.decision.applied,
        };
        const expected = {
          persistedMatches: true,
          credentialFree: true,
          multiPath: 'codex-multi-account-rotation',
          multiOperational: true,
          multiSelected: 'team',
          multiReason: 'rotated',
          multiVerdict: 'owner-approval-required',
          multiRequiresApproval: true,
          multiApprover: 'CROWN',
          multiApplied: false,
          singlePath: 'codex-single-account',
          singleOperational: true,
          singleVerdict: 'keep',
          singleRequiresApproval: false,
          singleApplied: true,
        };
        ctx.recorder.event('oauth.codex-subscription-decision', observed);
        if (!isDeepStrictEqual(observed, expected)) {
          return { ok: false, diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
        }
        return { ok: true };
      } finally {
        _setCodexAccountOutboundSenderForTesting(null);
        if (prevConfig === undefined) resetElanousConfigDir();
        else setElanousConfigDir(prevConfig, 'programmatic');
        if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevState;
        if (prevSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
        else process.env.ELANOUS_STATE_DIR_SOURCE = prevSource;
      }
    },
  },
];
