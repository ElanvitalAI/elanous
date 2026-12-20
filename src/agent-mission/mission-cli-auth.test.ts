import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeSyntheticMissionLease, writeSyntheticNativeLogin } from '../ux-sim/sim-world/worker/mission-env-lease.js';
import { MissionLeaseMissingError, resolveMissionCliAuth } from './mission-cli-auth.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'mission-cli-auth-'));

test.each(['codex', 'claude'] as const)('%s: native login wins over a lease and carries no key', (agent) => {
  const root = tmp(); const home = join(root, 'home');
  writeSyntheticNativeLogin(home, agent);
  writeSyntheticMissionLease(root, agent);
  expect(resolveMissionCliAuth(root, agent, { HOME: home })).toMatchObject({ kind: 'native' });
});

test('codex native login follows CODEX_HOME (account rotation)', () => {
  const root = tmp(); const rotated = join(root, 'acct2');
  writeSyntheticNativeLogin(rotated, 'codex');
  expect(resolveMissionCliAuth(root, 'codex', { HOME: join(root, 'empty'), CODEX_HOME: join(rotated, '.codex') })).toMatchObject({ kind: 'native' });
});

test('codex api-key-only auth.json is not a subscription login', () => {
  const root = tmp(); const home = join(root, 'home');
  writeSyntheticNativeLogin(home, 'codex');
  Bun.write(join(home, '.codex', 'auth.json'), JSON.stringify({ OPENAI_API_KEY: null, tokens: {} }));
  expect(() => resolveMissionCliAuth(root, 'codex', { HOME: home })).toThrow(MissionLeaseMissingError);
});

test.each(['codex', 'claude'] as const)('%s: no native login → lease · neither → clear refusal', (agent) => {
  const root = tmp(); const env = { HOME: join(root, 'empty') };
  expect(() => resolveMissionCliAuth(root, agent, env)).toThrow(/run `\w+ login` on the host, or issue `eln secret lease/);
  writeSyntheticMissionLease(root, agent);
  expect(resolveMissionCliAuth(root, agent, env)).toMatchObject({ kind: 'lease', envName: agent === 'codex' ? 'CODEX_API_KEY' : 'ANTHROPIC_API_KEY' });
});

test('grok: ~/.grok/auth.json (keyed by auth origin) is a native login · empty is not · no lease door', () => {
  const root = tmp(); const home = join(root, 'home');
  expect(() => resolveMissionCliAuth(root, 'grok', { HOME: home })).toThrow(/no native grok subscription login.*never use an API key/);
  mkdirSync(join(home, '.grok'), { recursive: true });
  writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({ 'https://auth.x.ai::acct': {} }));
  expect(() => resolveMissionCliAuth(root, 'grok', { HOME: home })).toThrow(MissionLeaseMissingError);
  writeFileSync(join(home, '.grok', 'auth.json'), JSON.stringify({ 'https://auth.x.ai::acct': { token: 'x' } }));
  expect(resolveMissionCliAuth(root, 'grok', { HOME: home })).toMatchObject({ kind: 'native' });
  // a static lease for another provider never authenticates grok
  writeSyntheticMissionLease(root, 'codex');
  expect(() => resolveMissionCliAuth(root, 'grok', { HOME: join(root, 'empty') })).toThrow(MissionLeaseMissingError);
});
