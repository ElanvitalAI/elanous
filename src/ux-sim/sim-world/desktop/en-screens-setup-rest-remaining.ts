// Signup newsletter preference, driven through the actual component with a fake API.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import MemberSignupPage from '../../../../apps/pwa/src/app/signup/page.js';
import SignupCompletePage from '../../../../apps/pwa/src/app/signup/complete/page.js';
import { NewsletterPreferencePanel } from '../../../../apps/pwa/src/app/signup/complete/NewsletterPreferencePanel.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as connectTokenScenarios } from '../../../../apps/pwa/src/test-devices/en-screens-setup-rest-remaining';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { act, create } = requirePwa('react-test-renderer');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EN-SCREENS-SETUP-REST-REMAINING',
  title: 'Signup and newsletter preference follow the visitor language',
  async run(ctx) {
    for (const file of [import.meta.url, new URL('../../worlds/expect/desktop/en-screens-setup-rest-remaining.json', import.meta.url)]) {
      assert.doesNotMatch(readFileSync(new URL(file), 'utf8'), /^(?:<{7}|={7}|>{7})/m, 'scene files must not contain conflict marker lines');
    }
    const connectTokenOutcome = await connectTokenScenarios[0]!.run(ctx);
    if (!connectTokenOutcome.ok) return connectTokenOutcome;
    // E1: the already-delivered EN-SCREENS-SETUP path is a real entry-point check,
    // not a copied assertion. Keep its literal outcome visible in this scene.
    assert.deepEqual(connectTokenOutcome, { ok: true }, 'the delivered setup scene must stay green');
    ctx.recorder.event('done-when.check', { id: 'E1', result: 'previous setup behavior preserved' });
    const originalFetch = globalThis.fetch;
    const previous = (globalThis as any).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.fetch = (async () => Response.json({ preference: { choice: 'declined', revision: 'newsletter-v1' } })) as unknown as typeof fetch;
    const originalWindow = globalThis.window;
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    let language = 'en';
    const languageListeners = new Set<() => void>();
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get language() { return language; } } });
    let tree: any;
    try {
      await act(async () => { tree = create(createElement(NewsletterPreferencePanel)); await Promise.resolve(); });
      const screen = JSON.stringify(tree.toJSON());
      assert.ok(screen.includes('You are not subscribed.'), 'declined preference must be in English');
      assert.ok(screen.includes('Save choice'), 'save action must be in English');
      assert.doesNotMatch(screen, /[가-힣]/, 'newsletter panel must have no fixed Korean');
      await act(async () => tree.unmount());
      Object.assign(globalThis, { window: { addEventListener(type: string, listener: () => void) { if (type === 'languagechange') languageListeners.add(listener); }, removeEventListener(type: string, listener: () => void) { if (type === 'languagechange') languageListeners.delete(listener); }, location: { search: '', assign() {} } } });
      await act(async () => { language = 'ko'; tree = create(createElement(NewsletterPreferencePanel)); await Promise.resolve(); });
      assert.ok(JSON.stringify(tree.toJSON()).includes('현재 수신 거부 상태입니다.'));
      assert.ok(JSON.stringify(tree.toJSON()).includes('선택 저장'));
      await act(async () => tree.unmount());
      language = 'en';
      globalThis.fetch = (async () => Response.json({ available: true })) as unknown as typeof fetch;
      await act(async () => { tree = create(createElement(MemberSignupPage)); await Promise.resolve(); });
      let signup = JSON.stringify(tree.toJSON());
      assert.ok(signup.includes('Sign up for Elanous'));
      assert.ok(signup.includes('Before you start, complete:'));
      assert.doesNotMatch(signup, /[가-힣]/, 'English signup should not show Korean');
      const emailPanel = () => tree.root.findByProps({ 'data-email-code-signin': true });
      assert.ok(JSON.stringify(tree.toJSON()).includes('Email address'));
      assert.ok(JSON.stringify(tree.toJSON()).includes('Send email code'));
      await act(async () => tree.root.findAllByType('input').find((input: any) => input.props.type === 'checkbox').props.onChange({ target: { checked: true } }));
      await act(async () => tree.root.findByProps({ name: 'newsletterPreference', value: 'declined' }).props.onChange());
      await act(async () => emailPanel().findByType('input').props.onChange({ target: { value: 'reader@example.test' } }));
      globalThis.fetch = (async (url: string) => url.endsWith('/request')
        // not-policy: a short retry interval is sufficient for this fake response.
        ? Response.json({ retryAfterSeconds: 1 }) : new Response(null, { status: 400 })) as unknown as typeof fetch;
      await act(async () => { emailPanel().findByType('button').props.onClick(); await Promise.resolve(); });
      let emailScreen = JSON.stringify(tree.toJSON());
      assert.ok(emailScreen.includes('Six-digit code'));
      assert.ok(emailScreen.includes('Verify code'));
      assert.ok(emailScreen.includes('If a code can be sent, it is on its way.'));
      assert.doesNotMatch(emailScreen, /[가-힣]/);
      await act(async () => emailPanel().findByType('input').props.onChange({ target: { value: '123456' } }));
      await act(async () => { emailPanel().findAllByType('button')[0].props.onClick(); await Promise.resolve(); });
      assert.ok(JSON.stringify(tree.toJSON()).includes('The request could not be completed. Please try again.'));
      await act(async () => { language = 'ko'; languageListeners.forEach(listener => listener()); });
      assert.ok(JSON.stringify(tree.toJSON()).includes('Elanous 회원 가입'));
      assert.ok(JSON.stringify(tree.toJSON()).includes('개인정보 처리와 이용약관에 동의합니다.'));
      assert.ok(JSON.stringify(tree.toJSON()).includes('여섯 자리 코드'));
      assert.ok(JSON.stringify(tree.toJSON()).includes('요청을 처리하지 못했습니다. 다시 시도해 주세요.'));
      await act(async () => { language = 'en'; languageListeners.forEach(listener => listener()); });
      assert.ok(JSON.stringify(tree.toJSON()).includes('The request could not be completed. Please try again.'));
      assert.doesNotMatch(JSON.stringify(tree.toJSON()), /[가-힣]/, 'English verification failure should not show Korean');
      await act(async () => tree.root.findByProps({ name: 'usageType', value: 'org-code' }).props.onChange());
      signup = JSON.stringify(tree.toJSON());
      assert.ok(signup.includes('Enter company code'));
      assert.ok(signup.includes('This company’s administrators can see your name and email.'));
      assert.doesNotMatch(signup, /[가-힣]/);
      await act(async () => tree.root.findByProps({ name: 'usageType', value: 'org-request' }).props.onChange());
      assert.ok(JSON.stringify(tree.toJSON()).includes('Contact information or note (optional)'));
      await act(async () => tree.unmount());
      Object.assign(globalThis, { window: { addEventListener(type: string, listener: () => void) { if (type === 'languagechange') languageListeners.add(listener); }, removeEventListener(type: string, listener: () => void) { if (type === 'languagechange') languageListeners.delete(listener); }, location: { search: '?orgCode=%21', assign() {} } } });
      await act(async () => { tree = create(createElement(MemberSignupPage)); await Promise.resolve(); });
      assert.ok(JSON.stringify(tree.toJSON()).includes('The company code is invalid.'));
      await act(async () => { language = 'ko'; languageListeners.forEach(listener => listener()); });
      assert.ok(JSON.stringify(tree.toJSON()).includes('기업 코드가 올바르지 않습니다.'));
      await act(async () => { language = 'en'; languageListeners.forEach(listener => listener()); });
      await act(async () => tree.unmount());
      globalThis.fetch = (async () => Response.json({ error: 'unauthorized' }, { status: 401 })) as unknown as typeof fetch;
      await act(async () => { tree = create(createElement(SignupCompletePage)); await Promise.resolve(); });
      const completion = JSON.stringify(tree.toJSON());
      assert.ok(completion.includes('Sign-in was not completed.'));
      assert.ok(completion.includes('Try it now'));
      assert.doesNotMatch(completion, /[가-힣]/);
      await act(async () => { language = 'ko'; languageListeners.forEach(listener => listener()); });
      const koreanCompletion = JSON.stringify(tree.toJSON());
      assert.ok(koreanCompletion.includes('로그인이 끝나지 않았습니다. 행사 QR에서 다시 시작해 주세요.'));
      assert.ok(koreanCompletion.includes('바로 해 보기'));
      ctx.recorder.event('signup-english', { checked: true });
      return { ok: true };
    } finally {
      if (tree) await act(async () => tree.unmount());
      globalThis.fetch = originalFetch;
      Object.assign(globalThis, { window: originalWindow });
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
      else Reflect.deleteProperty(globalThis, 'navigator');
      (globalThis as any).IS_REACT_ACT_ENVIRONMENT = previous;
    }
  },
}];
