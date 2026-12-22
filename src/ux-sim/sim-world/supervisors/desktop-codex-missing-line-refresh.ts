import assert from 'node:assert/strict';
import { electronCodexOpener } from '../../../../apps/desktop/src/credit-redeem/codex-open-app.js';
import { withStandInGlobals } from '../desktop/desktop-revoked-code-stale-green.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CODEX-MISSING-LINE-REFRESH',
  title: 'An open practice card follows the Codex protocol handler after installation',
  async run({ seed, recorder }) {
    let installed = false;
    let launches = 0;
    let pendingCheck: Promise<boolean> | undefined;
    let pendingLaunch: Promise<void> | undefined;
    const openCodex = electronCodexOpener({
      app: { getApplicationNameForProtocol: () => installed ? 'ChatGPT' : '' },
      shell: { openExternal: async () => { launches++; await pendingLaunch; } },
    });
    const events = new Map<string, () => void>();
    const card = {
      innerHTML: '', querySelectorAll: () => [],
      querySelector: (id: string) => ({ focus() {}, value: 'sample',
        addEventListener: (type: string, fn: () => void) => events.set(id + type, fn) }),
    };
    const bridge = {
      onGrantLink() {}, listCodes: async () => [], openCodex, codexInstalled: async () => pendingCheck ?? openCodex.isInstalled(),
      preview: async () => ({ ok: true, offer: { jobs: [], from: '', perSeat: '', until: '' } }),
      accept: async () => ({ ok: true, line: 'Class credit', kind: 'provider-credential', badge: { from: 'Class', left: '$5.00', until: '' }, practice: { code: 'sample' } }),
      practiceStatus: async () => ({ connected: true, tool3d: true, until: null, from: null, model: null }),
    };
    await withStandInGlobals({
      document: { getElementById: () => card, documentElement: { hasAttribute: () => false } },
      navigator: { language: 'ko-KR' },
      window: { elanousGrant: bridge, addEventListener: (type: string, fn: () => void) => events.set(type, fn) },
      setInterval: (fn: () => void) => events.set('timer', fn),
    }, () => import(`../../../../apps/desktop/src/credit-redeem/renderer.js?missing-${seed}-${Date.now()}`));
    const fire = async (key: string) => {
      events.get(key)!();
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    const click = '#open-codexclick';
    const check = (missing: boolean) => {
      assert.match(card.innerHTML, /id="open-codex"/);
      assert.equal(card.innerHTML.includes('Codex 가 설치돼 있지 않아요'), missing);
    };
    await fire('#codeinput');
    await fire('#goclick');
    await fire('#acceptclick');
    assert.match(card.innerHTML, /\$5\.00/); // the credit left on the code, from the accept answer
    await fire(click);
    check(true);
    const trigger = [click, 'focus', 'timer'][(seed - 1) % 3] ?? click;
    await fire(trigger);
    check(true);
    installed = true;
    await fire(trigger);
    check(false);
    assert.equal(launches, trigger === click ? 1 : 0);
    recorder.event('codex-installed', { trigger, launches });

    if (trigger === 'focus') {
      // The passive result arrives first. A later launch failure still belongs to this card.
      installed = false;
      await fire(click);
      check(true);
      installed = true;
      let found!: (value: boolean) => void;
      let failLaunch!: (reason: Error) => void;
      pendingCheck = new Promise(resolve => { found = resolve; });
      pendingLaunch = new Promise((_, reject) => { failLaunch = reject; });
      await fire('focus');
      await fire(click);
      check(true);
      found(true);
      await new Promise(resolve => setTimeout(resolve, 0));
      check(false);
      failLaunch(new Error('launch failed'));
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.match(card.innerHTML, /Codex 앱을 직접 열어 주세요/);
    }
    return { ok: true };
  },
}];
