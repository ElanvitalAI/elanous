import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import { serverIdFromPublicKey } from './channel.js';
import { startRelayServer } from './relay-server.js';

test('offline and unknown bare handles have the same visitor page for any browser path', async () => {
  const signing = generateKeyPairSync('ed25519');
  const key = signing.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
  const host = generateKeyPairSync('x25519');
  const serverId = serverIdFromPublicKey(new Uint8Array(host.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
  const relay = startRelayServer({ trustedHostKeys: new Map([[serverId, key]]), publicDomain: 'elanous.app',
    publicServerId: serverId, publicUserId: 'offline', memberRequired: true,
    hostOwnerMemberIds: new Map([[serverId, 'owner']]), validateMemberToken: async () => null });
  try {
    const get = (handle: string, accept = 'text/html') => fetch(`http://127.0.0.1:${relay.port}/any/page`,
      { headers: { host: `${handle}.elanous.app`, accept, 'accept-language': 'ko' } });
    const offline = await get('offline');
    const unknown = await get('unknownname');
    expect(offline.status).toBe(200);
    expect(unknown.status).toBe(offline.status);
    expect([...unknown.headers]).toEqual([...offline.headers]);
    expect((await unknown.text()).replaceAll('unknownname', 'offline')).toBe(await offline.text());
    // Nothing on the page says that a member is behind the address, and search engines keep it out.
    expect(unknown.headers.get('x-robots-tag')).toBe('noindex');
    expect(await (await get('unknownname')).text()).not.toMatch(/주인|회원|님의|owner|member's/i);
    expect((await get('unknown', 'application/json')).status).toBe(404);
  } finally { relay.stop(); }
});
