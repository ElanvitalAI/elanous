import { expect, test } from 'bun:test';
import { handleAppBuildRules } from './app-build-rules.js';

const request = (body: string, method = 'POST') => new Request('http://localhost/v1/app-build/decision', { method, ...(method === 'POST' ? { body } : {}) });
test('decision entry authorizes and handles invalid inputs without a model', async () => {
  expect((await handleAppBuildRules(request('{}'), () => false)).status).toBe(401);
  expect((await handleAppBuildRules(request('', 'GET'), () => true)).status).toBe(405);
  expect((await handleAppBuildRules(request('{'), () => true)).status).toBe(400);
  expect((await handleAppBuildRules(request('[]'), () => true)).status).toBe(400);
  const result = await (await handleAppBuildRules(request('{}'), () => true)).json() as { notice: string };
  expect(result.notice).toBe('No rule decided this.');
});
