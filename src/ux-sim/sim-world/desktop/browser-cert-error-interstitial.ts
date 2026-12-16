// BROWSER-CERT-ERROR-INTERSTITIAL — real BrowserPane over simulated Electron events.
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { rig } from './fake-desktop-browser.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BROWSER-CERT-ERROR-INTERSTITIAL',
  title: 'Certificate failures show a safe warning and keep agent actions blocked for the tab lifetime',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const r = rig(join(ctx.universeRoot, 'cert-home'));
    r.pane.show(false);
    await r.pane.agentAction('open', { url: 'https://example.test/' });
    const wc = r.views[2]!.webContents;
    const commands: string[] = [];
    const send = wc.debugger.sendCommand;
    wc.debugger.sendCommand = async (method, params) => { commands.push(method); return send(method, params); };
    wc.emit('did-fail-load', {}, -202, 'ERR_CERT_AUTHORITY_INVALID', 'https://bad.test/?secret=1', false);
    wc.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://bad.test/', true);
    check('subframe certificate and ordinary network errors do not install a warning', wc.url, 'https://example.test/');
    wc.emit('did-fail-load', {}, -202, 'ERR_CERT_AUTHORITY_INVALID', 'https://bad.test/?secret=1', true);
    check('certificate failure loads a local warning', wc.url.startsWith('data:text/html'), true);
    const html = decodeURIComponent(wc.url.slice(wc.url.indexOf(',') + 1));
    check('warning identifies the host but excludes query secrets and scripts', [html.includes('Connection is not private'), html.includes('bad.test'), html.includes('secret=1'), html.includes('<script'), html.includes('<a href="about:blank">Back to safety</a>')], [true, true, false, false, true]);
    const refused = async (action: 'snapshot' | 'open' | 'takeover' | 'click' | 'evaluate') => {
      try { await r.pane.agentAction(action, { url: 'https://bad.test/', selector: 'button', expression: '1' }); return false; }
      catch (e) { return String(e).includes('Certificate error'); }
    };
    for (const action of ['snapshot', 'open', 'takeover', 'click', 'evaluate'] as const) check(`${action} is blocked`, await refused(action), true);
    for (const url of ['about:blank', 'data:text/html,warning', 'http://example.test/']) {
      wc.emit('did-navigate', {}, url);
      check(`${url} does not unlock actions`, await refused('takeover'), true);
    }
    check('certificate bypass is never requested', commands.includes('Security.setIgnoreCertificateErrors'), false);
    wc.emit('did-navigate', {}, 'https://good.test/');
    check('an HTTPS commit alone does not clear the block', await refused('takeover'), true);
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
