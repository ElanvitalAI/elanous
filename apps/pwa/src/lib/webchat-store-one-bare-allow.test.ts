import { afterEach, expect, test } from 'bun:test';
import { DaemonClient } from './daemon-client';
import { BARE_CAPABILITIES_META_NAME } from '../../../../src/relay/bare-surface';
import { withFakeFetchDevice } from '../test-devices/fake-fetch';

function bareDocument(capabilities?: string): void {
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    querySelector: (selector: string) => {
      if (selector === 'meta[name="elanous-bare-webchat"]') return { getAttribute: () => '1' };
      if (selector === `meta[name="${BARE_CAPABILITIES_META_NAME}"]` && capabilities !== undefined) {
        return { getAttribute: () => capabilities };
      }
      return null;
    },
  } });
}
afterEach(() => { delete (globalThis as { document?: unknown }).document; });

const path = '/v1/sessions/store/one?ifExists=1';
const session = { ok: true, messages: [{ role: 'user', content: 'saved conversation' }] };
const client = () => new DaemonClient({ baseUrl: 'http://daemon', token: 't', provider: '' });

test('bare store/one restores a session with legacy missing capabilities, but honors an explicit denial', async () => {
  await withFakeFetchDevice([{ url: '/v1/sessions/store/one', response: () => Response.json(session) }], async (device) => {
    bareDocument('');
    const denied = await client().fetchResponse(path);
    expect(denied.status).toBe(404);
    expect(await denied.text()).toBe('Not Found');
    expect(device.calls()).toHaveLength(0);
    console.log('bare store/one explicit denial: 404 Not Found');

    bareDocument();
    expect(await client().fetchJson(path)).toEqual(session);
    expect(device.calls().map((call) => call.url)).toEqual([`http://daemon${path}`]);
    console.log('bare store/one legacy fallback: restored', JSON.stringify(session));
  });
});
