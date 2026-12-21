// BODY-LOGIN-ASIDE sim scenes — the whole door over fake ports (no ssh · no browser · no network).
import { describe, expect, test } from 'bun:test';
import { callbackRefusal, loadBodyLoginPolicy, runBodyLogin, type ApproveVerdict, type BodyLoginPorts, type LaunchVerdict, type LoginSession } from './index.js';
import { classifyLaunch, isLocalHost, loopbackUrlIn, probeVerdict, quarantineApproved, startScript } from './live.js';
import { asideApproveScript, parseAsideResult } from './aside-script.js';
import { loadHostTagSchema, tagError } from '../resource-facts/host-tags.js';

const policy = loadBodyLoginPolicy();
const AUTH = 'https://accounts.google.com/o/oauth2/auth?client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A52726%2Fauth%2Fcallback&state=s';
const CB = 'http://localhost:52726/auth/callback?state=s&code=abc';

interface Scene {
  reach?: boolean; launch?: LaunchVerdict; probes?: boolean[]; url?: string | null; approve?: ApproveVerdict;
  deliver?: { ok: boolean; detail: string }; finished?: { ok: boolean; detail: string }; tagFails?: boolean;
}
function ports(s: Scene) {
  const log = { notified: [] as string[], tags: [] as string[], closed: 0, delivered: [] as string[] };
  const probes = [...(s.probes ?? [false, true])];
  let t = 0;
  const session: LoginSession = {
    url: async () => (s.url === undefined ? AUTH : s.url),
    deliver: async (u) => { log.delivered.push(u); return s.deliver ?? { ok: true, detail: 'loopback answered 200' }; },
    finished: async () => s.finished ?? { ok: true, detail: 'ACP authenticate answered' },
    close: () => { log.closed++; },
  };
  const p: BodyLoginPorts = {
    now: () => (t += 10),
    reach: async () => s.reach ?? true,
    launch: async () => s.launch ?? { ok: true },
    probe: async () => ({ ok: probes.shift() ?? false, detail: 'probe' }),
    start: async () => session,
    approve: async () => s.approve ?? { kind: 'callback', url: CB },
    notify: async (l) => { log.notified.push(l); return true; },
    tag: async (_h, b, st) => { log.tags.push(`body:${b}=${st}`); return s.tagFails ? { ok: false, detail: 'proposed: not a writer' } : { ok: true, detail: 'applied' }; },
  };
  return { p, log };
}
const run = (s: Scene, extra: Partial<Parameters<typeof runBodyLogin>[0]> = {}) => {
  const { p, log } = ports(s);
  return runBodyLogin({ host: 'msb1', body: 'agy', account: 'a@example.com', ...extra }, p, policy).then((r) => ({ r, log }));
};

