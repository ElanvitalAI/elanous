import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { loadAiConnectPolicy, planConnect } from '../../../onboarding/ai-connect.js';
import { last, SECRET, until, world } from '../../../../apps/desktop/src/first-run-ai-list.fixture.js';
import { confirmContext, parseSetupAction } from '../../../../apps/desktop/src/first-run-setup.js';
import { benefitLine } from '../../../../apps/desktop/src/credit-redeem/code-benefits-text.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-ONBOARDING-POLISH-1211',
  title: 'Desktop AI connection details, cancellable key checks and local code expiry',
  async run(ctx) {
    const w = world({}, { win: true, device: 'PC' });
    const cli = w.deps.run;
    const plan = join(ctx.universeRoot, 'no-ai.json');
    writeFileSync(plan, JSON.stringify(planConnect([], loadAiConnectPolicy(), 16)));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let checking = false;
    w.deps.run = async (bin, args, opts) => {
      if (args.join(' ') === 'ai key --provider openrouter') {
        checking = true;
        await gate;
      }
      const result = await cli(bin, args, opts);
      if (args.join(' ') !== 'ai --json' || w.state.found.openrouter) return result;
      const report = JSON.parse(result.stdout.slice(result.stdout.indexOf('{')));
      report.plan = JSON.parse(readFileSync(plan, 'utf8'));
      return { ...result, stdout: JSON.stringify(report) };
    };

    const html = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');
    let action = '';
    const dom = new JSDOM(html, { runScripts: 'dangerously', beforeParse(window) {
      window.open = (url) => { action = String(url); return null; };
    } });
    const doc = dom.window.document;
    const render = (view: object) => (dom.window as unknown as { renderSetup(v: object): void }).renderSetup(view);
    const row = () => doc.querySelector('#ai-rows [data-id="openrouter"]')!;
    const next = () => doc.querySelector<HTMLButtonElement>('#ai-continue')!;
    try {
      const run = w.setup.start();
      await until(() => !!last(w).aiList);
      render(last(w));
      const box = doc.querySelector<HTMLDetailsElement>('#ai-options-box')!;
      assert.equal(box.hidden, false);
      box.open = true;
      const options = doc.querySelector('#ai-options')!.cloneNode(true) as Element;
      const commands = Array.from(options.querySelectorAll('details'), (detail) => {
        assert.equal(detail.open, false);
        assert.equal(detail.querySelector('summary')?.textContent, 'Details');
        detail.remove();
        return detail.querySelector('code')?.textContent;
      });
      assert.ok(commands.includes('eln ai key'));
      assert.ok(commands.includes('eln ai login <codex|claude|agy>'));
      assert.doesNotMatch(options.textContent!, /\b(?:eln|elanous) ai\b/);
      assert.match(options.textContent!, /Create a key at the page below/);
      assert.match(options.textContent!, /I have a ChatGPT, Claude or Google AI plan/);
      assert.equal(options.querySelector('a')?.href, 'https://aistudio.google.com/apikey');
      ctx.recorder.event('desktop.ai.details', { commands });

      const pending = w.setup.answerAiKey('openrouter', SECRET);
      await until(() => checking);
      render(last(w));
      assert.equal(row().querySelector('[role=status]')?.textContent, 'Checking the key · usually under a minute');
      assert.doesNotMatch(row().textContent!, /Working…/);
      const cancel = row().querySelector<HTMLButtonElement>('button.ai-cancel')!;
      assert.equal(cancel.textContent, 'Cancel');
      cancel.click();
      assert.deepEqual(parseSetupAction(action), { action: 'ai', op: 'cancel' });
      w.setup.answerAiCancel();
      render(last(w));
      assert.equal(row().querySelector('button:enabled')?.textContent, 'Enter key');
      assert.equal(next().disabled, false);
      assert.equal(next().textContent, 'Continue');
      ctx.recorder.event('desktop.ai.cancel', { continueEnabled: !next().disabled });
      release();
      await pending;
      render(last(w));
      assert.equal(row().querySelector('.ok')?.textContent, '✓ Connected');
      assert.ok(w.views.every((v) => !v.aiList?.error));
      w.setup.answerAiContinue();
      await run;
      assert.ok(!JSON.stringify(w.views).includes(SECRET) && !w.setup.logText().join('\n').includes(SECRET));
      ctx.recorder.event('desktop.ai.late-save', { connected: w.state.found.openrouter !== undefined });

      const question = 'Use an OpenRouter API key instead?';
      const lines = ['ChatGPT Plus', 'Claude Pro', 'Z.ai GLM Coding Plan'];
      assert.equal(confirmContext(question, lines), '');
      lines.push('OpenRouter: billed per use');
      render({ steps: [], signIn: { lines, openedInPane: false, context: confirmContext(question, lines),
        question: { t: 'confirm', id: 'q1', question, defaultYes: false } } });
      assert.equal(doc.querySelector('#confirm-text')?.textContent, question);
      assert.equal(doc.querySelector('#confirm-context')?.textContent, 'OpenRouter: billed per use');
      ctx.recorder.event('desktop.ai.confirm', { context: doc.querySelector('#confirm-context')?.textContent });

      const now = new Date('2026-12-10T06:30:00Z');
      const end = '2026-12-10T21:59:00Z';
      const expiry = [
        benefitLine('en', 'Class', end, now, 'America/Los_Angeles'),
        benefitLine('ko', 'Class', end, now, 'Asia/Seoul'),
        benefitLine('en', 'Class', end, now, 'UTC'),
      ];
      assert.deepEqual(expiry, [
        'Class applied · until tomorrow 1:59 PM (PST)',
        'Class 적용 · 내일 오전 6:59 (GMT+9) 까지',
        'Class applied · until today 9:59 PM (UTC)',
      ]);
      ctx.recorder.event('desktop.code.expiry', { expiry });
      return { ok: true };
    } finally {
      release();
      dom.window.close();
    }
  },
}];
