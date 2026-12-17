import assert from 'node:assert/strict';
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { last, until, world } from '../../../../apps/desktop/src/first-run-ai-list.fixture.js';
import { parseSetupAction } from '../../../../apps/desktop/src/first-run-setup.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'DESKTOP-HUB-CODE-FEEDBACK-1211',
    title: 'Windows AI hub shows Checking… on the first code press and keeps free options collapsed',
    async run(ctx) {
      const page = join(ctx.universeRoot, 'setup.html');
      copyFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), page);
      // Hold the shell messages until the synchronous first frame has been checked.
      const sent: string[] = [];
      const dom = await JSDOM.fromFile(page, {
        runScripts: 'dangerously',
        beforeParse(win) { win.open = (url) => { sent.push(String(url)); return null; }; },
      });
      const actions = () => sent.map(parseSetupAction).filter((a) => a?.action === 'ai');
      const w = world({}, { win: true });
      const run = w.setup.start();
      const render = () => (dom.window as unknown as { renderSetup(view: object): void }).renderSetup(last(w));
      const doc = dom.window.document;
      const button = doc.querySelector<HTMLButtonElement>('#ai-code-apply')!;
      const field = doc.querySelector<HTMLInputElement>('#ai-code-input')!;
      const status = doc.querySelector<HTMLElement>('#ai-code-status')!;
      const options = doc.querySelector<HTMLDetailsElement>('#ai-options-box')!;
      const form = doc.querySelector<HTMLFormElement>('#ai-code-form')!;
      try {
        await until(() => !!last(w).aiList);
        render();
        assert.equal(options.hidden, false);
        assert.equal(options.open, false);
        assert.equal(options.querySelector('summary')?.textContent, 'No AI yet? Ways to start free');
        assert.match(options.textContent!, /Start free/);
        assert.equal(button.textContent, 'Enter code');
        field.value = 'ELN-TEST-0001';
        button.click();
        assert.equal(button.textContent, 'Checking…');
        assert.equal(button.disabled, true);
        assert.equal(field.readOnly, true);
        assert.equal(status.hidden, false);
        assert.equal(status.textContent, 'Checking the code…');
        assert.equal(options.open, false);
        form.requestSubmit();
        const [code] = actions();
        assert.deepEqual(actions(), [{ action: 'ai', op: 'code', value: 'ELN-TEST-0001' }]);
        assert.ok(code?.action === 'ai' && code.op === 'code' && code.value);
        ctx.recorder.event('desktop.hub.first-press', { label: button.textContent, sent: actions().length });
        const checking = w.setup.answerAiCode(code.value);
        render();
        assert.equal(button.textContent, 'Checking…');
        await checking;
        render();
        assert.deepEqual(w.calls.filter((line) => line.startsWith('desktop redeem')), ['desktop redeem ELN-TEST-0001']);
        assert.equal(form.hidden, true);
        assert.equal(status.hidden, true);
        assert.match(doc.querySelector('#ai-code-where')!.textContent!, /^✓/);
        assert.equal(options.hidden, true);
        ctx.recorder.event('desktop.hub.connected', { connected: last(w).aiList!.code.connected });
        return { ok: true };
      } finally {
        dom.window.close();
        w.setup.answerAiContinue();
        await run;
      }
    },
  },
];
