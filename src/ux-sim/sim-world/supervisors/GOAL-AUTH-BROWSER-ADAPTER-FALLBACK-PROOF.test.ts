import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BODY_NAMES, loadBodyLoginPolicy, runBodyLogin } from '../../../kit/body-login/index.js';
import { desktopDriver, livePorts } from '../../../kit/body-login/live.js';
import { installSite } from '../desktop/desktop-browser-oauth.js';
import { rig } from '../desktop/fake-desktop-browser.js';

async function scene(desktop: 'missing' | 'ready' | 'captcha', adapter = 'ready') {
  const policy = loadBodyLoginPolicy();
  const body = BODY_NAMES[0]!;
  const provider = policy.bodies[body].authHosts[0]!;
  const account = 'member@example.invalid';
  const binding = { host: 'remote.invalid', profile: 'isolated', provider, account };
  const key = policy.browser.asideBindingEnv!;
  const old = process.env[key];
  const home = mkdtempSync(join(tmpdir(), 'auth-scene-'));
  const redirect = 'http://' + policy.callbackHosts[0] + ':4242/callback';
  const url = 'https://' + provider + '/auth?redirect_uri=' + encodeURIComponent(redirect) + '&state=private-state';
  const callback = redirect + '?code=private-code&state=private-state';
  const button = policy.browser.approveButtons[0]!;
  const restore = installSite({
    [url]: { facts: { signedOut: desktop !== 'ready', text: desktop === 'captcha' ? 'CAPTCHA' : '', buttons: [button] },
      next: { [button]: callback } },
  });
  const cards: string[] = [];
  const argv: string[] = [];
  let printed = '';
  let delivered = false;
  try {
    process.env[key] = JSON.stringify(adapter === 'wrong' ? { ...binding, account: 'other@example.invalid' } : binding);
    const { pane } = rig(home);
    const notify = async (line: string) => { cards.push(line); return true; };
    const ports = livePorts(policy, {
      notify,
      desktop: desktopDriver(policy, notify, async (_, args) => ({ ok: true, ...await pane.agentAction('oauth', args) }),
        async () => {}, (() => { let t = 0; return () => t += policy.timeouts.browserSec * 1000; })()),
      async runAside(args) {
        argv.push(...args);
        const script = readFileSync(args.at(-1)!, 'utf8');
        let location = '';
        const page = { url: () => location, on() {}, locator: (ref: string) => ({
          count: () => 0, click: () => { if (ref === 'go') location = callback; },
        }) };
        const tree = adapter === 'missing' ? policy.browser.signedOutMarkers[0] : 'button "' + button + '" [ref=go]';
        // Execute the production REPL program with synthetic browser events, including its private reply channel.
        const run = new Function('openTab', 'snapshot', 'closeTab', 'console', 'return (async () => {' + script + '})()');
        await run((u: string) => { location = u; return page; }, () => ({ tree }), () => {},
          { log: (line: string) => { printed += line; } });
        return printed;
      },
    });
    const receipt = await runBodyLogin({ host: 'target.invalid', body, account, tag: false }, {
      ...ports, reach: async () => true, launch: async () => ({ ok: true }),
      probe: async () => ({ ok: delivered, detail: 'probe' }),
      start: async () => ({
        url: async () => url, close() {},
        deliver: async u => ({ ok: delivered = u === callback, detail: 'relay' }),
        finished: async () => ({ ok: delivered, detail: 'finish' }),
      }),
    }, policy);
    expect(JSON.stringify({ receipt, cards, argv, printed })).not.toMatch(/private-code|private-state/);
    return { receipt, cards, argv, binding };
  } finally {
    restore();
    if (old === undefined) delete process.env[key]; else process.env[key] = old;
    rmSync(home, { recursive: true, force: true });
  }
}

test('missing desktop session uses the bound remote profile and records Aside', async () => {
  const { receipt, argv, binding, cards } = await scene('missing');
  expect(receipt).toMatchObject({ outcome: 'ok', browser: 'aside' });
  expect(argv.slice(1, 5)).toEqual(['--host', binding.host, '--profile', binding.profile]);
  expect(cards).toHaveLength(0);
});

test('both missing or mismatched owner gives one handoff card', async () => {
  for (const mode of ['missing', 'wrong']) {
    const { receipt, cards, argv } = await scene('missing', mode);
    expect(receipt).toMatchObject({ outcome: 'needs-human', browser: 'human' });
    expect(cards).toHaveLength(1);
    expect(argv.includes('--profile')).toBe(mode === 'missing');
  }
});

test('desktop wins and a captcha never switches profiles', async () => {
  for (const mode of ['ready', 'captcha'] as const) {
    const { receipt, argv } = await scene(mode);
    expect(receipt).toMatchObject({ outcome: mode === 'ready' ? 'ok' : 'needs-human', browser: 'desktop' });
    expect(argv).toEqual([]);
  }
});