describe('body login — sim scenes', () => {
  test('happy path: URL → Aside callback → relay → finish → verify → tag ok', async () => {
    const { r, log } = await run({});
    expect(r.outcome).toBe('ok');
    expect(log.delivered).toEqual([CB]);
    expect(log.tags).toEqual(['body:agy=ok']);
    expect(log.closed).toBe(1);
    expect(log.notified).toEqual([]);
  });
  test('already signed in = no-op (no sign-in started)', async () => {
    const { r, log } = await run({ probes: [true] });
    expect(r.outcome).toBe('already');
    expect(r.steps.map((s) => s.step)).not.toContain('start');
    expect(log.tags).toEqual(['body:agy=ok']);
  });
  test('--force on a signed-in body that finishes without a browser = already, not a failure', async () => {
    const { r, log } = await run({ url: null, probes: [true, true] }, { force: true });
    expect(r.outcome).toBe('already');
    expect(log.tags).toEqual(['body:agy=ok']);
  });
  test('URL never appears → url-timeout reason', async () => {
    const { r, log } = await run({ url: null, finished: { ok: false, detail: 'no answer' } });
    expect(r.outcome).toBe('failed');
    expect(r.step).toBe('url');
    expect(r.reason).toMatch(/^url-timeout:/);
    expect(log.closed).toBe(1);
  });
  test('code rejected by the CLI → failed at finish', async () => {
    const { r } = await run({ finished: { ok: false, detail: 'authenticate error: invalid_grant' } });
    expect(r.outcome).toBe('failed');
    expect(r.step).toBe('finish');
    expect(r.reason).toMatch(/code rejected/);
  });
  test('a failed sign-in after the start never leaves an ok tag behind', async () => {
    const { log } = await run({ url: null, finished: { ok: false, detail: 'no answer' } });
    expect(log.tags).toEqual(['body:agy=needs-login']);
  });
  test('a registry write that does not apply is surfaced, not swallowed', async () => {
    const { r } = await run({ tagFails: true });
    expect(r.tag).toMatch(/^NOT WRITTEN/);
    expect(r.reason).toMatch(/registry tag not written/);
    expect(r.steps.find((x) => x.step === 'tag')?.ok).toBe(false);
  });
  test('callback that is not the host loopback is refused before any replay', async () => {
    const { r, log } = await run({ approve: { kind: 'callback', url: 'https://evil.example/cb?code=x' } });
    expect(r.reason).toMatch(/code rejected: callback host evil.example/);
    expect(log.delivered).toEqual([]);
  });
  test('a sign-in URL off the body\'s auth host never reaches the browser', async () => {
    const { r, log } = await run({ url: 'https://evil.example/o/oauth2/auth?redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcb' });
    expect(r.step).toBe('url');
    expect(r.reason).toMatch(/refused before the browser: the sign-in URL host evil.example/);
    expect(r.steps.map((s) => s.step)).not.toContain('browser');
    expect(log.delivered).toEqual([]);
  });
  test('host offline', async () => {
    const { r } = await run({ reach: false });
    expect(r.outcome).toBe('failed');
    expect(r.reason).toMatch(/^host offline/);
  });
  test('Gatekeeper-held first launch → one CEO line · tag blocked · needs-human', async () => {
    const { r, log } = await run({ launch: { ok: false, kind: 'gatekeeper', detail: '/opt/homebrew/Caskroom/antigravity-cli/1/antigravity' } });
    expect(r.outcome).toBe('needs-human');
    expect(log.notified).toHaveLength(1);
    expect(log.notified[0]).toMatch(/Gatekeeper/);
    expect(log.tags).toEqual(['body:agy=blocked']);
  });
  test('Aside not available → URL goes to the CEO', async () => {
    const { r, log } = await run({ approve: { kind: 'unavailable', detail: 'aside is not installed' } });
    expect(r.outcome).toBe('needs-human');
    expect(log.notified[0]).toMatch(/Aside is not reachable/);
    expect(log.tags).toEqual(['body:agy=needs-login']);
  });
  test('account ambiguity / 2FA → one CEO line each, nothing typed', async () => {
    const a = await run({ approve: { kind: 'ambiguous', detail: 'a@example.com' } });
    expect(a.r.reason).toMatch(/account ambiguous/);
    const h = await run({ approve: { kind: 'human', detail: '2-Step Verification' } });
    expect(h.log.notified[0]).toMatch(/2-Step Verification/);
  });
  test('verify fails after a clean sign-in → needs-login tag', async () => {
    const { r, log } = await run({ probes: [false, false] });
    expect(r.step).toBe('verify');
    expect(log.tags).toEqual(['body:agy=needs-login']);
  });
  test('--no-notify keeps the line in the receipt only', async () => {
    const { r, log } = await run({ approve: { kind: 'human', detail: 'x' } }, { notify: false });
    expect(log.notified).toEqual([]);
    expect(r.notified).toMatch(/^\(not sent\)/);
  });
});

