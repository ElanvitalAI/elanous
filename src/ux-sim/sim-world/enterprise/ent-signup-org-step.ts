import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { createFakeGoogleOAuthWorld, FAKE_GOOGLE_ISSUER } from '../../fake-google-oauth.js';
import { debug } from '../../../debug/log.js';
import { createGoogleSignin } from '../../../nexus/members/google-signin.js';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createConfiguredMembersApi, createMembersApi, type OrgSignupRequestAlert } from '../../../nexus/members/members-api.js';
import type { SimWorldRecorder, SimWorldScenario } from '../types.js';

const redirect = 'https://members.example.test/v1/members/oauth/google/callback';

function captureHome(root: string): void {
  const cache = join(homedir(), '.cache', 'ms-playwright');
  const cached = existsSync(cache) ? readdirSync(cache).filter(name => name.startsWith('chromium_headless_shell-')).sort().reverse().map(name => join(cache, name, 'chrome-linux', 'headless_shell')).find(existsSync) : undefined;
  const chrome = process.env.CHROME_BIN || Bun.which('chromium') || Bun.which('google-chrome') || cached;
  if (!chrome) throw new Error('home capture fixture: Chrome is unavailable');
  const result = spawnSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--disable-javascript', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND', '--hide-scrollbars', '--window-size=1280,5000', `--user-data-dir=${join(root, 'chrome-profile')}`, `--screenshot=${join(root, 'member-home.png')}`, pathToFileURL(join(root, 'member-home.html')).href], { timeout: 30000, stdio: 'ignore', env: { ...process.env, HOME: root } });
  if (result.status !== 0 || !existsSync(join(root, 'member-home.png'))) throw new Error(`home capture fixture: Chrome failed (${result.status ?? result.error?.message})`);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ENT-SIGNUP-ORG-STEP',
  title: 'Enterprise signup affiliation, request notification, and home code-entry evidence',
  async run(ctx) {
    const now = () => Date.parse('2026-12-01T06:00:00Z');
    const store = createMemberStore({ path: ':memory:', now });
    const provider = createFakeGoogleOAuthWorld({ clientId: 'scene-client', redirectUri: redirect, identity: (_url, n) => ({ sub: `subject-${n}`, email: `member-${n}@example.test`, emailVerified: true, name: `Member ${n}` }) });
    const google = createGoogleSignin({ clientId: async () => 'scene-client', clientSecret: async () => 'fake-google-client-secret', stateEncryptionKey: async () => 'fake-scene-state-key-at-least-32-bytes', redirectUri: redirect, store, now, fetch: provider.fetch, authorizationEndpoint: `${FAKE_GOOGLE_ISSUER}/o/oauth2/v2/auth`, tokenEndpoint: `${FAKE_GOOGLE_ISSUER}/token`, userinfoEndpoint: `${FAKE_GOOGLE_ISSUER}/userinfo` });
    const alerts: OrgSignupRequestAlert[] = [];
    const notificationLogs: Array<{ requestId?: string; memberId?: string; companyName?: string; status?: string; notify?: string }> = [];
    const removeSink = debug.registerSink({ name: 'sim-enterprise-signup', emit: record => {
      if (record.category === 'members.org' && record.event === 'signup-request-created' && record.data && typeof record.data === 'object') notificationLogs.push(record.data);
    } });
    const original = { redirect: process.env.GOOGLE_OAUTH_REDIRECT_URI, origin: process.env.MEMBER_SIGNUP_WEB_ORIGIN, success: process.env.MEMBER_SIGNUP_SUCCESS_REDIRECT_URI };
    process.env.GOOGLE_OAUTH_REDIRECT_URI = redirect;
    process.env.MEMBER_SIGNUP_WEB_ORIGIN = 'https://app.example.test';
    process.env.MEMBER_SIGNUP_SUCCESS_REDIRECT_URI = 'https://app.example.test/signup/complete';
    try {
      const options = { store, google, now, onOrgSignupRequest: (alert: OrgSignupRequestAlert) => { alerts.push(alert); } };
      const api = createConfiguredMembersApi(options);
      if (!api) throw new Error('signup fixture: configured API unavailable');
      async function signup(body: Record<string, unknown>, target = api!) {
        const start = await target.handle(new Request('https://members.example.test/v1/members', { method: 'POST', headers: { origin: 'https://app.example.test', 'content-type': 'application/json' }, body: JSON.stringify({ consents: { privacy: 'privacy-v1', terms: 'terms-v1' }, ...body }) }));
        if (start?.status !== 201) throw new Error(`signup fixture: start status ${start?.status}`);
        const { authorizationUrl } = await start.json() as { authorizationUrl: string };
        const stateCookie = start.headers.get('set-cookie')?.split(';', 1)[0];
        if (!stateCookie) throw new Error('signup fixture: missing state cookie');
        const auth = provider.authorize(authorizationUrl);
        const callback = await target.handle(new Request(`${redirect}?code=${auth.code}&state=${auth.state}`, { headers: { cookie: stateCookie } }));
        if (callback?.status !== 303) throw new Error(`signup fixture: callback status ${callback?.status}`);
        const cookie = callback.headers.get('set-cookie')?.split(';', 1)[0];
        if (!cookie) throw new Error('signup fixture: missing session cookie');
        const me = await target.handle(new Request('https://members.example.test/v1/members', { headers: { cookie, origin: 'https://app.example.test' } }));
        if (me?.status !== 200) throw new Error(`signup fixture: member status ${me?.status}`);
        const { member } = await me.json() as { member: { id: string } };
        return { member, cookie };
      }
      const org = store.createOrg({ slug: 'example-company', displayName: 'Example Company', createdBy: 'ceo' });
      store.issueOrgSignupCode({ orgId: org.id, code: 'JOIN-EXAMPLE', maxUses: 1 });
      ctx.recorder.step('code signup');
      const joined = await signup({ eventCode: 'JOIN-EXAMPLE' });
      const memberships = store.listOrgsForMember(joined.member.id);
      ctx.recorder.event('enterprise.memberships', { memberships: memberships.map(row => ({ slug: row.slug, role: row.role, viaCode: row.viaCode, belongsToSigner: row.memberId === joined.member.id })) });
      if (memberships.length !== 1 || memberships[0]?.slug !== 'example-company' || memberships[0]?.memberId !== joined.member.id || memberships[0]?.role !== 'member' || memberships[0]?.viaCode !== 'JOIN-EXAMPLE')
        return { ok: false, reason: 'code signup does not create exactly one correct affiliation', diff: `code signup: expected one example-company membership, observed ${JSON.stringify(memberships)}` };
      ctx.recorder.step('no-code signup');
      const requested = await signup({ orgSignupRequest: { companyName: 'Example Studio', contactNote: 'Training contact' } });
      const requests = store.listOrgSignupRequests();
      const notificationLog = notificationLogs.find(row => row.requestId === requests[0]?.id);
      ctx.recorder.event('enterprise.request', { requests: requests.map(row => ({ companyName: row.companyName, contactNote: row.contactNote, status: row.status, belongsToSigner: row.memberId === requested.member.id })), alerts: alerts.map(alert => ({ companyName: alert.companyName, contactNote: alert.contactNote, memberEmail: alert.memberEmail, belongsToSigner: alert.memberId === requested.member.id })), declaredRecipient: notificationLog?.notify });
      ctx.recorder.step('home capture');
      const response = await api.handle(new Request('https://members.example.test/v1/members/home', { headers: { cookie: requested.cookie } }));
      if (response?.status !== 200) throw new Error(`home fixture: status ${response?.status}`);
      const html = await response.text();
      writeFileSync(join(ctx.universeRoot, 'member-home.html'), html);
      captureHome(ctx.universeRoot);
      const dom = new JSDOM(html);
      const heading = dom.window.document.querySelector('#org-membership');
      const form = dom.window.document.querySelector('#org-code-form');
      const visible = (element: Element | null): boolean => {
        for (let node = element; node; node = node.parentElement) {
          const style = dom.window.getComputedStyle(node);
          if (node.hasAttribute('hidden') || style.display === 'none' || style.visibility === 'hidden') return false;
        }
        return element !== null;
      };
      const hasHeading = heading?.textContent?.trim() === '기업 소속 · 기업 코드 입력' && visible(heading);
      const hasForm = visible(form) && form?.querySelector('input[name="code"]') !== null;
      dom.window.close();
      ctx.recorder.event('enterprise.home', { capture: 'member-home.png', html: 'member-home.html', hasHeading, hasForm });
      if (requests.length !== 1 || requests[0]?.memberId !== requested.member.id || requests[0]?.companyName !== 'Example Studio' || requests[0]?.contactNote !== 'Training contact' || requests[0]?.status !== 'pending')
        return { ok: false, reason: 'no-code signup does not create one pending request', diff: `no-code signup: expected one pending request, observed ${JSON.stringify(requests)}` };
      if (!hasHeading || !hasForm) return { ok: false, reason: 'home has no enterprise code entry', diff: 'home: expected 기업 소속 · 기업 코드 입력 and org-code-form' };
      if (notificationLog?.notify !== 'ceo' || notificationLog.memberId !== requested.member.id || notificationLog.companyName !== 'Example Studio' || notificationLog.status !== 'pending')
        return { ok: false, reason: 'signup request does not declare the CEO notification target', diff: 'no-code signup: expected the pending Example Studio request to target ceo' };
      const controlAlerts: OrgSignupRequestAlert[] = [];
      const control = createMembersApi({ store, google, now, webOrigin: 'https://app.example.test', successRedirectUri: 'https://app.example.test/signup/complete', onOrgSignupRequest: alert => { controlAlerts.push(alert); } });
      const controlMember = await signup({ orgSignupRequest: { companyName: 'Control Company', contactNote: 'Control contact' } }, control);
      if (controlAlerts.length !== 1 || controlAlerts[0]?.memberId !== controlMember.member.id || controlAlerts[0]?.companyName !== 'Control Company' || controlAlerts[0]?.contactNote !== 'Control contact')
        throw new Error('signup fixture: direct member API did not deliver the control alert');
      ctx.recorder.event('enterprise.alert-control', { delivered: true });
      if (alerts.length !== 1 || alerts[0]?.requestId !== requests[0]?.id || alerts[0]?.memberId !== requested.member.id || alerts[0]?.memberName !== 'Member 2' || alerts[0]?.memberEmail !== 'member-2@example.test' || alerts[0]?.companyName !== 'Example Studio' || alerts[0]?.contactNote !== 'Training contact')
        return { ok: false, reason: 'configured member API does not deliver the signup request alert', diff: `no-code signup: expected one CEO alert, observed ${JSON.stringify(alerts)}` };
      return { ok: true };
    } finally {
      removeSink();
      for (const [key, value] of Object.entries({ GOOGLE_OAUTH_REDIRECT_URI: original.redirect, MEMBER_SIGNUP_WEB_ORIGIN: original.origin, MEMBER_SIGNUP_SUCCESS_REDIRECT_URI: original.success })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      store.close();
    }
  },
}];

