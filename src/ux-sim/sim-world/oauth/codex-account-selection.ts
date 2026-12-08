// CODEX-ACCOUNT-SELECTION — Live Codex rotation selects a subscription account.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { writeAvailabilityState, writeQuotaSignal } from '../../../budget/codex-reset-credit-state.js';
import {
  getElanousConfigDirOverride,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import {
  _setCodexAccountOutboundSenderForTesting,
  inspectCodexRotation,
  resolveCodexAccountForRun,
} from '../../../oauth/codex-account-store.js';
import { saveTokens } from '../../../oauth/store.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CODEX-ACCOUNT-SELECTION',
    title: 'Live Codex rotation selects a subscription account',
    async run(ctx) {
      const root = join(ctx.universeRoot, `codex-select-${ctx.engine}-${ctx.seed}`);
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
        const markLimitReached = (home: string, percent: number) =>
          writeQuotaSignal('usage_limit_reached', percent, home, undefined, zeroCredits);

        writeAvailabilityState(0, homes.default);
        writeAvailabilityState(0, homes.team);
        markLimitReached(homes.default, 100);
        writeQuotaSignal(undefined, 15, homes.team, undefined, zeroCredits);
        markLimitReached(homes.third, 100);
        const makeEnv = (account: string): NodeJS.ProcessEnv =>
          ({ ELANOUS_CODEX_ACCOUNT: account, CODEX_HOME: homes.default }) as unknown as NodeJS.ProcessEnv;
        const env = makeEnv('');
        const firstInspect = inspectCodexRotation(env, { storePath });
        const firstResolved = resolveCodexAccountForRun(env, { storePath });

        markLimitReached(homes.team, 100);
        writeQuotaSignal(undefined, 22, homes.third, undefined, zeroCredits);
        const secondInspect = inspectCodexRotation(env, { storePath });
        const secondResolved = resolveCodexAccountForRun(env, { storePath });

        const pinnedEnv = makeEnv('default');
        const pinnedInspect = inspectCodexRotation(pinnedEnv, { storePath });
        const pinnedResolved = resolveCodexAccountForRun(pinnedEnv, { storePath });

        const actual = {
          first: { reason: firstInspect.reason, name: firstResolved.name, source: firstResolved.source },
          second: { reason: secondInspect.reason, name: secondResolved.name, source: secondResolved.source },
          pinned: { reason: pinnedInspect.reason, name: pinnedResolved.name, source: pinnedResolved.source },
        };
        const expected = {
          first: { reason: 'rotated', name: 'team', source: 'rotated' },
          second: { reason: 'rotated', name: 'third', source: 'rotated' },
          pinned: { reason: 'explicit', name: 'default', source: 'env' },
        };

        ctx.recorder.event('oauth.codex-account-selection', actual);
        ctx.recorder.event(SIMKIT_METRIC_EVENT, {
          tasks: 3,
          completed: 3,
          hints: 0,
          calls: 6,
          timeMs: 60,
        });

        return isDeepStrictEqual(actual, expected)
          ? { ok: true }
          : {
              ok: false,
              reason: 'codex-account-selection-mismatch',
              diff: `expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`,
            };
      } finally {
        _setCodexAccountOutboundSenderForTesting(null);
        resetElanousConfigDir();
        if (prevConfig) setElanousConfigDir(prevConfig, 'programmatic');
        if (prevState === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevState;
        if (prevSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
        else process.env.ELANOUS_STATE_DIR_SOURCE = prevSource;
      }
    },
  },
];
