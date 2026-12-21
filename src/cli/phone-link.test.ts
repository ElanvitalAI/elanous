import { describe, expect, test } from 'bun:test';
import { androidDeliverySteps, buildPhoneConnectLink, buildPhoneRelayLink, endpointFromBaseUrl, pickPhoneBase, pickPhoneRoute, resolvePhoneRelayPairing } from './phone-link.js';

describe('phone link', () => {
  test('reads host/port/tls from a REST base', () => {
    expect(endpointFromBaseUrl('https://mbp.example.ts.net:31415/v1/')).toEqual({ host: 'mbp.example.ts.net', port: 31415, tls: true });
    expect(endpointFromBaseUrl('http://127.0.0.1:31415/v1/')).toEqual({ host: '127.0.0.1', port: 31415, tls: false });
    expect(endpointFromBaseUrl('https://host.example/v1/')).toEqual({ host: 'host.example', port: 443, tls: true });
    expect(endpointFromBaseUrl('not a url')).toBeNull();
    expect(endpointFromBaseUrl('ftp://x:21/')).toBeNull();
  });

  test('builds an elanous://connect link with the token encoded', () => {
    const link = buildPhoneConnectLink({ host: 'mbp.example.ts.net', port: 31415, tls: true }, 'a+b/c=');
    expect(link.startsWith('elanous://connect?')).toBe(true);
    const q = new URL(link).searchParams;
    expect(q.get('host')).toBe('mbp.example.ts.net');
    expect(q.get('port')).toBe('31415');
    expect(q.get('tls')).toBe('1');
    expect(q.get('token')).toBe('a+b/c=');
  });

  test('prefers tailnet for a real phone and loopback when --local or no tailnet', () => {
    const urls = { loopback: 'http://127.0.0.1:31415/v1/', tailnet: 'https://mbp.example.ts.net:31415/v1/' };
    expect(pickPhoneBase(urls)).toEqual({ base: urls.tailnet, kind: 'tailnet' });
    expect(pickPhoneBase(urls, { local: true })).toEqual({ base: urls.loopback, kind: 'loopback' });
    expect(pickPhoneBase({ loopback: urls.loopback })).toEqual({ base: urls.loopback, kind: 'loopback' });
  });

  test('android: adb reverse the port, then open the link quoted for the remote shell (& would split it)', () => {
    const link = buildPhoneConnectLink({ host: '127.0.0.1', port: 31415, tls: false }, 't&x');
    const [reverse, start] = androidDeliverySteps(link, 31415);
    expect(reverse).toEqual(['reverse', 'tcp:31415', 'tcp:31415']);
    expect(start).toContain('android.intent.action.VIEW');
    expect(start).toContain(`'${link}'`);
    expect(start!.at(-1)).toBe('com.elanvitalai.elanous.android');
    expect(androidDeliverySteps(link, 31415, 'R5KL')[0]!.slice(0, 2)).toEqual(['-s', 'R5KL']);
  });

  // ── PHONE-RELAY-PASEO — tailnet 없이 폰이 릴레이(종단간 암호)로 붙는다 ──
  const pairing = {
    clientUrl: `wss://relay.example.test/client?serverId=${'ab'.repeat(32)}`,
    serverId: 'ab'.repeat(32),
    daemonPublicKey: 'q83vEjRWeJC7zt7xTHL1QOk7a4dIEqb8m8hXx9b0b2w=',
  };
  const urls = { loopback: 'http://127.0.0.1:31415/v1/', tailnet: 'https://mbp.example.ts.net:31415/v1/' };

  test('relay link carries the /client URL, the pinned daemon key and the token — all encoded', () => {
    const link = buildPhoneRelayLink(pairing, 'a+b/c=');
    expect(link.startsWith('elanous://connect?')).toBe(true);
    const q = new URL(link).searchParams;
    expect(q.get('relay')).toBe(pairing.clientUrl);
    expect(q.get('key')).toBe(pairing.daemonPublicKey);
    expect(q.get('token')).toBe('a+b/c=');
    expect(q.has('host')).toBe(false);
  });

  test('route: tailnet when there is one, else relay when paired, else loopback; --relay forces relay', () => {
    expect(pickPhoneRoute(urls, pairing)).toMatchObject({ kind: 'tailnet', base: urls.tailnet });
    expect(pickPhoneRoute({ loopback: urls.loopback }, pairing)).toEqual({ kind: 'relay', pairing });
    expect(pickPhoneRoute({ loopback: urls.loopback }, undefined)).toEqual({ kind: 'loopback', base: urls.loopback });
    expect(pickPhoneRoute(urls, pairing, { relay: true })).toEqual({ kind: 'relay', pairing });
    expect(pickPhoneRoute(urls, pairing, { local: true })).toEqual({ kind: 'loopback', base: urls.loopback });
    // --relay without a configured relay must not silently hand out a tailnet link.
    expect(pickPhoneRoute(urls, undefined, { relay: true })).toEqual({ kind: 'none', reason: 'relay-not-configured' });
  });

  test('pairing comes from the nexus relay config and the host identity file (never invented)', async () => {
    const identity = { serverId: pairing.serverId, daemonKeys: { publicKey: Buffer.from(pairing.daemonPublicKey, 'base64'), secretKey: new Uint8Array(32) } } as never;
    let loadedFrom: string | undefined;
    const loadIdentity = async (file?: string) => { loadedFrom = file; return identity; };
    expect(await resolvePhoneRelayPairing({ config: { enabled: false, url: 'wss://relay.example.test' }, loadIdentity })).toBeUndefined();
    expect(await resolvePhoneRelayPairing({ config: { enabled: true }, loadIdentity })).toBeUndefined();
    const ok = await resolvePhoneRelayPairing({ config: { enabled: true, url: 'wss://relay.example.test', identityFile: '/abs/host-key.json' }, loadIdentity });
    expect(ok).toEqual(pairing);
    expect(loadedFrom).toBe('/abs/host-key.json');
    await expect(resolvePhoneRelayPairing({ config: { enabled: true, url: 'ws://relay.example.test' }, loadIdentity })).rejects.toThrow('wss://');
  });
});
