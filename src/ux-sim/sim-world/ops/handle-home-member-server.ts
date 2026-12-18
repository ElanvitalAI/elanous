import { join } from 'node:path';
import { createMemberStore } from '../../../nexus/members/member-store.js';
import { createMembersApi } from '../../../nexus/members/members-api.js';
import { createPublicHomeDispatch } from '../../../relay/public-dispatch.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HANDLE-HOME-MEMBER-SERVER',
  title: 'Serve unpinned public handle homes from the member server',
  async run(ctx) {
    const store = createMemberStore({ path: join(ctx.universeRoot, 'members.sqlite') });
    try {
      const owner = store.register({ sub: 'fixture', name: 'Private Name', email: 'hidden@example.test', emailVerified: true },
        { consents: { privacy: 'v1', terms: 'v1' } });
      store.claimHandle(owner.id, 'river7');
      const api = createMembersApi({
        store, google: { redirectUri: 'https://members.test/v1/members/oauth/google/callback' } as never,
        successRedirectUri: 'https://app.test/complete',
      });
      const calls: string[] = [];
      const dispatch = createPublicHomeDispatch('https://members.test', async req => {
        calls.push(req.url);
        if (req.headers.has('cookie') || req.headers.has('authorization') || req.redirect !== 'error')
          return new Response(null, { status: 403 });
        return await api.handle(req) ?? new Response(null, { status: 404 });
      });
      const visit = (host: string, path = '/', method = 'GET', pinned = false) =>
        dispatch(new Request('https://' + host + path, {
          method, headers: { host, cookie: 'fixture=private', authorization: 'Bearer fixture' },
        }), () => pinned);
      const home = await visit('river7.elanous.app', '/?handle=other');
      const html = await home?.text();
      ctx.recorder.event('home', { status: home?.status, calls: calls.length });
      if (home?.status !== 200 || !html?.includes('<h1>@river7</h1>') || /Private Name|hidden@/.test(html)
        || home.headers.get('cache-control') !== 'no-store' || home.headers.has('set-cookie')
        || !home.headers.get('content-security-policy')?.includes("default-src 'none'")
        || calls[0] !== 'https://members.test/v1/members/public-home?handle=river7')
        return simWorldFailure('public home or credential isolation failed');
      if (await visit('river7.elanous.app', '/', 'GET', true) || await visit('river7.elanous.app', '/app/chat')
        || await visit('notes--river7.elanous.app') || await visit('api.elanous.app')
        || await visit('river7.elanous.ai') || await visit('river7.elanous.app', '/', 'POST') || calls.length !== 1)
        return simWorldFailure('existing relay route intercepted');
      if (await visit('unknown.elanous.app')) return simWorldFailure('unclaimed handle served');
      return { ok: true };
    } finally { store.close(); }
  },
}];
