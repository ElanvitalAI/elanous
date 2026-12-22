import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import type { SimWorldScenario } from '../types.js';
import site from './fake-issuance.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-PASSKEY-HANDOFF-CARD-PROOF',
  title: 'Passkey, push and CAPTCHA prompts yield one handoff and no automatic solving',
  async run({ universeRoot, recorder }) {
    for (const [reason, prompt] of [
      ['passkey', 'Use your passkey'],
      ['push', 'Approve the sign-in on your device'],
      ['captcha', 'Verify you are human'],
    ]) {
      const home = mkdtempSync(join(universeRoot, 'human-wall-'));
      let reads = 0;
      const { pane, views, logs } = rig({ home, vault: {
        has: async () => { reads++; return { username: true, password: true }; },
        read: async () => { reads++; return {}; },
      } });
      let cleared = false;
      const url = (site as { steps: { url: string }[] }).steps[0]!.url;
      FakeWc.hook = (method, params) => {
        if (method !== 'Runtime.evaluate' || !String(params?.expression).includes('const frameUrls')) return;
        // Execute the actual page-inspection expression against synthetic visible DOM facts.
        const document = { querySelectorAll: (selector: string) => {
          if (selector.includes('h1') && !cleared) return [{ innerText: prompt, getBoundingClientRect: () => ({ width: 100, height: 20 }) }];
          // An OTP alternative must not turn a human-only prompt into autofill.
          if (selector.includes('one-time-code') && !cleared) return [{ getBoundingClientRect: () => ({ width: 100, height: 20 }) }];
          return [];
        } };
        return { result: { value: runInNewContext(String(params?.expression), { document, location: { href: url } }) } };
      };
      try {
        const result = await pane.agentAction('open', { url });
        assert.equal((result.handoff as { reason: string })?.reason, reason);
        assert.equal((result.handoff as { mode: string }).mode, 'handed-off');
        assert.equal(result.otpCode, undefined);
        assert.match((result.handoff as { prompt: string }).prompt, /Your turn:.*Done/);
        for (const action of ['click', 'type', 'evaluate', 'takeover'] as const) {
          await assert.rejects(pane.agentAction(action, { selector: 'button', text: 'attempt', expression: '1' }),
            (error: { code?: string }) => error.code === 'handed-off');
        }
        await pane.agentAction('state', {});
        const cards = logs.filter(line => line.includes('browser handoff to the person')).length;
        const attempts = views.flatMap(view => view.cdpCalls).filter(method => method.startsWith('Input.')).length;
        assert.equal(cards, 1);
        assert.equal(attempts, 0);
        assert.equal(reads, 0);
        recorder.event('human-challenge', { reason, cards, attempts });
        // Done alone cannot clear a still-visible challenge; a person must finish it.
        views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
        await assert.rejects(pane.agentAction('takeover', {}), (error: { code?: string }) => error.code === 'handed-off');
        cleared = true;
        views[0]!.emit('will-navigate', { preventDefault() {} }, 'elanous-browser://done');
        const resumed = await pane.agentAction('takeover', {});
        assert.equal((resumed.handoff as { mode: string }).mode, 'agent');
      } finally {
        pane.stopBridge();
        FakeWc.hook = null;
        rmSync(home, { recursive: true, force: true });
      }
    }
    return { ok: true };
  },
}];