describe('body login — pure parts', () => {
  test('quarantine approval bit', () => {
    expect(quarantineApproved('0181;6b14eb97;;82A6')).toBe(false);
    expect(quarantineApproved('01c1;6b13f977;Homebrew Cask;0187')).toBe(true);
  });
  test('launch classification', () => {
    expect(classifyLaunch('agy', { code: 0, out: '1.5.25\nLAUNCH-OK\n', timedOut: false })).toEqual({ ok: true });
    expect(classifyLaunch('agy', { code: 0, out: 'dyld: Library not loaded\nLAUNCH-RC 134\n', timedOut: false })).toEqual({ ok: false, kind: 'launch-timeout', detail: 'agy --version exited 134' });
    expect(classifyLaunch('agy', { code: 124, out: 'LAUNCH-TIMEOUT\nQUARANTINE /x/antigravity 0181;6b;;A\n', timedOut: false }))
      .toEqual({ ok: false, kind: 'gatekeeper', detail: '/x/antigravity' });
    expect(classifyLaunch('agy', { code: 124, out: 'LAUNCH-TIMEOUT\nQUARANTINE /x/antigravity none\n', timedOut: false }).ok).toBe(false);
    expect(classifyLaunch('agy', { code: 127, out: 'MISSING\n', timedOut: false })).toMatchObject({ kind: 'missing' });
  });
  test('probe verdicts (grok API-key trap · claude ok)', () => {
    const grok = policy.bodies.grok;
    expect(probeVerdict(grok, { code: 0, out: 'You are not authenticated.\n\nAvailable models:\n', timedOut: false }).ok).toBe(false);
    expect(probeVerdict(grok, { code: 0, out: 'Default model: grok-4.6\nAvailable models:\n', timedOut: false }).ok).toBe(true);
    expect(probeVerdict(policy.bodies.claude, { code: 0, out: '{\n  "loggedIn": true,\n', timedOut: false }).ok).toBe(true);
    expect(policy.bodies.claude.probe.join(' ')).not.toMatch(/-p /); // zero-cost: no model call
    expect(policy.bodies.grok.envUnset).toContain('XAI_API_KEY');
  });
  test('callback refusal checks port and path against the sign-in URL', () => {
    expect(callbackRefusal(policy, AUTH, CB)).toBeNull();
    expect(callbackRefusal(policy, 'https://accounts.google.com/o/oauth2/auth?client_id=x', CB)).toMatch(/no loopback redirect_uri/);
    expect(callbackRefusal(policy, AUTH, 'http://localhost:1/auth/callback?code=a')).toMatch(/port/);
    // a redirect_uri with no explicit port means :80 — a callback on another port is refused, not waved through (r4 must 3)
    const noPort = 'https://accounts.google.com/o/oauth2/auth?redirect_uri=' + encodeURIComponent('http://localhost/auth/callback');
    expect(callbackRefusal(policy, noPort, 'http://localhost:9999/auth/callback?code=a')).toMatch(/port 9999/);
    expect(callbackRefusal(policy, noPort, 'http://localhost/auth/callback?code=a')).toBeNull();
    expect(callbackRefusal(policy, AUTH, 'http://localhost:52726/auth/callback?error=access_denied')).toMatch(/access_denied/);
  });
  test('loopback URL from a CLI\'s own output (no shim call)', () => {
    expect(loopbackUrlIn(`visit: ${AUTH}\n`)).toBe(AUTH);
    expect(loopbackUrlIn('visit https://claude.ai/oauth/authorize?z-abc')).toBeNull();
  });
  test('start script puts the open shim first and drops the SSH markers for agy', () => {
    const s = startScript(policy, 'agy', '/tmp/eln-body-login-t');
    expect(s).toContain('export PATH="$D:$PATH" BROWSER="$D/open"');
    expect(s).toContain('unset SSH_CONNECTION SSH_CLIENT SSH_TTY');
    expect(s).toContain('exec agy acp');
    expect(s).toContain('ln -sf "$D/open" "$D/xdg-open"');
    expect(s).toContain(`|| export DISPLAY=':99'`);
  });
  test('aside script carries the policy and its verdict parses', () => {
    const pad = Buffer.alloc(CB.length);
    const js = asideApproveScript({ pad, url: AUTH, account: 'a@example.com', policy });
    expect(js).toContain('"Sign in"');
    expect(js).not.toMatch(/\x08/u); // a backspace means a regex lost its escape
    expect(js).toContain('blIsCb(blCur.url())'); // a popup that lands on the loopback counts too
    expect(js).toContain("blPage.on('popup'");
    expect(parseAsideResult(`x\nBODY-LOGIN-RESULT {"kind":"callback","masked":[${Array.from(Buffer.from(CB))}]}\n[ok]`, 0, pad)).toEqual({ kind: 'callback', url: CB });
    expect(parseAsideResult('error: Aside is not running', 1, pad).kind).toBe('unavailable');
  });
  test('the registry schema accepts the tags the door writes', () => {
    const schema = loadHostTagSchema();
    for (const b of ['agy', 'claude', 'grok'] as const) for (const st of policy.registry.states) expect(tagError(`body:${b}=${st}`, schema)).toBeNull();
    expect(tagError('body:x=ok', schema)).not.toBeNull();
  });
  test('local host = literal alias or the declared HQ host', () => {
    expect(isLocalHost(policy, 'local', () => 'hq1')).toBe(true);
    expect(isLocalHost(policy, 'hq1', () => 'hq1', () => 'hq1')).toBe(true);
    expect(isLocalHost(policy, 'hq1', () => 'hq1', () => 'hand1')).toBe(false); // run elsewhere → ssh to HQ (r4 must 1)
    expect(isLocalHost(policy, 'hand1', () => 'hq1')).toBe(false);
  });
});

test('AGY-HQ-HOME installs a missing body before attempting OAuth', async () => {
  const { p } = ports({});
  let installed = false;
  const body = 'agy';
  const receipt = await runBodyLogin({ host: 'sim-cloud', body, account: null, install: true }, {
    ...p,
    async launch() { return installed ? { ok: true } : { ok: false, kind: 'missing', detail: 'not on PATH' }; },
    async install() { installed = true; return { ok: true, detail: 'installer exited successfully' }; },
  }, policy);
  expect(receipt.outcome).toBe('ok');
  expect(receipt.steps.map(s => s.step).slice(0, 5)).toEqual(['reach', 'launch', 'install', 'launch', 'probe']);
});
