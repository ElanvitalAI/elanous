import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../../debug/log.js';
import { codexOAuthAvailable } from '../../../llm.js';
import { readCodexOwnerMirrorForRun } from '../../../oauth/codex.js';
import { recordCodexUnauthorized } from '../../../oauth/codex-account-health.js';
import { _codexRotationPinsForTesting, _resetCodexRotationPinForTesting, _setCodexAccountOutboundSenderForTesting, _setRotationConfigReaderForTesting } from '../../../oauth/codex-account-store.js';
import { codexCredentialRoot, writeQuotaSignal } from '../../../budget/codex-reset-credit-state.js';
import { setUserConfigOverlay } from '../../../user-config.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODEX-DIRECT-CALLS-NAME-ACCOUNT',
  title: 'Remote Codex availability and calls choose the same usable account',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'owner');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'auth.json');
    const expiresAt = Date.now() + 4 * 60 * 60_000;
    const accessToken = `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(expiresAt / 1000) })).toString('base64url')}.test`;
    writeFileSync(path, JSON.stringify({ version: 1, providers: { 'openai-codex': {
      authMode: 'chatgpt', tokens: { accessToken, refreshToken: '', refresh_token: '', expiresAt, tokenType: 'Bearer' },
    } } }));
    const saved = { ...process.env };
    const overlay = setUserConfigOverlay(config => ({ ...config, llm: { ...config.llm, codexTokenOwnerHost: 'synthetic-owner' }, hq: { ...config.hq, hostName: 'synthetic-owner' } }));
    const log = debug.log;
    let rotations = 0;
    debug.log = function(category, event, ...rest) {
      if (category === 'oauth.codex-account' && event === 'rotation') rotations++;
      return log.call(this, category, event, ...rest);
    };
    try {
      // This in-process scene uses real account selection over synthetic credentials. Keep policy
      // reads in its universe, including the host-ban fallback, rather than the operator's ledger.
      process.env.ELANOUS_TEST_RUNNER = '1';
      process.env.RESOURCE_FACTS_LEDGER = join(dir, 'synthetic-policy.jsonl');
      process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY = '1';
      process.env.ELANOUS_REMOTE_CODEX_MIRROR_PATH = path;
      process.env.ELANOUS_LLM_MODE = 'real';
      delete process.env.CODEX_HOME;
      delete process.env.ELANOUS_CODEX_ACCOUNT;
      const first = codexOAuthAvailable();
      const second = codexOAuthAvailable();
      ctx.recorder.event('availability.checked', { first, second, rotations });
      if (!first || !second || rotations !== 0) {
        try { readCodexOwnerMirrorForRun(); } catch (error) { return simWorldFailure(`single login: ${String(error)}`); }
        return simWorldFailure('availability probe selected an account or missed a fresh login');
      }
      const namedHome = join(dir, 'named');
      delete process.env.ELANOUS_CODEX_ACCOUNT;
      mkdirSync(namedHome, { recursive: true });
      const entry = { authMode: 'chatgpt', codexHome: namedHome, tokens: { accessToken, refreshToken: '', refresh_token: '', expiresAt, tokenType: 'Bearer' } };
      writeFileSync(path, JSON.stringify({ version: 1, providers: { 'openai-codex': { ...entry, codexHome: join(dir, 'default'), tokens: { ...entry.tokens, expiresAt: 0 } }, 'openai-codex:team': entry } }));
      mkdirSync(join(dir, 'default'), { recursive: true });
      writeQuotaSignal(undefined, 10, namedHome);
      recordCodexUnauthorized(path, 'openai-codex', accessToken);
      process.env.ELANOUS_RUN_ID = 'synthetic-direct-call';
      _setRotationConfigReaderForTesting(() => ({}));
      const notices: string[] = [];
      _setCodexAccountOutboundSenderForTesting(text => { notices.push(text); return true; });
      const counter = join(codexCredentialRoot(), 'budget', 'codex-credit-spend-alert.json');
      const bytes = (file: string) => existsSync(file) ? readFileSync(file).toString('base64') : null;
      const before = JSON.stringify([bytes(path), bytes(counter), _codexRotationPinsForTesting(), notices, rotations]);
      const available = codexOAuthAvailable();
      const after = JSON.stringify([bytes(path), bytes(counter), _codexRotationPinsForTesting(), notices, rotations]);
      if (!available || before !== after) return simWorldFailure('live named account unavailable or probe changed state');
      if (readCodexOwnerMirrorForRun().storeKey !== 'openai-codex:team') return simWorldFailure('call did not choose the live named account');
      _resetCodexRotationPinForTesting();
      recordCodexUnauthorized(path, 'openai-codex:team', accessToken);
      writeFileSync(path, JSON.stringify({ version: 1, providers: { 'openai-codex': { ...entry, codexHome: join(dir, 'default'), tokens: { ...entry.tokens, expiresAt: 0 } }, 'openai-codex:team': entry } }));
      const noneAvailable = !codexOAuthAvailable();
      let callRefused = false;
      try { readCodexOwnerMirrorForRun(); } catch { callRefused = true; }
      if (!noneAvailable || !callRefused) return simWorldFailure('all refused accounts must reject both probe and call');
      return { ok: true };
    } finally {
      debug.log = log;
      setUserConfigOverlay(overlay);
      _setRotationConfigReaderForTesting(null);
      _setCodexAccountOutboundSenderForTesting(null);
      _resetCodexRotationPinForTesting();
      for (const key of ['ELANOUS_TEST_RUNNER', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH', 'ELANOUS_LLM_MODE', 'CODEX_HOME', 'ELANOUS_CODEX_ACCOUNT', 'ELANOUS_RUN_ID']) {
        if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
      }
    }
  },
}];
