import { expect, test } from 'bun:test';
import { readAcpSubscriptionUsage } from './subscription-usage.js';

test('unrecognized vendor usage is a failure rather than an empty success', async () => {
  for (const backend of ['agy', 'claude'] as const) {
    for (const raw of ['', 'unknown', 'broken line']) {
      await expect(readAcpSubscriptionUsage(backend, { run: async (_command, args) => args[0] === 'auth' ? '{"loggedIn":true}' : raw })).rejects.toThrow('no recognizable usage windows');
    }
  }
});

test('Claude usage fails closed on signed out, malformed or failed status without invoking usage', async () => {
  for (const status of ['{"loggedIn":false}', '{}', 'unknown', 'throw']) {
    const calls: string[] = [];
    await expect(readAcpSubscriptionUsage('claude', { run: async (_cmd, args) => {
      calls.push(args.join(' '));
      if (status === 'throw') throw new Error('timeout');
      return status;
    } })).rejects.toThrow('sign-in is not confirmed');
    expect(calls).toEqual(['auth status --json']);
  }
});
