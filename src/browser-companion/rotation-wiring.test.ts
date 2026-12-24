import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CompanionHub } from './hub';
import { parseCompanionPolicy } from './protocol';
import { createCompanion, ExtSocket, fakeChrome, POLICY, waitFor, type Tab } from './companion-scene-fixture';

let hub: CompanionHub | undefined;
let ext: ReturnType<typeof createCompanion> | undefined;
afterEach(() => { ext?.disconnect(); hub?.stop(); ext = undefined; hub = undefined; });

test('startup asks without a target tab; unanswered blocks fill and preserves vault values', async () => {
  const values = { previous: 'old-secret', next: 'new-secret' };
  let settled = 0, reads = 0;
  const vault = {
    listPendingRotations: async () => [{ site: 'pending.example', since: '' }],
    has: async () => ({ username: true, password: true, pendingRotation: true as const }),
    read: async () => { reads++; return { password: values.previous }; },
    settleRotation: async () => { settled++; throw new Error('must not settle'); },
  };
  const base = parseCompanionPolicy();
  const logs: string[] = [];
  hub = new CompanionHub({ home: mkdtempSync(join(tmpdir(), 'rotation-wiring-')), port: 0, vault,
    policy: { ...base, credentials: { ...base.credentials, consentWaitMs: 50 } }, log: s => logs.push(s) });
  const { port, code } = hub.start();
  const tabs: Tab[] = [{ id: 1, url: 'https://other.example/', title: '', groupId: -1, windowId: 1, active: true }];
  const f = fakeChrome(tabs);
  ext = createCompanion({ chrome: f.chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port } });
  await ext.connect(code);
  await waitFor(() => !!ext?.status().consent);
  expect(ext.status().consent?.host).toBe('pending.example');
  await waitFor(() => !ext?.status().consent);
  tabs[0]!.url = 'https://pending.example/login';
  await ext.share(1);
  await expect(hub.action('fill', { tabId: 1 })).rejects.toMatchObject({ code: 'consent-required' });
  expect({ values, settled, reads }).toEqual({ values: { previous: 'old-secret', next: 'new-secret' }, settled: 0, reads: 0 });
  expect(JSON.stringify(logs)).not.toContain('old-secret');
  expect(JSON.stringify(logs)).not.toContain('new-secret');
});

test('same-session shared navigation publishes a visit and asks for the newly pending site', async () => {
  let pending = false;
  let accepted: boolean | undefined;
  const vault = {
    listPendingRotations: async () => pending ? [{ site: 'pending.example', since: '' }] : [],
    has: async () => ({ username: false, password: true, ...(pending ? { pendingRotation: true as const } : {}) }),
    read: async () => ({ password: 'secret' }),
    settleRotation: async (_host: string, answer: boolean) => { accepted = answer; pending = false; return { revision: 'slot', outcome: 'accepted' as const }; },
  };
  hub = new CompanionHub({ home: mkdtempSync(join(tmpdir(), 'rotation-wiring-')), port: 0, vault, log: () => {} });
  const { port, code } = hub.start();
  const tabs: Tab[] = [{ id: 1, url: 'https://other.example/', title: '', groupId: -1, windowId: 1, active: true }];
  const f = fakeChrome(tabs);
  ext = createCompanion({ chrome: f.chrome, WebSocketImpl: ExtSocket, policy: { ...POLICY, port } });
  await ext.connect(code);
  await waitFor(() => !!ext?.status().paired);
  await ext.share(1);
  // Let the initial empty enumeration finish before the navigation.
  await new Promise(resolve => setTimeout(resolve, 30));
  pending = true;
  tabs[0]!.url = 'https://pending.example/login';
  ext.onTabUpdated(1, { url: tabs[0]!.url });
  await waitFor(() => ext?.status().consent?.host === 'pending.example');
  expect(await ext.answerConsent(ext.status().consent!.requestId, 'once')).toBe(true);
  await waitFor(() => accepted === true);
  expect(pending).toBe(false);
});
