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
import { workerScript } from '../../../orchestration/backends.js';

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
      // The orchestration launch door: no login = refused before a script exists; a login Codex can use, wherever it stands = a script.
      const savedHome = process.env.CODEX_HOME;
      try {
        const homes: readonly [name: string, files: Record<string, string>, starts: boolean][] = [
          // First of all: a student whose computer holds a class code and no sign-in starts as before.
          ['class-code', { 'config.toml': 'model_provider = "class-relay"\nmodel = "m"\n' }, true],
          ['missing', {}, false],
          ['broken', { 'auth.json': '{' }, false],
          ['signed-out', { 'auth.json': '{"tokens":null,"OPENAI_API_KEY":null}', 'config.toml': 'model = "m"\n[model_providers.other]\nname = "o"\n' }, false],
          ['chatgpt', { 'auth.json': JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: 'synthetic' } }) }, true],
          ['api-key', { 'auth.json': JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'synthetic' }) }, true],
          ['keyring', { 'config.toml': 'cli_auth_credentials_store = "keyring"\n' }, true],
        ];
        for (const [name, files, starts] of homes) {
          const home = join(dir, `cli-${name}`), work = join(dir, `worker-${name}`);
          mkdirSync(home, { recursive: true });
          for (const [file, text] of Object.entries(files)) writeFileSync(join(home, file), text);
          process.env.CODEX_HOME = home;
          const job = { id: name, prompt: 'synthetic', worker: { id: name, kind: 'codex', role: 'test' } } as Parameters<typeof workerScript>[0];
          let reason = '';
          // The account choice is proven above; here only the home counts, so this door does not choose again.
          try { workerScript(job, work, { ...process.env, ELANOUS_LLM_MODE: 'fake' }); } catch (error) { reason = String(error); }
          const started = existsSync(join(work, `${name}.sh`));
          ctx.recorder.event('worker.codex-login', { name, started, reason });
          if (started !== starts || (!starts && !reason.includes('Codex is not signed in here'))) return simWorldFailure(`worker with a ${name} Codex login: ${starts ? 'must start' : 'must be refused with the reason'}`, reason);
        }
      } finally {
        if (savedHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = savedHome;
      }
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
