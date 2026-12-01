import { expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import MemberSignupPage from './page';
import { createFakeMemberOidcWorld, FAKE_MEMBER_OIDC_REDIRECT_URI } from '../../../../../src/ux-sim/fake-member-oidc-world.js';
import type { OrgSignupRequestAlert } from '../../../../../src/nexus/members/members-api.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('ENT-SIGNUP-ORG-STEP: 3-choice org step handles org-code signup (=1 membership) and org-request (=1 request + CEO alert)', async () => {
  const priorWindow = globalThis.window;
  const priorStorage = globalThis.sessionStorage;
  const priorFetch = globalThis.fetch;
  const alerts: OrgSignupRequestAlert[] = [];
  const world = createFakeMemberOidcWorld({
    now: () => Date.parse('2026-12-01T06:00:00Z'),
    onOrgSignupRequest: alert => { alerts.push(alert); },
  });
  const org = world.memberStore.createOrg({ slug: 'customer-k', displayName: '첫 기업 고객 K', createdBy: 'ceo' });
  world.memberStore.issueOrgSignupCode({ orgId: org.id, code: 'K2027' });

  let authorizationUrl = '';
  let stateCookie = '';
  const bindEnv = (search: string) => {
    authorizationUrl = '';
    stateCookie = '';
    Object.assign(globalThis, {
      window: { location: { search, assign: (url: string) => { authorizationUrl = url; } } },
      sessionStorage: { getItem: () => null, setItem: () => {} },
      fetch: async (path: string, init: RequestInit = {}) => {
        const headers = new Headers(init.headers);
        headers.set('origin', 'https://app.example.test');
        const response = await world.membersApi.handle(new Request(new URL(path, 'https://members.example.test'), { ...init, headers }));
        if (!response) throw new Error(`unhandled path: ${path}`);
        if (init.method === 'POST' && path === '/v1/members') stateCookie = response.headers.get('set-cookie')?.split(';', 1)[0] ?? '';
        return response;
      },
    });
  };

  let tree: ReturnType<typeof create> | null = null;
  try {
    // Path 1: No code in URL -> 3-choice question appears; choose `org-code` + visibility consent -> 1 membership row.
    bindEnv('');
    await act(async () => { tree = create(<MemberSignupPage />); });
    expect(JSON.stringify(tree!.toJSON())).toContain('어떻게 쓰시나요?');
    expect(tree!.root.findAllByType('input').filter(i => i.props.name === 'usageType')).toHaveLength(3);
    await act(async () => { tree!.root.findAllByType('input')[0]!.props.onChange({ target: { checked: true } }); });
    await act(async () => { tree!.root.findByProps({ name: 'newsletterPreference', value: 'declined' }).props.onChange(); });
    await act(async () => { tree!.root.findByProps({ name: 'usageType', value: 'org-code' }).props.onChange(); });
    // Missing code + consent keeps submit disabled.
    expect(tree!.root.findByType('button').props.disabled).toBe(true);
    await act(async () => { tree!.root.findByProps({ name: 'orgCode' }).props.onChange({ target: { value: 'K2027' } }); });
    await act(async () => { tree!.root.findByProps({ name: 'orgVisibilityConsent' }).props.onChange({ target: { checked: true } }); });
    expect(tree!.root.findByType('button').props.disabled).toBe(false);
    await act(async () => { await tree!.root.findByType('button').props.onClick(); });
    expect(authorizationUrl).toStartWith('https://accounts.google.test/');
    const auth1 = world.googleWorld.authorize(authorizationUrl);
    const cb1 = await world.membersApi.handle(new Request(`${FAKE_MEMBER_OIDC_REDIRECT_URI}?code=${auth1.code}&state=${auth1.state}`, { headers: { cookie: stateCookie } }));
    expect(cb1?.status).toBe(303);
    const m1Cookie = cb1!.headers.get('set-cookie')!.split(';', 1)[0]!;
    const me1 = await (await world.membersApi.handle(new Request('https://members.example.test/v1/members', { headers: { cookie: m1Cookie, origin: 'https://app.example.test' } })))!.json() as { member: { id: string } };
    expect(world.memberStore.listOrgsForMember(me1.member.id)).toHaveLength(1);
    await act(async () => { tree!.unmount(); tree = null; });

    // Path 2: No code in URL -> choose `org-request` -> personal signup + 1 org_signup_requests row + CEO alert.
    bindEnv('');
    await act(async () => { tree = create(<MemberSignupPage />); });
    await act(async () => { tree!.root.findAllByType('input')[0]!.props.onChange({ target: { checked: true } }); });
    await act(async () => { tree!.root.findByProps({ name: 'newsletterPreference', value: 'declined' }).props.onChange(); });
    await act(async () => { tree!.root.findByProps({ name: 'usageType', value: 'org-request' }).props.onChange(); });
    expect(tree!.root.findByType('button').props.disabled).toBe(true);
    await act(async () => { tree!.root.findByProps({ name: 'companyName' }).props.onChange({ target: { value: '신규 파트너사' } }); });
    await act(async () => { tree!.root.findByProps({ name: 'contactNote' }).props.onChange({ target: { value: '팀장 연락처' } }); });
    expect(tree!.root.findByType('button').props.disabled).toBe(false);
    await act(async () => { await tree!.root.findByType('button').props.onClick(); });
    const auth2 = world.googleWorld.authorize(authorizationUrl);
    const cb2 = await world.membersApi.handle(new Request(`${FAKE_MEMBER_OIDC_REDIRECT_URI}?code=${auth2.code}&state=${auth2.state}`, { headers: { cookie: stateCookie } }));
    expect(cb2?.status).toBe(303);
    expect(world.memberStore.listOrgSignupRequests('pending')).toHaveLength(1);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.companyName).toBe('신규 파트너사');
    await act(async () => { tree!.unmount(); tree = null; });

    // Path 3: Org link (?code=K2027&orgName=...) skips the 3-choice question and shows the org banner + visibility notice.
    bindEnv('?code=K2027&orgName=%EC%B2%AB+%EA%B8%B0%EC%97%85+%EA%B3%A0%EA%B0%9D+K');
    await act(async () => { tree = create(<MemberSignupPage />); });
    const rendered = JSON.stringify(tree!.toJSON());
    expect(rendered).toContain('첫 기업 고객 K 소속으로 가입합니다');
    expect(rendered).toContain('이 기업의 관리자에게 이름·이메일이 보입니다');
    expect(rendered).not.toContain('어떻게 쓰시나요?');
  } finally {
    if (tree) await act(async () => tree!.unmount());
    world.close();
    Object.assign(globalThis, { window: priorWindow, sessionStorage: priorStorage, fetch: priorFetch });
  }
});
