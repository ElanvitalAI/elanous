import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installSite } from '../desktop/desktop-browser-oauth.js';
import { rig } from '../desktop/fake-desktop-browser.js';
import { allowsOAuthConsent, parseOAuthApps } from '../../../browser-shared/oauth-consent-policy.js';

const endpoint = 'https://provider.invalid/authorize';
const callback = 'http://localhost:43210/callback';
const app = { authorization_url: endpoint, client_id: 'allowed-fixture', redirect_uri: callback, scopes: ['read'] };
const start = (client: string, scope = 'read') => endpoint + '?' + new URLSearchParams({ client_id: client, redirect_uri: callback, scope });

test('allowed app consents once; outside app persists one card without clicking', async () => {
  const home = mkdtempSync(join(tmpdir(), 'oauth-consent-proof-'));
  const restore = installSite(Object.fromEntries([
    start(app.client_id), start('outside-fixture'), start(app.client_id, 'write'),
  ].map(url => [url, { facts: { buttons: ['Allow'] }, next: { Allow: callback + '?code=fixture' } }])));
  try {
    const r = rig(home);
    r.pane['oauthSleep'] = async () => {};
    Object.assign(r.pane['policy'].oauth, { allowedApps: parseOAuthApps([app]) });
    const run = (url: string) => r.pane.agentAction('oauth', {
      url, callbackHosts: [new URL(callback).hostname], autoHosts: [new URL(endpoint).hostname], approveButtons: ['Allow'],
      // Neither a caller's override nor confirmed=true can grant policy permission.
      allowedApps: [{ ...app, client_id: 'outside-fixture' }], confirmed: true,
    });
    const allowed = await run(start(app.client_id));
    expect(allowed.kind).toBe('callback');
    expect(allowed.url).toBe(callback + '?code=fixture');
    expect(allowed.steps).toEqual(['opening the sign-in page', 'pressing «Allow»', 'approved']);
    expect(allowed.confirmation).toBeUndefined();
    const outside = await run(start('outside-fixture'));
    expect(outside.kind).toBe('human');
    expect(outside.steps).toEqual(['opening the sign-in page', 'consent requires review']);
    const id = (outside.confirmation as { cardId: string }).cardId;
    const ledger = r.pane['world'].bridge.ledger;
    expect(ledger.cards()).toHaveLength(1);
    expect(ledger.card(id)).toMatchObject({ status: 'pending', verb: 'oauth', manualBrowserAction: true, url: endpoint });
    expect(r.pane['personTabs']).toHaveLength(1);
    // The shared card never contains OAuth query data and approving it never auto-clicks.
    expect(JSON.stringify(ledger.card(id))).not.toContain('outside-fixture');
    const answer = await r.pane['world'].bridge.decide(id, 'approve', 'sim');
    expect(answer.status).toBe('ok');
    expect((await r.pane.agentAction('oauth', { pending: outside.pending })).kind).toBe('human');
    const broad = await run(start(app.client_id, 'write'));
    expect(broad.kind).toBe('human');
    expect(broad.confirmation).toBeDefined();
    const expected = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/supervisors/browser-oauth-consent-flow.json'), 'utf8'));
    expect(expected.entries['supervisors/GOAL-BROWSER-OAUTH-CONSENT-FLOW-PROOF'].expect).toBe('green');
  } finally { restore(); rmSync(home, { recursive: true, force: true }); }
});

test('invalid trusted policy fails closed', () => {
  expect(parseOAuthApps([])).toEqual([]);
  for (const raw of [undefined, {}, [{ ...app, authorization_url: 'http://provider.invalid/authorize' }], [{ ...app, scopes: '*' }]]) {
    expect(() => parseOAuthApps(raw)).toThrow();
  }
});

test('consent binds endpoint, redirect, current origin and unambiguous query values', () => {
  const apps = parseOAuthApps([app]);
  const url = start(app.client_id);
  expect(allowsOAuthConsent(url, endpoint, apps)).toBe(true);
  expect(allowsOAuthConsent(url, endpoint, [])).toBe(false);
  for (const changed of [
    url + '&client_id=other', url + '&scope=write',
    url.replace('/authorize?', '/another?'),
    url.replace(encodeURIComponent(callback), encodeURIComponent('https://receiver.invalid/callback')),
  ]) expect(allowsOAuthConsent(changed, endpoint, apps)).toBe(false);
  for (const current of [
    'https://provider.invalid.attacker.invalid/consent', 'https://provider.invalid:8443/consent',
    endpoint + '?client_id=other', endpoint + '?scope=write',
  ]) expect(allowsOAuthConsent(url, current, apps)).toBe(false);
});
