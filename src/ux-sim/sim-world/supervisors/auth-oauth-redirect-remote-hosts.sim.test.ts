import { expect, test } from 'bun:test';
import { mkdtempSync, existsSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rig, FakeWebContents } from '../desktop/fake-desktop-browser.js';
import { OAUTH_FACTS_EXPRESSION } from '../../../browser-shared/browser-oauth.js';
import { tunnelLimits } from '../../../../apps/desktop/src/browser-oauth-tunnel.js';
import { desktopDriver } from '../../../kit/body-login/live.js';
import { runBodyLogin, loadBodyLoginPolicy } from '../../../kit/body-login/index.js';

// GOAL-AUTH-OAUTH-REDIRECT-REMOTE-HOSTS-PROOF: real bridge entry + attached SSH process seam + TCP callback.
// The fake provider requires the browser's saved cookie. Only the remote CLI fixture receives the code.
for (const mode of ['success', 'wrong-state', 'captcha', 'timeout', 'transport-failed'] as const) {
  test(`remote OAuth / ${mode}: private callback and reaped tunnel`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'oauth-remote-'));
    const oldPath = process.env.PATH;
    const oldLifetime = tunnelLimits.lifetime;
    const proto = FakeWebContents.prototype as unknown as { loadURL: FakeWebContents['loadURL'];
      executeJavaScript(this: FakeWebContents, expression: string): Promise<unknown> };
    const original = { load: proto.loadURL, exec: proto.executeJavaScript };
    const code = 'synthetic-private-code';
    const state = 'synthetic-state';
    let signedIn = false;
    let consent = false;
    let callbackRequests = 0;
    const cli = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
      callbackRequests++;
      const url = new URL(req.url);
      signedIn = url.searchParams.get('code') === code && url.searchParams.get('state') === state;
      return new Response('', { status: signedIn ? 302 : 400, headers: { location: '/signed-in' } });
    } });
    const redirect = `http://127.0.0.1:${cli.port}/callback`;
    const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(req) {
      if (req.headers.get('cookie') !== 'saved=session') return new Response('', { status: 401 });
      consent = true;
      return new Response('', { status: 302, headers: { location: `${redirect}?code=${code}&state=${mode === 'wrong-state' ? 'other' : state}` } });
    } });
    const argvFile = join(root, 'argv.json');
    // Simulated SSH direct-tcpip transport; exercise the production spawn/stdio/kill/reap implementation.
    writeFileSync(join(root, 'ssh'), `#!${process.execPath}\n` + `
import { connect } from 'node:net';
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify({ args: process.argv.slice(2), pid: process.pid }));
if (${JSON.stringify(mode)} === 'transport-failed') process.exit(1);
const target = process.argv[process.argv.indexOf('-W') + 1];
const socket = connect({ host: '127.0.0.1', port: Number(target.split(':').pop()) });
socket.on('error', () => process.exit(1));
process.stdin.pipe(socket); socket.pipe(process.stdout);
`, { mode: 0o700 });
    process.env.PATH = root + ':' + oldPath;
    // Timeout lifetime must outlast the fake SSH child's startup on a loaded host (the page hangs regardless).
    tunnelLimits.lifetime = mode === 'timeout' ? 3000 : 4000;
    const r = rig(join(root, 'desktop'));
    r.pane['oauthSleep'] = async () => {};
    const auth = `https://provider.example/authorize?redirect_uri=${encodeURIComponent(redirect)}&state=${state}`;
    proto.loadURL = async function(this: FakeWebContents, url) {
      if (url === auth) this.session.cookies.set('saved', 'session');
      await original.load.call(this, url); // existing saved browser session
    };
    proto.executeJavaScript = async function(this: FakeWebContents, expression) {
      if (this.url !== auth) return original.exec.call(this, expression);
      while (!existsSync(argvFile) && !this.closed) await Bun.sleep(1);
      if (mode === 'timeout') return new Promise(() => {});
      if (expression === OAUTH_FACTS_EXPRESSION) return {
        title: 'Consent', text: mode === 'captcha' ? 'CAPTCHA' : '', buttons: ['Allow'], accounts: [], chooser: false,
      };
      const response = await fetch(`http://127.0.0.1:${provider.port}/consent`, {
        headers: { cookie: `saved=${this.session.cookies.get('saved')}` }, redirect: 'manual',
      });
      this.emit('will-redirect', { preventDefault() {} }, response.headers.get('location'));
      return true;
    };
    try {
      const approve = desktopDriver({ ...loadBodyLoginPolicy(), browser: { ...loadBodyLoginPolicy().browser, autoHosts: ['provider.example'] } }, async () => true,
        async (_name, args) => ({ ok: true, ...await r.pane.agentAction('oauth', args) }),
        undefined, undefined, 'synthetic-remote');
      const base = loadBodyLoginPolicy();
      const body = Object.keys(base.bodies)[0] as keyof typeof base.bodies;
      const result = await runBodyLogin({ host: 'synthetic-remote', body, account: null }, {
          now: Date.now, reach: async () => true, launch: async () => ({ ok: true }),
          probe: async () => ({ ok: signedIn, detail: 'CLI sign-in status' }),
          start: async () => ({ url: async () => auth,
            deliver: async () => { throw new Error('Legacy code replay must not run'); },
            finished: async () => ({ ok: signedIn, detail: 'CLI accepted callback' }), close() {} }),
          approve, notify: async () => true, tag: async () => ({ ok: true, detail: 'recorded' }),
        }, { ...base, bodies: { ...base.bodies, [body]: { ...base.bodies[body]!, authHosts: ['provider.example'] } } });
      expect(result.outcome).toBe(mode === 'success' ? 'ok' : 'needs-human');
      expect(signedIn).toBe(mode === 'success');
      expect(callbackRequests).toBe(mode === 'success' ? 1 : 0);
      expect(consent).toBe(!['captcha', 'timeout'].includes(mode));
      const ssh = JSON.parse(readFileSync(argvFile, 'utf8')) as { args: string[]; pid: number };
      expect(ssh.args).toContain('-W');
      expect(() => process.kill(ssh.pid, 0)).toThrow();
      expect(JSON.stringify({ result, logs: r.logs, argv: ssh.args, clipboard: r.clipboard })).not.toContain(code);
      expect(r.pane['oauthPending'].size).toBe(0);
      const page = r.views.find(v => v.webContents.loads.includes(auth))!.webContents;
      expect(page.closed).toBe(mode !== 'captcha');
    } finally {
      proto.loadURL = original.load;
      proto.executeJavaScript = original.exec;
      process.env.PATH = oldPath;
      tunnelLimits.lifetime = oldLifetime;
      provider.stop(true); cli.stop(true);
      for (const view of r.views) view.webContents.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('remote OAuth refuses non-loopback redirect targets before opening SSH', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oauth-remote-'));
  const r = rig(root);
  let opened = false;
  r.pane['oauthTunnel'] = () => { opened = true; throw new Error('must not open'); };
  try {
    for (const target of ['https://127.0.0.1/callback', 'http://external.example/callback', 'http://user:password@localhost/callback']) {
      const result = await r.pane.agentAction('oauth', { remoteHost: 'synthetic-remote',
        url: 'https://provider.example/authorize?redirect_uri=' + encodeURIComponent(target), callbackHosts: ['localhost'] });
      expect(result.kind).toBe('failed');
    }
    expect(opened).toBe(false);
  } finally {
    for (const view of r.views) view.webContents.close();
    rmSync(root, { recursive: true, force: true });
  }
});
