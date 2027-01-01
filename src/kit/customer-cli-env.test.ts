import { expect, test } from 'bun:test';
import policy from '../../graphs/policies/customer-cli-env.yaml';
import { SERVICE_KEY_CATALOG } from '../setup/service-key-catalog.js';
import { customerCliEnv } from './customer-cli-env.js';

test('shared CLI policy keeps only its own key and named safe settings, including new names', () => {
  const added = { id: 'fixture', label: 'fixture', kind: 'api-key', envNames: ['FUTURE_PROVIDER_KEY'], setupUrl: '', usedBy: '', cost: 'local', verification: '', demoRequired: false } as const;
  (SERVICE_KEY_CATALOG as unknown as unknown[]).push(added);
  policy.elanous_allow.push('ELANOUS_FIXTURE_SECRET');
  try {
    const env = { NODE_ENV: 'test', OPENROUTER_API_KEY: 'other', HIGGSFIELD_API_KEY: 'own', FUTURE_PROVIDER_KEY: 'future', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1', ELANOUS_FIXTURE_SECRET: 'bad', ELANOUS_FUTURE: 'bad', GITHUB_TOKEN: 'user', AWS_SECRET_ACCESS_KEY: 'aws', HTTPS_PROXY: 'proxy' };
    for (const cli of ['codex', 'higgsfield'] as const) {
      const filtered = customerCliEnv(env, cli);
      expect(filtered.OPENROUTER_API_KEY).toBeUndefined();
      expect(filtered.FUTURE_PROVIDER_KEY).toBeUndefined();
      expect(filtered.ELANOUS_FIXTURE_SECRET).toBeUndefined();
      expect(filtered.ELANOUS_FUTURE).toBeUndefined();
      expect(filtered.ELANOUS_REMOTE_CODEX_ACCESS_ONLY).toBe('1');
      expect(filtered.HIGGSFIELD_API_KEY).toBe(cli === 'higgsfield' ? 'own' : undefined as unknown as string);
      expect(filtered.GITHUB_TOKEN).toBe('user');
      expect(filtered.AWS_SECRET_ACCESS_KEY).toBe('aws');
      expect(filtered.HTTPS_PROXY).toBe('proxy');
      expect(customerCliEnv(filtered, cli)).toEqual(filtered);
    }
    const windows = customerCliEnv({ NODE_ENV: 'test', openrouter_api_key: 'x', elanous_future: 'x', elanous_remote_codex_access_only: '1' }, 'codex');
    expect(windows.openrouter_api_key).toBeUndefined();
    expect(windows.elanous_future).toBeUndefined();
    expect(windows.elanous_remote_codex_access_only).toBe('1');
  } finally {
    policy.elanous_allow.pop();
    (SERVICE_KEY_CATALOG as unknown as unknown[]).pop();
  }
});
