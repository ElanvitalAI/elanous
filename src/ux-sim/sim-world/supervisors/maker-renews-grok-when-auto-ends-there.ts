// The maker's real parent path, with only the outside Grok CLI and agent as fake devices.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeConfinedNativeBrain } from '../../../../scripts/graph-units/verbs/plain-dir.js';
import { setUserConfigOverlay, getUserConfig } from '../../../user-config.js';
import { decideProviderForConfig } from '../../../llm.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAKER-RENEWS-GROK-WHEN-AUTO-ENDS-THERE',
  title: 'Auto Grok renews before the maker boundary',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'home'), bin = join(ctx.universeRoot, 'bin'), work = join(ctx.universeRoot, 'work');
    mkdirSync(join(home, '.grok'), { recursive: true }); mkdirSync(bin, { recursive: true }); mkdirSync(work, { recursive: true });
    const auth = join(home, '.grok', 'auth.json');
    const credential = (key: string, expires_at: string) => JSON.stringify({ 'https://auth.x.ai::fixture': { key, expires_at, refresh_token: 'fixture-renewal' } });
    writeFileSync(auth, credential('expired', '2000-01-01T00:00:00.000Z'));
    writeFileSync(join(home, 'renewed.json'), credential('renewed', '2099-01-01T00:00:00.000Z'));
    writeFileSync(join(bin, 'grok'), '#!/bin/sh\ncp "$HOME/renewed.json" "$HOME/.grok/auth.json"\n');
    writeFileSync(join(bin, 'eln'), '#!/bin/sh\ngrep -q renewed "$HOME/.grok/auth.json" || exit 1\nprintf \'{"reply":"maker answered"}\\n\'\n');
    chmodSync(join(bin, 'grok'), 0o755); chmodSync(join(bin, 'eln'), 0o755);
    const old = { ...process.env };
    const previous = setUserConfigOverlay(c => ({ ...c, llm: { ...c.llm, provider: 'auto', model: undefined, fallbackChain: ['grok'] } }));
    try {
      process.env.HOME = home; process.env.ELANOUS_TEST_USER_HOME = home; process.env.ELANOUS_TEST_USER_HOME_PID = String(process.pid);
      process.env.PATH = `${bin}:${old.PATH}`;
      const decision = decideProviderForConfig(getUserConfig());
      if (decision.provider !== 'auto:grok' && decision.provider !== 'grok') return simWorldFailure(`auto selected ${decision.provider}, not grok`);
      let atBoundary = '';
      const brain = makeConfinedNativeBrain({ outside: () => null, wall: () => ({ wrap: argv => { atBoundary = readFileSync(auth, 'utf8'); return [...argv]; } }) });
      const result = await brain('Answer', work);
      if (!atBoundary.includes('renewed')) return simWorldFailure('Grok was not renewed before the write boundary');
      if (!result.ok || result.reply !== 'maker answered') return simWorldFailure(`maker did not answer: ${result.reply}`);
      ctx.recorder.event('maker-renewal', { provider: decision.provider, renewedBeforeBoundary: true, reply: result.reply });
      return { ok: true };
    } finally {
      setUserConfigOverlay(previous);
      for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
      Object.assign(process.env, old);
    }
  },
}];