if (import.meta.main && process.env.NODE_ENV === 'test') {
  const { expect, test } = await import('bun:test');
  test('configured signup records affiliation, request, home and notification outcome', async () => {
    const parent = join(process.cwd(), '.elanous-test');
    mkdirSync(parent, { recursive: true });
    const root = mkdtempSync(join(parent, 'org-scene-'));
    const originalState = process.env.ELANOUS_STATE_DIR;
    const originalConfig = process.env.ELANOUS_CONFIG_DIR;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_CONFIG_DIR = root;
    const events: Array<{ kind: string; data?: Readonly<Record<string, unknown>> }> = [];
    const recorder = { event: (kind: string, data?: Readonly<Record<string, unknown>>) => { events.push({ kind, data }); }, step: () => {} } as unknown as SimWorldRecorder;
    try {
      const outcome = await simWorldScenarios[0]!.run({ world: 'enterprise', scenarioId: 'ENT-SIGNUP-ORG-STEP', seed: 1, engine: 'legacy', universeRoot: root, recorder, random: () => 0.5, device: () => { throw new Error('unexpected device'); } });
      if (outcome.ok) expect(outcome.ok).toBe(true);
      else expect(outcome.reason).toBe('configured member API does not deliver the signup request alert');
      expect(events.map(event => event.kind)).toEqual(['enterprise.memberships', 'enterprise.request', 'enterprise.home', 'enterprise.alert-control']);
      expect(events[2]?.data).toMatchObject({ capture: 'member-home.png', html: 'member-home.html', hasHeading: true, hasForm: true });
      expect(readFileSync(join(root, 'member-home.png')).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      expect(readFileSync(join(root, 'member-home.html'), 'utf8')).toContain('기업 소속 · 기업 코드 입력');
    } finally {
      if (originalState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = originalState;
      if (originalConfig === undefined) delete process.env.ELANOUS_CONFIG_DIR; else process.env.ELANOUS_CONFIG_DIR = originalConfig;
      rmSync(root, { recursive: true, force: true });
    }
  });
}
