import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';
import { FirstRunSetup, firstRunPolicy, type SetupView } from '../../../../apps/desktop/src/first-run-setup.js';
import { createWindowsHost } from '../../../../apps/desktop/src/first-run-win.js';
import type { SimWorldScenario } from '../types.js';

const html = readFileSync(new URL('../../../../apps/desktop/src/setup.html', import.meta.url), 'utf8');
const last = 'Ubuntu installation stopped.';
const ready = 'elanous-ready';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WIN-FIRSTRUN-KIT-FALSE-SUCCESS-PROOF',
  title: 'Windows first run requires the kit completion line and a successful exit',
  async run(ctx) {
    const policy = firstRunPolicy();
    const cases = [
      { id: 'no-log', code: 0, line: '', detail: 'The Windows setup kit did not write a log.' },
      { id: 'missing-done', code: 0, line: last, detail: last },
      { id: 'failed-exit', code: 1, line: last, detail: last },
      { id: 'done-with-failed-exit', code: 1, line: ready, detail: ready },
      { id: 'done-without-exit-code', code: null, line: ready, detail: ready },
      { id: 'done', code: 0, line: ready, detail: 'WSL, Ubuntu and Elanous are installed' },
    ];
    const mismatches: string[] = [];
    for (const scene of cases) {
      const noop = () => {};
      const host = createWindowsHost({
        policy, localAppData: join(ctx.universeRoot, scene.id), sleep: async () => {},
        launchKit: async (script) => {
          if (scene.line) appendFileSync(join(dirname(script), policy.windowsKit.logFile), scene.line + '\r\n');
          return { code: scene.code, declined: false };
        },
      });
      const setup = new FirstRunSetup({
        policy, platform: 'win32', uid: process.getuid?.() ?? 0,
        detect: async () => ({ state: 'not-installed', bin: null, kitMode: 'elevate' }),
        runKit: host.runKit, resolveBin: host.resolveBin, isRegistered: () => false,
        health: async () => ({ up: true, baseUrl: new URL(policy.installer.url).origin, setupMode: false }),
        httpGet: async () => { throw new Error('Unexpected download'); },
        saveInstaller: () => { throw new Error('Unexpected installer'); },
        run: async () => ({ code: 0, stdout: '{"found":[]}' }),
        spawnSignIn: (_bin, _args, onLine) => ({
          answer: noop, stop: noop,
          done: Promise.resolve().then(() => {
            onLine('{"t":"brain","usable":true}');
            onLine('{"t":"done","ok":true,"reason":"already-set"}');
            return 0;
          }),
        }),
        openInPane: noop, readConsent: () => null, writeConsent: noop,
        sleep: async () => {}, openApp: noop,
      });
      const sent: string[] = [];
      const dom = new JSDOM(html, {
        runScripts: 'dangerously',
        beforeParse(win) { win.open = (url) => { sent.push(String(url)); return null; }; },
      });
      try {
        await setup.start();
        const view = setup.snapshot();
        (dom.window as unknown as { renderSetup(view: SetupView): void }).renderSetup(view);
        const kit = view.steps.find((step) => step.id === 'kit');
        const document = dom.window.document;
        const fix = document.querySelector<HTMLElement>('#fix')!;
        const button = document.querySelector<HTMLButtonElement>('#fix-btn')!;
        if (!fix.hidden) button.click();
        const actual = {
          status: kit?.status, detail: kit?.detail,
          health: view.steps.find((step) => step.id === 'health')?.status,
          fix: fix.hidden ? null : button.textContent,
          reason: fix.hidden ? null : document.querySelector('#fix-reason')?.textContent,
          retry: sent.some((url) => {
            const action = new URL(url);
            return action.hostname === 'retry' && action.searchParams.get('step') === 'kit';
          }),
        };
        ctx.recorder.event('desktop.windows-kit-outcome', { case: scene.id, ...actual });
        const done = scene.id === 'done';
        try {
          assert.deepEqual(actual, {
            status: done ? 'done' : 'failed', detail: scene.detail, health: done ? 'done' : 'pending',
            fix: done ? null : 'Fix', reason: done ? null : scene.detail, retry: !done,
          });
        } catch {
          mismatches.push(`${scene.id}: ${JSON.stringify(actual)}`);
        }
      } finally {
        setup.dispose();
        dom.window.close();
      }
    }
    return mismatches.length ? { ok: false, reason: 'Windows kit outcome differs from the setup contract', diff: mismatches.join('\n') } : { ok: true };
  },
}];
