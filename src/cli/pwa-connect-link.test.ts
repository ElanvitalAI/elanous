import { describe, expect, test } from 'bun:test';
import { inspectTailscaleServeMount } from './tailscale-serve.js';
import { issuePwaConnectLink } from './pwa-connect-link.js';
import type { NexusShowResult } from './nexus-show.js';

function makeLoopbackOnlyShow(port: number): NexusShowResult {
  return {
    exitCode: 0,
    urls: {
      pwa: { loopback: `http://127.0.0.1:${port}/app/` },
      api: { loopback: `http://127.0.0.1:${port}` },
      events: { loopback: `http://127.0.0.1:${port}/v1/events` },
    },
  } as unknown as NexusShowResult;
}

describe('PWA-CONNECT-LINK-EXISTING-SERVE', () => {
  test('recognizes existing 127.0.0.1 and Web proxy forwards on :31415 as mounted without modifying rules', async () => {
    const tcp127Status = await inspectTailscaleServeMount({
      port: 31415,
      serveCmdFn: async () => ({
        exitCode: 0,
        stdout: JSON.stringify({
          TCP: {
            '31415': {
              TCPForward: '127.0.0.1:31415',
              TerminateTLS: 'demo-box.tail-example.ts.net',
            },
          },
        }),
        stderr: '',
      }),
    });
    expect(tcp127Status).toBe('mounted');

    const webProxyStatus = await inspectTailscaleServeMount({
      port: 31415,
      serveCmdFn: async () => ({
        exitCode: 0,
        stdout: JSON.stringify({
          TCP: { '31415': { HTTPS: true } },
          Web: {
            'demo-box.tail-example.ts.net:31415': {
              Handlers: {
                '/': { Proxy: 'http://127.0.0.1:31415' },
              },
            },
          },
        }),
        stderr: '',
      }),
    });
    expect(webProxyStatus).toBe('mounted');

    const link = await issuePwaConnectLink({
      runShowFn: async () => makeLoopbackOnlyShow(31415),
      probeTailscaleFn: async () => ({
        installed: true,
        alive: true,
        magicDnsHost: 'demo-box.tail-example.ts.net',
        binary: 'tailscale',
      }),
      inspectMountFn: async () => tcp127Status,
      issueTokenFn: () => ({ token: 'tok-once-123' }),
    });
    expect(link).toEqual({
      ok: true,
      url: 'https://demo-box.tail-example.ts.net:31415/app/live-run#t=tok-once-123',
      source: 'existing-tailscale-serve',
      port: 31415,
    });
  });

  test('returns unmounted and refuses connect-link when no forward exists', async () => {
    const emptyStatus = await inspectTailscaleServeMount({
      port: 31415,
      serveCmdFn: async () => ({
        exitCode: 0,
        stdout: JSON.stringify({ TCP: {} }),
        stderr: '',
      }),
    });
    expect(emptyStatus).toBe('unmounted');

    const link = await issuePwaConnectLink({
      runShowFn: async () => makeLoopbackOnlyShow(31415),
      probeTailscaleFn: async () => ({
        installed: true,
        alive: true,
        magicDnsHost: 'demo-box.tail-example.ts.net',
      }),
      inspectMountFn: async () => emptyStatus,
      issueTokenFn: () => ({ token: 'should-not-issue' }),
    });
    expect(link).toEqual({ ok: false, reason: 'no-remote-url' });
  });

  test('returns unmounted and refuses connect-link when existing forward targets a different port', async () => {
    const otherPortTcp = await inspectTailscaleServeMount({
      port: 31415,
      serveCmdFn: async () => ({
        exitCode: 0,
        stdout: JSON.stringify({
          TCP: {
            '31415': {
              TCPForward: '127.0.0.1:41000',
              TerminateTLS: 'demo-box.tail-example.ts.net',
            },
          },
        }),
        stderr: '',
      }),
    });
    expect(otherPortTcp).toBe('unmounted');

    const otherPortWeb = await inspectTailscaleServeMount({
      port: 31415,
      serveCmdFn: async () => ({
        exitCode: 0,
        stdout: JSON.stringify({
          TCP: { '31415': { HTTPS: true } },
          Web: {
            'demo-box.tail-example.ts.net:31415': {
              Handlers: {
                '/': { Proxy: 'http://127.0.0.1:41000' },
              },
            },
          },
        }),
        stderr: '',
      }),
    });
    expect(otherPortWeb).toBe('unmounted');

    const link = await issuePwaConnectLink({
      runShowFn: async () => makeLoopbackOnlyShow(31415),
      probeTailscaleFn: async () => ({
        installed: true,
        alive: true,
        magicDnsHost: 'demo-box.tail-example.ts.net',
      }),
      inspectMountFn: async () => otherPortTcp,
    });
    expect(link).toEqual({ ok: false, reason: 'no-remote-url' });
  });
});
