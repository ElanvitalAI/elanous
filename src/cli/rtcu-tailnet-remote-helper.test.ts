import { expect, test } from 'bun:test';
import { authorizeTailnetRequest, type TailnetPolicy } from '../remote-helper/tailnet-helper.js';

test('whois, owner consent, admin override and verb gates fail closed and audit each call', async () => {
  const audit: string[] = [];
  const policy: TailnetPolicy = { owner: 'alice', allowedNodes: ['node-a'], allowedTags: ['tag:runner'], consents: ['bob'] };
  const who = async () => ({ node: 'node-a', user: 'alice', tags: ['tag:runner'] });
  const call = (verb: string, whois = who, p = policy, args: string[] = []) => authorizeTailnetRequest({ peer: '100.64.0.1', verb, args }, p, { whois, audit: r => audit.push(r) });
  expect(await call('scenario')).toBe(true);
  expect(await call('shell')).toBe(false);
  expect(await call('vm-control', who, policy, ['x;id'])).toBe(false);
  expect(await call('scenario', async () => { throw Error('whois'); })).toBe(false);
  expect(await call('scenario', async () => ({ node: 'other', user: 'alice', tags: ['tag:runner'] }))).toBe(false);
  expect(await call('scenario', async () => ({ node: 'node-a', user: 'eve', tags: ['tag:runner'] }))).toBe(false);
  expect(await call('scenario', who, { ...policy, admin: { allowedNodes: [], allowedTags: [] } })).toBe(false);
  expect(audit).toEqual(['allow', 'deny', 'deny', 'deny', 'deny', 'deny', 'deny']);
});
