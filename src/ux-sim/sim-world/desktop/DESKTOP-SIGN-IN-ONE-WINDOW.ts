import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopMemberFlow, joinCompanyWithCode, MemberApi, MemberSessionStore, type MemberApiPaths, type MemberFlowView, type MemberSafeStorage } from '../../../../apps/desktop/src/member-api.js';
import { policy as scenePolicy, world, screen, last, until, type World, type Screen } from './DESKTOP-ACCOUNT-STEP-GOES-BACK.js';
import { accountQuestionPending, type CliOpts, type FirstRunPolicy, type RunResult, type SetupDeps } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SIGN-IN-ONE-WINDOW',
  title: 'One-window member sign-in and vault backup',
  async run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
    const dir: string = mkdtempSync(join(tmpdir(), 'desktop-member-scene-'));
    let mode: string = 'email';
    let verifyCount: number = 0;
    let company: boolean = false, codesSent: number = 0;
    let startCount: number = 0;
    const secrets: Set<string> = new Set(['synthetic@example.test', '123456', 'eds_SYNTHETIC']);
    const storage: MemberSafeStorage = { isEncryptionAvailable: () => true,
      encryptString: (value: string) => Buffer.from(Buffer.from(value).map((byte: number) => byte ^ 255)),
      decryptString: (value: Buffer) => Buffer.from(value.map((byte: number) => byte ^ 255)).toString() };
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request: Request): Promise<Response> {
      const path: string = new URL(request.url).pathname;
      assert.equal(request.headers.has('origin'), false);
      if (path === '/v1/members' || path.startsWith('/v1/members/handle')) {
        assert.equal(request.headers.has('cookie'), false);
        assert.equal(request.headers.get('authorization') === 'Bearer eds_SYNTHETIC', true);
      }
      if (path === '/v1/members/desktop/start') {
        startCount += 1;
        const body: { method: string; state: string; redirectUri?: string } = await request.json() as { method: string; state: string; redirectUri?: string };
        secrets.add(body.state);
        if (mode === 'missing') return Response.json({}, { status: 404 });
        if (mode === 'mail-unavailable' && body.method === 'email') return Response.json({ error: 'mail-unavailable' }, { status: 503 });
        if (mode === 'send-too-often' && startCount > 1) return Response.json({ error: 'send-too-often', retryAfterSeconds: 1 }, { status: 429 });
        if (body.method === 'email') return Response.json({ accepted: true, binding: 'synthetic-binding', retryAfterSeconds: 0 });
        const url: URL = new URL('https://member.example.test/authorize');
        url.searchParams.set('state', body.state); url.searchParams.set('redirect', body.redirectUri ?? '');
        return Response.json({ authorizationUrl: url.toString() });
      }
      if (path === '/v1/members/desktop/verify') {
        const body: { codeVerifier?: string; binding?: string } = await request.json() as { codeVerifier?: string; binding?: string };
        assert.equal(body.binding, 'synthetic-binding');
        if (body.codeVerifier) secrets.add(body.codeVerifier);
        verifyCount += 1;
        if (mode === 'double-submit') await new Promise<void>((resolve: () => void) => setTimeout(resolve, 30));
        if (mode === 'wrong' && verifyCount < 3) return Response.json({ error: 'code-wrong', triesLeft: 3 - verifyCount }, { status: 400 });
        if (mode === 'expired-code') return Response.json({ error: 'code-expired' }, { status: 400 });
        if (mode === 'many') return Response.json({ error: 'too-many-tries' }, { status: 429 });
        return Response.json({ sessionToken: 'eds_SYNTHETIC', tokenType: 'Bearer', expiresAt: '2099-01-01T00:00:00Z', memberId: 'member', handle: null });
      }
      if (path === '/v1/members/desktop/exchange') return Response.json({ sessionToken: 'eds_SYNTHETIC', tokenType: 'Bearer', expiresAt: '2099-01-01T00:00:00Z', memberId: 'member', handle: null });
      if (path === '/v1/members' && mode === 'server-down') return Response.json({}, { status: 503 });
      if (path === '/v1/members') return mode === 'expired-session' ? Response.json({}, { status: 401 }) : Response.json({ member: { handle: mode === 'restart' ? 'sample' : null, suggestedHandle: 'sample' } });
      if (path === '/v1/members/org-code' && request.method === 'POST') {
        const body = await request.json() as { code: string; consentAdminVisibility?: boolean };
        codesSent++;
        assert.equal(body.consentAdminVisibility, true);
        if (body.code !== 'SYNTHETICCO') return Response.json({ error: body.code === 'USEDUP' ? 'org-code-exhausted' : body.code === 'TOOLATE' ? 'org-code-inactive' : 'invalid-org-code' }, { status: 400 });
        company = true;
        return Response.json({ ok: true, outcome: 'joined', membership: { orgId: 'org-1' } });
      }
      if (path === '/v1/members/org-code') return Response.json({ memberships: company ? [{ orgId: 'org-1', displayName: 'Example Company', companyLogin: true }] : [] });
      if (path === '/v1/members/handle/check') return Response.json({ status: 'taken', alternatives: ['sample2'] });
      if (path === '/v1/members/handle' && (mode === 'handle-expired' || mode === 'handle-late')) return Response.json({}, { status: mode === 'handle-late' ? 503 : 401 });
      if (path === '/v1/members/handle' && mode === 'handle-race') return Response.json({ error: 'member-id-taken' }, { status: 409 });
      if (path === '/v1/members/handle' && mode === 'handle-locked') return Response.json({ error: 'member-id-locked', availableAt: '2099-01-31T00:00:00.000Z' }, { status: 409 });
      if (path === '/v1/members/handle') return Response.json({ handle: 'sample' });
      return Response.json({}, { status: 404 });
    } });
    const store: MemberSessionStore = new MemberSessionStore(dir, storage);
    const transport: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (mode === 'offline') throw new Error('offline');
      return fetch(input, init);
    }) as typeof fetch;
    const paths: MemberApiPaths = { start: '/v1/members/desktop/start', verify: '/v1/members/desktop/verify', exchange: '/v1/members/desktop/exchange',
      profile: '/v1/members', handleCheck: '/v1/members/handle/check', handle: '/v1/members/handle', logout: '/v1/members/desktop/logout', webLogout: '/v1/members/logout' };
    const api: MemberApi = new MemberApi(`http://127.0.0.1:${server.port}`, 1000, paths, '__Host-elanous_member_session', transport);
    const setup = (external: (url: string) => Promise<void> = async (_url: string) => {}, policy?: FirstRunPolicy): { w: World; ui: Screen; builtIn: string[] } => {
      const w: World = world({ signsIn: false, ...(policy ? { policy } : {}) });
      const builtIn: string[] = [];
      let legacyOpened: boolean = false;
      w.deps.member!.readSession = async () => store.read() ?? (legacyOpened ? 'SYNTHETIC-LEGACY' : null);
      w.deps.member!.validateSession = async (session: string) => {
        const profile = await api.profile(session);
        return profile.status === 401 ? 'expired' : profile.status === 200 ? 'valid' : 'unavailable';
      };
      w.deps.member!.joinCompany = (code: string, agreed: boolean) => joinCompanyWithCode(api, store.read()!, code, agreed, () => true);
      w.deps.member!.online = () => mode !== 'offline';
      w.deps.member!.signOut = async () => { store.clear(); };
      w.deps.member!.open = (url: string) => { builtIn.push(url); legacyOpened = true; };
      w.deps.member!.createFlow = (changed: (view: MemberFlowView) => void, expired: boolean, resumeToken?: string) => new DesktopMemberFlow({
        api, store, locale: 'en-US', deviceLabel: 'synthetic-pc', timeoutMs: 2000, debounceMs: 5, resendSeconds: 0, codeDigits: 6, handleMinLength: 3, handleMaxLength: 20, randomBytesCount: 32, callbackPath: '/member-return', callbackMinPort: 1024, callbackMaxPort: 65535, privacyVersion: 'privacy-v1', termsVersion: 'terms-v1',
        privacyUrl: 'https://example.test/privacy', termsUrl: 'https://example.test/terms', openExternal: external,
        openBuiltIn: (url: string) => { builtIn.push(url); }, openAuthBuiltIn: (url: string) => { builtIn.push(url); return () => {}; },
        bringToFront: () => {}, online: () => mode !== 'offline', changed, expired, resumeToken,
      });
      w.deps.saveRecoveryKey = async (_key: string) => true;
      const original: SetupDeps['run'] = w.deps.run;
      w.deps.run = async (bin: string, args: readonly string[], options: CliOpts): Promise<RunResult> => {
        w.state.hasKey = !!store.read() || legacyOpened; // the signed-in person has a key; «Later» meets an empty vault
        if (args.join(' ') === 'secret backup status --json')
          return { code: 0, stdout: JSON.stringify({ ok: true, remote: 'absent', vault: { owner: 'none', companyKeys: false, account: { companies: [], backups: 0 } } }) };
        if (args[0] === 'secret' && args[1] === 'backup' && args[2] === 'push') return original(bin, ['secret', 'backup', 'push', '--json'], options);
        return original(bin, args, options);
      };
      return { w, ui: screen(w), builtIn };
    };
    try {
      // Real setup page, member transport and encrypted store; six actual presses include the system save dialog.
      mode = 'email';
      const first = setup();
      const running: Promise<void> = first.w.setup.start();
      await until(() => last(first.w).account?.desktop?.phase === 'ask');
      ctx.recorder.event('member.milestone', { stage: 'ask' });
      let presses: number = 0;
      const click = (id: string): void => { first.ui.click(id); presses += 1; };
      click('member-consent'); first.ui.enter('member-email', 'synthetic@example.test'); first.ui.submit('member-email-form'); presses += 1;
      await until(() => last(first.w).account?.desktop?.phase === 'code');
      ctx.recorder.event('member.milestone', { stage: 'code' });
      first.ui.input('member-code-input', '123 456');
      await until(() => last(first.w).account?.desktop?.phase === 'handle');
      ctx.recorder.event('member.milestone', { stage: 'handle' });
      click('member-handle-go');
      await until(() => !!last(first.w).vaultOwner?.backup);
      ctx.recorder.event('member.milestone', { stage: 'owner' });
      assert.equal(first.w.setup.joinAccount(), true);
      assert.equal(last(first.w).account, undefined);
      click('owner-mine');
      await until(() => last(first.w).backup?.phase === 'saved-key');
      ctx.recorder.event('member.milestone', { stage: 'save' });
      click('recovery-save'); presses += 1; // the system save dialog's Save
      await running;
      assert.ok(presses <= 6);
      assert.equal(last(first.w).finished, true);
      assert.equal(accountQuestionPending(first.w.deps.readConsent()), false); // else the app starts this setup again instead of opening
      const visible: string = `${JSON.stringify(first.w.views)}\n${first.w.setup.logText().join('\n')}`;
      for (const secret of secrets) assert.equal(visible.includes(secret), false);
      first.w.setup.dispose(); first.ui.close();
      mode = 'restart';
      const restarted = setup();
      const resumed: Promise<void> = restarted.w.setup.start();
      await until(() => !!last(restarted.w).vaultOwner?.backup);
      assert.equal(last(restarted.w).account, undefined);
      restarted.ui.click('owner-later');
      await resumed;
      assert.equal(accountQuestionPending(restarted.w.deps.readConsent()), false);
      restarted.w.setup.dispose(); restarted.ui.close();
      ctx.recorder.event('member.flow', { case: 'email-restart', presses });
      // A refused backup is told on this window, and the app opens only after the person answers (0.4.27 closed without a word).
      for (const [code, words] of [['BACKUP_APP_UPDATE_REQUIRED', 'This version of Elanous cannot back up keys any more. Update it, then try again. Nothing was sent.'],
        ['BACKUP_PLAN_REQUIRED', 'Your account does not include key backup yet. Nothing was sent; your keys stay on this computer.'],
        ['BACKUP_TOO_LARGE', 'This vault is larger than one backup can hold. Remove keys you no longer use, then try again. Nothing was sent.'],
        ['BACKUP_UPLOAD_FAILED', 'Elanous is answering slowly. Everything on this computer still works. Trying again by itself every 10 s.']] as const) {
        const item = setup();
        let opened: number = 0, pushes: number = 0;
        item.w.deps.openApp = () => { opened += 1; };
        const allowed: SetupDeps['run'] = item.w.deps.run;
        item.w.deps.run = async (bin: string, args: readonly string[], options: CliOpts): Promise<RunResult> => {
          if (args[0] !== 'secret' || args[1] !== 'backup' || args[2] !== 'push') return allowed(bin, args, options);
          pushes += 1;
          return { code: 1, stdout: JSON.stringify({ ok: false, code }) };
        };
        const run: Promise<void> = item.w.setup.start();
        await until(() => !!last(item.w).vaultOwner?.backup);
        item.ui.click('owner-mine');
        for (const attempt of [1, 2]) {
          await until(() => pushes === attempt && !!last(item.w).memberIssue);
          assert.equal(item.ui.shown('member-issue-reason'), words);
          assert.equal(opened, 0);
          assert.ok(!last(item.w).finished);
          item.ui.click(attempt === 1 ? 'member-retry' : 'member-open');
        }
        await run;
        assert.equal(pushes, 2);
        assert.equal(opened, 1);
        assert.equal(last(item.w).finished, true);
        item.w.setup.dispose(); item.ui.close();
        ctx.recorder.event('member.flow', { case: 'backup-refused', code });
      }
      // A computer that holds company keys, and a person who signed up with the company's address before the company was registered (a plain member until now): one code, then the company's backup. No second sign-in.
      {
        const item = setup();
        const answers: SetupDeps['run'] = item.w.deps.run;
        const pushed: string[] = [];
        item.w.deps.run = async (bin: string, args: readonly string[], options: CliOpts): Promise<RunResult> => {
          const line: string = args.join(' ');
          if (line === 'secret backup status --json') return { code: 0, stdout: JSON.stringify({ ok: true, remote: 'absent',
            vault: { owner: 'none', companyKeys: true, account: { companies: company ? ['example'] : [], companyLogins: company ? ['example'] : [], backups: 0 } } }) };
          if (args[1] === 'backup' && args[2] === 'push') pushed.push(line);
          return answers(bin, args, options);
        };
        const run: Promise<void> = item.w.setup.start();
        await until(() => last(item.w).memberIssue?.reason === 'company-account');
        item.ui.click('company-open');
        item.ui.enter('company-input', 'SYNTHETICCO'); item.ui.submit('company-code');
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        assert.deepEqual([codesSent, last(item.w).companyCode?.error], [0, undefined]); // no yes yet: nothing is sent
        item.ui.click('company-consent');
        for (const [code, error, words] of [['TYPO', 'invalid', 'This company code is not right. Check it and try again.'],
          ['TOOLATE', 'inactive', 'This company code has expired or is not open yet. Ask your company for a new one.'],
          ['USEDUP', 'exhausted', 'This company code has been used up. Ask your company for a new one.']] as const) {
          item.ui.enter('company-input', code); item.ui.submit('company-code');
          await until(() => last(item.w).companyCode?.error === error);
          assert.equal(item.ui.shown('company-error'), words);
          assert.equal(company, false);
        }
        item.ui.enter('company-input', 'SYNTHETICCO'); item.ui.submit('company-code');
        await until(() => !!last(item.w).vaultOwner?.companies.includes('example'));
        assert.equal(last(item.w).memberIssue, undefined);
        assert.equal(pushed.length, 0);
        item.ui.press('#owner-companies button');
        await until(() => last(item.w).backup?.phase === 'saved-key');
        assert.equal(pushed.length, 1);
        assert.ok(pushed[0]!.includes('--owner company --org example'));
        item.ui.click('recovery-save');
        await run;
        assert.equal(item.w.views.some((view) => !!view.account), false);
        const told: string = `${JSON.stringify(item.w.views)}\n${item.w.setup.logText().join('\n')}`;
        assert.equal(told.includes('SYNTHETICCO'), false);
        item.w.setup.dispose(); item.ui.close();
        ctx.recorder.event('member.flow', { case: 'company-code-for-an-existing-member' });
      }
      // A server that does not answer is not a sign-out: no second sign-in, a word about the wait, and it goes on by itself.
      for (const recovers of [true, false]) {
        mode = recovers ? 'server-down' : 'offline'; // no answer from the server, then no internet at all
        const base: FirstRunPolicy = scenePolicy;
        const item = setup(undefined, { ...base, member: { ...base.member, waitNoticeMs: 5, autoRetryMs: 20, autoRetryLimit: 3 } });
        const answers: SetupDeps['run'] = item.w.deps.run;
        let asked: number = 0;
        item.w.deps.run = async (bin: string, args: readonly string[], options: CliOpts): Promise<RunResult> => {
          const line: string = args.join(' ');
          // The first start of the program on a new computer is slow: the wait is told with its seconds.
          if (line === 'secret backup session save --json') await new Promise<void>((resolve: () => void) => setTimeout(resolve, 30));
          if (line !== 'secret backup status --json') return answers(bin, args, options);
          asked += 1;
          if (recovers && asked > 2) return answers(bin, args, options);
          return asked === 1 ? { code: null, stdout: '' } : { code: 1, stdout: JSON.stringify({ ok: false, code: 'BACKUP_OFFLINE' }) };
        };
        const run: Promise<void> = item.w.setup.start();
        if (recovers) {
          await until(() => !!last(item.w).vaultOwner?.backup); // nobody pressed anything
          assert.equal(asked, 3);
          item.ui.click('owner-later');
        } else {
          await until(() => !!last(item.w).memberIssue && last(item.w).memberIssue?.again === undefined);
          assert.equal(asked, 4);
          assert.equal(item.ui.shown('member-issue-reason'), 'You are offline. Everything on this computer still works.');
          item.ui.click('member-open');
        }
        await run;
        const reasons: string[] = item.w.views.flatMap((view) => view.memberIssue ? [view.memberIssue.reason] : []);
        assert.equal(reasons.includes('slow') && reasons.includes(recovers ? 'server' : 'offline') && !reasons.includes(recovers ? 'offline' : 'server'), true);
        assert.equal(item.w.views.some((view) => view.vaultWait?.what === 'vault'), true);
        assert.equal(item.w.views.some((view) => !!view.account), false);
        assert.equal(store.read() === 'eds_SYNTHETIC', true);
        item.w.setup.dispose(); item.ui.close();
        ctx.recorder.event('member.flow', { case: mode, recovers });
      }
      for (const failure of ['wrong', 'expired-code', 'many'] as const) {
        store.clear(); mode = failure; verifyCount = 0;
        const item = setup();
        const run: Promise<void> = item.w.setup.start();
        await until(() => last(item.w).account?.desktop?.phase === 'ask');
        item.ui.click('member-consent'); item.ui.enter('member-email', 'synthetic@example.test'); item.ui.submit('member-email-form');
        await until(() => last(item.w).account?.desktop?.phase === 'code');
        const repeats: number = failure === 'wrong' ? 2 : 1;
        for (let i: number = 0; i < repeats; i += 1) {
          item.ui.input('member-code-input', '123456');
          await until(() => verifyCount > i && !last(item.w).account?.desktop?.busy);
          assert.equal(last(item.w).account?.desktop?.error, failure === 'wrong' ? 'wrong' : failure === 'many' ? 'too-many' : 'expired');
        }
        if (failure === 'wrong') {
          item.ui.input('member-code-input', '123456');
          await until(() => last(item.w).account?.desktop?.phase === 'handle');
          item.ui.click('member-handle-later');
          await until(() => !!last(item.w).vaultOwner?.backup); item.ui.click('owner-later');
        } else {
          item.ui.click('member-code-cancel');
          await until(() => last(item.w).account?.desktop?.phase === 'ask');
          item.ui.click('member-later');
          await until(() => !!last(item.w).vault); item.ui.click('vault-continue');
        }
        await run;
        item.w.setup.dispose(); item.ui.close();
      }
      for (const problem of ['mail-unavailable', 'offline', 'missing', 'expired-session'] as const) {
        store.clear(); mode = problem;
        if (problem === 'expired-session') store.save('eds_SYNTHETIC');
        const item = setup();
        const run: Promise<void> = item.w.setup.start();
        await until(() => last(item.w).account?.desktop?.phase === 'ask');
        if (problem === 'expired-session') assert.equal(last(item.w).account?.desktop?.error, 'session-expired');
        else {
          item.ui.click('member-consent'); item.ui.enter('member-email', 'synthetic@example.test'); item.ui.submit('member-email-form');
          await until(() => !!last(item.w).account?.desktop?.error);
          assert.equal(last(item.w).account?.desktop?.error, problem === 'missing' ? 'unavailable' : problem);
          if (problem === 'mail-unavailable') assert.equal(last(item.w).account?.desktop?.googleFirst, true);
          if (problem === 'missing') {
            item.ui.click('member-google');
            await until(() => item.builtIn.length > 0);
            await until(() => !!last(item.w).vaultOwner?.backup);
            item.ui.click('owner-later'); await run; item.w.setup.dispose(); item.ui.close(); continue;
          }
        }
        item.ui.click('member-later'); await until(() => !!last(item.w).vault); item.ui.click('vault-continue'); await run;
        item.w.setup.dispose(); item.ui.close();
      }
      for (const testCase of ['send-too-often', 'double-submit', 'handle-race', 'handle-locked', 'handle-expired', 'handle-late'] as const) {
        store.clear(); mode = testCase; startCount = 0; verifyCount = 0;
        const item = setup();
        const run: Promise<void> = item.w.setup.start();
        await until(() => last(item.w).account?.desktop?.phase === 'ask');
        item.ui.click('member-consent'); item.ui.enter('member-email', 'synthetic@example.test'); item.ui.submit('member-email-form');
        await until(() => last(item.w).account?.desktop?.phase === 'code');
        if (testCase === 'send-too-often') {
          item.ui.click('member-resend');
          await until(() => last(item.w).account?.desktop?.error === 'send-too-often');
          assert.ok((last(item.w).account?.desktop?.retrySeconds ?? 0) > 0);
          item.ui.click('member-code-cancel'); await until(() => last(item.w).account?.desktop?.phase === 'ask');
          item.ui.click('member-later'); await until(() => !!last(item.w).vault); item.ui.click('vault-continue');
        } else if (testCase === 'handle-expired' || testCase === 'handle-late') {
          // The server's trouble is told as what it is, never as a badly spelled handle.
          item.ui.input('member-code-input', '123456');
          await until(() => last(item.w).account?.desktop?.phase === 'handle');
          item.ui.click('member-handle-go');
          await until(() => !!last(item.w).account?.desktop?.error);
          assert.equal(last(item.w).account?.desktop?.error, testCase === 'handle-late' ? 'server' : 'session-expired');
          assert.equal(last(item.w).account?.desktop?.phase, testCase === 'handle-late' ? 'handle' : 'ask');
          item.ui.click(testCase === 'handle-late' ? 'member-handle-later' : 'member-later');
          if (testCase === 'handle-late') { await until(() => !!last(item.w).vaultOwner?.backup); item.ui.click('owner-later'); }
        } else {
          item.ui.input('member-code-input', '123456');
          if (testCase === 'double-submit') item.ui.input('member-code-input', '123456');
          await until(() => last(item.w).account?.desktop?.phase === 'handle');
          assert.equal(verifyCount, 1);
          if (testCase === 'handle-race') {
            item.ui.click('member-handle-go');
            await until(() => last(item.w).account?.desktop?.error === 'handle-race');
            await until(() => !!last(item.w).account?.desktop?.suggestions?.length);
          }
          if (testCase === 'handle-locked') {
            item.ui.click('member-handle-go');
            await until(() => last(item.w).account?.desktop?.error === 'handle-locked');
            assert.equal(last(item.w).account?.desktop?.availableAt, '2099-01-31T00:00:00.000Z');
            assert.equal(last(item.w).account?.desktop?.suggestions?.length ?? 0, 0);
          }
          item.ui.click('member-handle-later'); await until(() => !!last(item.w).vaultOwner?.backup); item.ui.click('owner-later');
        }
        await run; item.w.setup.dispose(); item.ui.close();
      }
      for (const browser of ['system', 'fallback', 'cancel', 'refused'] as const) {
        store.clear(); mode = 'google';
        let link: string = '';
        const item = setup(async (url: string) => { link = url; if (browser === 'fallback') throw new Error('unavailable'); });
        const run: Promise<void> = item.w.setup.start();
        await until(() => last(item.w).account?.desktop?.phase === 'ask');
        item.ui.click('member-consent'); item.ui.click('member-google');
        await until(() => !!link && last(item.w).account?.desktop?.phase === 'waiting');
        if (browser === 'fallback') await until(() => item.builtIn.length > 0);
        const authorization: URL = new URL(link);
        const callback: URL = new URL(authorization.searchParams.get('redirect')!);
        callback.searchParams.set('state', authorization.searchParams.get('state')!); if (browser === 'refused') callback.searchParams.set('error', 'google-signin-failed'); else callback.searchParams.set('code', 'synthetic');
        const wrong: URL = new URL(callback); wrong.searchParams.set('state', 'wrong');
        assert.equal((await fetch(wrong)).status, 404);
        const foreign: URL = new URL(callback); foreign.pathname = '/foreign';
        assert.equal((await fetch(foreign)).status, 404);
        assert.equal(last(item.w).account?.desktop?.phase, 'waiting');
        if (browser === 'cancel') {
          item.ui.click('member-cancel'); await until(() => last(item.w).account?.desktop?.phase === 'ask');
          const second: Response | null = await fetch(callback).catch(() => null);
          if (second) assert.equal(second.status, 404);
          assert.equal(last(item.w).account?.desktop?.phase, 'ask');
          item.ui.click('member-later'); await until(() => !!last(item.w).vault); item.ui.click('vault-continue');
        } else if (browser === 'refused') {
          assert.equal((await fetch(callback)).status, 200);
          await until(() => last(item.w).account?.desktop?.phase === 'ask');
          assert.equal(last(item.w).account?.desktop?.error, 'google-failed'); // a failure is not told as «you cancelled»
          item.ui.click('member-later'); await until(() => !!last(item.w).vault); item.ui.click('vault-continue');
        } else {
          assert.equal((await fetch(callback)).status, 200);
          const second: Response | null = await fetch(callback).catch(() => null);
          if (second) assert.equal(second.status, 404);
          await until(() => last(item.w).account?.desktop?.phase === 'handle');
          item.ui.click('member-handle-later'); await until(() => !!last(item.w).vaultOwner?.backup); item.ui.click('owner-later');
        }
        await run; item.w.setup.dispose(); item.ui.close();
      }
      return { ok: true };
    } finally { server.stop(true); rmSync(dir, { recursive: true, force: true }); }
  },
}];
