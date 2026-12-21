import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devicePolicy, runDeviceAuth, type Recipe } from '../../../auth/device.js';
import { FakeWc, rig } from '../../../../apps/desktop/src/browser-pane-test-fixture.js';

// Real BrowserPane.agentAction -> private page/CDP -> real child pipes -> signed-in probe.
// Only Electron and the provider are synthetic. No secret crosses the bridge reply or ledger.
for (const [provider, scene] of [['grok', 'match'], ['gh', 'match'], ['codex', 'match'], ['grok', 'mismatch'], ['grok', 'passkey'], ['grok', 'captcha'], ['grok', 'foreign-origin'], ['grok', 'bad-status']] as const) {
  test(`AUTH-DEVICE-CODE-VIA-ELANOUS-BROWSER: ${provider}/${scene}`, async () => {
    const f = rig(), saved = devicePolicy.providers[provider]!;
    const states: unknown[] = []; f.pane['pushState'] = state => { states.push(state); };
    const marker = join(f.home, 'approved'), script = join(f.home, 'provider.cjs');
    const secret = 'ABCD-EFGH', origin = saved.allowed_origins[0]!;
    const url = scene === 'foreign-origin' ? 'https://foreign.invalid/device' : origin + '/device' + (scene === 'passkey' ? '?user_code=' + secret : '');
    writeFileSync(script, `const fs = require('node:fs');
      if (process.argv[2] === 'status') { console.log(${scene === 'bad-status' ? JSON.stringify('not signed in') : `fs.readFileSync(${JSON.stringify(marker)}, 'utf8')`}); process.exit(0); }
      fs.writeFileSync(${JSON.stringify(marker + '.argv')}, JSON.stringify(process.argv));
      console.log(${JSON.stringify(url)}); console.log(${JSON.stringify(secret)});
      const t = setInterval(() => { if(fs.existsSync(${JSON.stringify(marker)})) { clearInterval(t); process.exit(fs.readFileSync(${JSON.stringify(marker)}, 'utf8') === 'signed in' ? 0 : 1); } }, 10);
    `);
    const recipe: Recipe = { ...saved, command: [process.execPath, script, 'login'], status: [process.execPath, script, 'status'], signed_in: '^signed in' };
    devicePolicy.providers[provider] = recipe;
    const dom = new JSDOM(`<body>${scene === 'passkey' ? 'Use your passkey' : scene === 'captcha' ? 'captcha' : ''}<input name="user_code" value="${scene === 'mismatch' ? 'ZZZZ-ZZZZ' : ''}"><button>${saved.buttons.at(-1)}</button></body>`, { url: origin + '/device', runScripts: 'outside-only' });
    Object.defineProperty(dom.window.HTMLElement.prototype, 'getClientRects', { value: () => [{}] });
    let clicks = 0;
    dom.window.document.querySelector('button')!.addEventListener('click', () => { clicks++; writeFileSync(marker, 'signed in'); });
    FakeWc.hook = (method, params) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'fixture' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
      if (method === 'Runtime.evaluate' && String(params?.expression).includes('const r =')) {
        const value = dom.window.eval(String(params!.expression));
        if (value === 'handoff') writeFileSync(marker, 'denied');
        return { result: { value } };
      }
      return undefined;
    };
    try {
      const reply = await f.pane.agentAction('deviceauth', { provider, host: devicePolicy.local_hosts[0] });
      expect(reply.result).toBe(scene === 'match' ? 'signed-in' : scene === 'bad-status' ? 'failed' : ['passkey', 'captcha'].includes(scene) ? 'handoff' : 'refused');
      expect(clicks).toBe(scene === 'match' || scene === 'bad-status' ? 1 : 0);
      const ledger = readFileSync(join(f.home, '.elanous/desktop/device-auth.jsonl'), 'utf8');
      expect(ledger).toContain('"result":"started"');
      expect(JSON.stringify([reply, ledger, f.logs])).not.toContain(secret);
      expect(ledger).not.toContain(url);
      expect(readFileSync(marker + '.argv', 'utf8')).not.toContain(secret);
      if (scene === 'passkey' || scene === 'captcha') {
        f.views.find(v => v.loads.includes(url))!.emit('did-navigate', {}, url);
        expect(f.pane['history'].list()).toEqual([]);
        expect(JSON.stringify(states)).not.toContain(secret);
        expect(reply.card).toMatchObject({ kind: 'handoff' });
        expect(f.pane['personTabs'].some(t => t.totpProtected)).toBe(true);
        expect(JSON.stringify(f.pane['pageFacts']('human'))).not.toContain(secret);
      }
      if (scene === 'foreign-origin') expect(f.views.some(v => v.loads.includes(url))).toBe(false);
      if (scene === 'match') {
        for (let n = 1; n < devicePolicy.daily_attempt_cap; n++)
          await f.pane.agentAction('deviceauth', { provider, host: devicePolicy.local_hosts[0] });
        expect((await f.pane.agentAction('deviceauth', { provider, host: devicePolicy.local_hosts[0] })).result).toBe('daily-cap');
      }
    } finally { devicePolicy.providers[provider] = saved; FakeWc.hook = null; dom.window.close(); rmSync(f.home, { recursive: true, force: true }); }
  }, 15000);
}

test('unsupported provider and malformed target never spawn; attempts still audited', async () => {
  const f = rig();
  try {
    const start = () => { throw new Error('must not spawn'); };
    const page = { approve: async () => 'refused' as const, close() {} };
    expect((await runDeviceAuth('claude', devicePolicy.local_hosts[0]!, f.home, page, start)).result).toBe('unsupported');
    expect((await runDeviceAuth('grok', '-oProxyCommand=bad', f.home, page, start)).result).toBe('refused');
    expect(existsSync(join(f.home, 'claude.lock'))).toBe(false);
  } finally { rmSync(f.home, { recursive: true, force: true }); }
});
