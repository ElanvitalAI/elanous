// Real BrowserPane acquisition and page injection, with synthetic SMS devices only.
import { Database } from 'bun:sqlite';
import { JSDOM } from 'jsdom';
import { mkdirSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserPane } from '../../../../apps/desktop/src/browser-pane.js';
import { browserWindowRig, FakeWc } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';
import { onOtpSignal } from '../../../../apps/desktop/src/browser-pane-otp-device.js';
import { defaultRelayOtpFeed } from '../../../../apps/desktop/src/browser-otp-relay.js';
import type { OtpDeps } from '../../../../apps/desktop/src/browser-otp.js';
import { MASK_PASSWORD_VALUES } from '../../../browser-shared/site-credentials.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-SMS-OTP-LADDER',
  title: 'SMS events fill the browser without exposing values',
  async run(ctx) {
    const oldHook = FakeWc.hook;
    const evidence: unknown[] = [];
    const checks: boolean[] = [];
    try {
      for (const source of ['Messages', 'android', 'ios-shortcut'] as const) {
        for (const edge of ['fill', 'redirect', 'iframe', 'unlisted-http'] as const) {
          const home = join(ctx.universeRoot, source, edge);
          mkdirSync(join(home, '.elanous'), { recursive: true });
          const now = 1_700_000_000_000 + ctx.seed * 1000;
          const url = edge === 'unlisted-http' ? 'http://login.example/verify' : 'https://login.example/verify';
          const dom = new JSDOM('<form method="post"><input autocomplete="one-time-code"></form>', { url, runScripts: 'outside-only' });
          const { window } = dom;
          const input = window.document.querySelector('input')!;
          input.getBoundingClientRect = () => new window.DOMRect(0, 0, 120, 32);
          const foreign = new JSDOM('<form method="post"><input autocomplete="one-time-code"></form>', { url: 'https://other.example/verify' });
          const foreignInput = foreign.window.document.querySelector('input')!;
          foreignInput.getBoundingClientRect = () => new foreign.window.DOMRect(0, 0, 120, 32);
          const dbPath = join(home, 'chat.db');
          const db = new Database(dbPath);
          db.run('CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT)');
          db.run('CREATE TABLE message (text TEXT, attributedBody BLOB, date INTEGER, handle_id INTEGER, is_from_me INTEGER)');
          if (source === 'Messages') db.run('INSERT INTO message VALUES (?, NULL, ?, 1, 0)', ['Verification code: 482913\n@login.example #482913', (now / 1000 - 978307200) * 1e9]);
          db.close();
          const feed = join(home, 'phone.json');
          writeFileSync(feed, JSON.stringify([{ source, site: 'login.example', text: 'Verification code: 739104', receivedAt: now }]));
          let clock = now;
          const deps: OtpDeps = {
            platform: 'darwin', home, messagesDbOverride: dbPath,
            exists: () => true, nowMs: () => clock, sleep: async ms => { clock += ms; },
            exec: async (_cmd, args) => {
              const reader = new Database(args[2]!, { readonly: true });
              try { return JSON.stringify(reader.query(args[3]!).all()); } finally { reader.close(); }
            },
            ...(source === 'Messages' ? {} : { relayFeed: defaultRelayOtpFeed(1000, { NODE_ENV: 'test', ELANOUS_DESKTOP_OTP_RELAY_FEED: feed })! }),
          };
          const { win, electron, views } = browserWindowRig({ dialogResponse: 0, home });
          const output: unknown[] = [];
          const pane = new BrowserPane(win, electron, line => output.push(line), home, undefined,
            { has: async () => ({ username: false, password: false }), read: async () => ({}) }, undefined, undefined, deps);
          let dispatched = false;
          FakeWc.hook = (method, params) => {
            if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
            if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
            if (method === 'Runtime.evaluate') return { result: { value: window.eval(String(params?.expression)) } };
            if (method === 'Runtime.callFunctionOn') {
              const fn = String(params?.functionDeclaration);
              if (fn.startsWith('function (code, mask)')) {
                dispatched = true;
                // Navigation after the host-side check must still be refused inside the page.
                if (edge === 'redirect') dom.reconfigure({ url: 'https://login.example:8443/verify' });
                if (edge === 'iframe') {
                  input.remove();
                  const frame = window.document.createElement('iframe');
                  window.document.body.appendChild(frame);
                  Object.defineProperty(frame, 'contentDocument', { value: foreign.window.document });
                }
              }
              const args = (params?.arguments ?? []) as { value: unknown }[];
              const call = window.eval('(' + fn + ')') as (...values: unknown[]) => unknown;
              const result = call(...args.map(arg => arg.value));
              output.push(result);
              return { result: { value: result } };
            }
          };
          try {
            pane.show(false);
            views[1]!.url = url;
            await onOtpSignal.call(pane, pane['tabs'].human!, 'focus');
            const valueCorrect = source === 'Messages' ? input.value === '482913' : input.value === '739104';
            checks.push(edge === 'fill'
              ? dispatched && valueCorrect && input.hasAttribute('data-elanous-otp') && input.style.getPropertyValue('-webkit-text-security') === 'disc'
              : input.value === '' && foreignInput.value === '' && (edge !== 'unlisted-http' || !dispatched));
            // The actual isolation-world mask must hide the filled value from evaluations.
            window.eval(MASK_PASSWORD_VALUES);
            checks.push(input.value === '');
            output.push(window.document.documentElement.outerHTML);
            output.push(...views.flatMap(view => view.toolbarScripts));
            const ledgerDir = join(home, '.elanous');
            function readLedgers(dir: string): void {
              for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const path = join(dir, entry.name);
                if (entry.isDirectory()) readLedgers(path); else output.push(readFileSync(path, 'utf8'));
              }
            }
            readLedgers(ledgerDir);
            const serialized = JSON.stringify(output);
            checks.push(!serialized.includes('482913') && !serialized.includes('739104'));
            evidence.push({ source, edge, dispatched, passed: checks.every(Boolean) });
          } finally {
            window.close();
            foreign.window.close();
          }
        }
      }
      ctx.recorder.event('sms-otp-ladder', { cases: evidence, passed: checks.every(Boolean) });
      return checks.every(Boolean) ? { ok: true } : simWorldFailure('SMS auto-fill, origin refusal, or value privacy failed');
    } finally { FakeWc.hook = oldHook; }
  },
}];
