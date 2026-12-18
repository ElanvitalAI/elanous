import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client';
import { BARE_CAPABILITIES_META_NAME } from '../../../relay/bare-surface';
import { withFakeFetchDevice } from '../../fake-fetch';
import type { SimWorldScenario } from '../types';

const policy = parse(readFileSync(new URL('../../worlds/packs/supervisors/webchat-store-one-bare-allow.yaml', import.meta.url), 'utf8')).policy;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEBCHAT-STORE-ONE-BARE-ALLOW',
  title: 'Bare session restoration honors explicit denial and the legacy capability fallback',
  async run(ctx) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
    let capabilities: string | undefined = '';
    Object.defineProperty(globalThis, 'document', { configurable: true, value: {
      querySelector: (selector: string) => {
        if (selector === 'meta[name="elanous-bare-webchat"]') return { getAttribute: () => '1' };
        if (selector === `meta[name="${BARE_CAPABILITIES_META_NAME}"]` && capabilities !== undefined)
          return { getAttribute: () => capabilities };
        return null;
      },
    } });
    try {
      return await withFakeFetchDevice([{ url: new URL(policy.path, policy.baseUrl).pathname, response: () => Response.json(policy.session) }], async (device) => {
        const client = new DaemonClient({ baseUrl: policy.baseUrl, token: '', provider: '' });
        const denied = await client.fetchResponse(policy.path);
        const deniedText = await denied.text();
        const callsBefore = device.calls().length;
        capabilities = undefined;
        let restored: unknown;
        try { restored = await client.fetchJson(policy.path); } catch (error) {
          ctx.recorder.event('webchat.store-one', { deniedStatus: denied.status, deniedText, callsBefore, error: String(error) });
          return { ok: false, reason: 'restore-failed', diff: String(error) };
        }
        const observed = { deniedStatus: denied.status, deniedText, callsBefore, restored, callsAfter: device.calls().length };
        ctx.recorder.event('webchat.store-one', observed);
        if (denied.status !== 404 || deniedText !== 'Not Found' || callsBefore !== 0 || device.calls().length !== 1 || JSON.stringify(restored) !== JSON.stringify(policy.session))
          return { ok: false, reason: 'store-one-mismatch', diff: JSON.stringify(observed) };
        return { ok: true };
      });
    } finally {
      if (previous) Object.defineProperty(globalThis, 'document', previous);
      else delete (globalThis as { document?: unknown }).document;
    }
  },
}];
