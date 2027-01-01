// Replay PR #49030's credential form destination guard through the companion's real fill path.
// CDP, the page and the vault are synthetic; no real credential is used.
import { JSDOM } from 'jsdom';
import { fillSavedSignIn } from '../../../browser-shared/site-credentials.js';
import { security4Hits } from '../../../judge-butler/done-when.js';
import { scorePostLandReview, loadSecurityFuPolicy } from '../../../land-graph/post-land-security-fu.js';
import type { Cdp } from '../../../browser-shared/browser-agent-actions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-49030-PROOF',
  title: 'Review credential destination guards on synthetic browser pages',
  async run(ctx) {
    const replay = async (action: string, method: string | null, spaPreventDefault = true) => {
      const methodAttr = method === null ? '' : ` method="${method}"`;
      const dom = new JSDOM(`<form action="${action}"${methodAttr}><input id="pw" type="password"></form>`, {
        url: 'https://shop.invalid/login', runScripts: 'outside-only',
      });
      const field = dom.window.document.querySelector('#pw')!;
      let reads = 0;
      let submissions = 0;
      let defaultPrevented = false;
      field.closest('form')!.addEventListener('submit', e => {
        if (spaPreventDefault) { e.preventDefault(); submissions++; }
        defaultPrevented = e.defaultPrevented;
      });
      const cdp: Cdp = async (method, params = {}) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
        if (method === 'Runtime.evaluate') {
          const result = dom.window.eval(String(params.expression));
          return { result: result ? { objectId: 'password' } : { subtype: 'null' } };
        }
        if (method === 'Runtime.callFunctionOn') {
          const fn = dom.window.eval(`(${String(params.functionDeclaration)})`) as (...args: unknown[]) => unknown;
          const value = fn.apply(field, ((params.arguments ?? []) as Array<{ value: unknown }>).map(a => a.value));
          if (params.returnByValue === false) return { result: value ? { objectId: 'username' } : { subtype: 'null' } };
          return { result: { value } };
        }
        if (method === 'Runtime.releaseObject') return {};
        throw new Error(`Unexpected CDP method ${method}`);
      };
      try {
        const result = await fillSavedSignIn(cdp, {
          host: 'shop.invalid', passwordSelector: '#pw', present: { username: false, password: true }, submit: true,
          ask: async () => true,
          vault: { has: async () => ({ username: false, password: true }), read: async () => { reads++; return { password: 'synthetic-password' }; } },
        });
        return { result, reads, submissions, defaultPrevented, error: '' };
      } catch (error) {
        return { result: null, reads, submissions, defaultPrevented, error: (error as { code?: string }).code ?? 'unknown' };
      } finally { dom.window.close(); }
    };
    try {
      // Changed production files of PR #49030, copied from its landed merge diff. The score
      // is a path check, not a report that a specific exploit was already found.
      const hits = security4Hits([
        'apps/desktop/src/browser-otp.ts', 'apps/desktop/src/browser-pane-agent-drive.ts',
        'apps/desktop/src/browser-pane-handoff.ts', 'apps/desktop/src/browser-pane-page.ts',
        'apps/desktop/src/browser-pane-session.ts', 'apps/desktop/src/browser-pane-types.ts',
        'graphs/policies/desktop-browser.yaml', 'src/browser-companion/hub.ts',
        'src/browser-shared/browser-agent-actions.ts', 'src/browser-shared/page-trust.ts',
        'src/browser-shared/site-credentials.ts', 'src/tool-runtime/companion-browser-runtimes.ts',
        'src/tool-runtime/desktop-browser-runtimes.ts', 'src/ux-sim/sim-world/desktop/win-native-browser.ts',
      ]);
      if (JSON.stringify(hits) !== '["secret:src/browser-shared/site-credentials.ts"]' ||
          scorePostLandReview({ securityFindings: hits }, loadSecurityFuPolicy().weights) !== 1) {
        return simWorldFailure('scored path or check score changed', JSON.stringify(hits));
      }
      const foreign = await replay('https://attacker.invalid/collect', 'post');
      if (foreign.error !== 'refused' || foreign.reads !== 0 || foreign.submissions !== 0) {
        return simWorldFailure('foreign destination was not refused before vault read', JSON.stringify(foreign));
      }
      const get = await replay('/login', 'get');
      if (get.error !== 'refused' || get.reads !== 0 || get.submissions !== 0) {
        return simWorldFailure('GET form was not refused before vault read', JSON.stringify(get));
      }
      const unpreventedOmitted = await replay('/login', null, false);
      if (unpreventedOmitted.error !== '' || unpreventedOmitted.result?.submitted !== false || unpreventedOmitted.submissions !== 0) {
        return simWorldFailure('omitted-method form without preventDefault was not blocked from native GET submission', JSON.stringify(unpreventedOmitted));
      }
      const spaOmitted = await replay('/login', null, true);
      if (spaOmitted.error !== '' || spaOmitted.reads !== 1 || spaOmitted.submissions !== 1 ||
          JSON.stringify(spaOmitted.result) !== '{"fields":["password"],"submitted":true}') {
        return simWorldFailure('SPA omitted-method credential fill regressed', JSON.stringify(spaOmitted));
      }
      const normal = await replay('/login', 'post');
      if (normal.error !== '' || normal.reads !== 1 || normal.submissions !== 1 ||
          JSON.stringify(normal.result) !== '{"fields":["password"],"submitted":true}') {
        return simWorldFailure('same-origin credential fill regressed', JSON.stringify(normal));
      }
      ctx.recorder.event('credential.destination.review', { foreign: 'refused-before-read', sameOrigin: 'filled-and-submitted' });
      ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0 });
      return { ok: true };
    } catch (error) { return simWorldFailure('credential replay failed', String(error)); }
  },
}];
