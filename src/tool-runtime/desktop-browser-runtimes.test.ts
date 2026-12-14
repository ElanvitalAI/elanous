// DESKTOP-BROWSER-AGENT-TOOLS — daemon tools against the desktop bridge (fake fetch + a temp home). Literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findNativeTool } from '../native-tool-catalog.js';
import { DESKTOP_BROWSER_RUNTIMES, setDesktopBrowserDeps } from './desktop-browser-runtimes.js';

const homes: string[] = [];
afterEach(() => {
  setDesktopBrowserDeps(null);
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function home(withBridge: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'eln-dbr-'));
  homes.push(dir);
  if (withBridge) {
    mkdirSync(join(dir, '.elanous', 'desktop'), { recursive: true });
    writeFileSync(join(dir, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port: 45123, token: 'tok-xyz', pid: 1 }));
  }
  return dir;
}

const rt = (name: string) => {
  const found = DESKTOP_BROWSER_RUNTIMES.find((r) => r.id === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
};

describe('desktop_browser_* tools', () => {
  test('multiple desktop instances require an explicit selection, without leaking it to the action', async () => {
    const dir = home(false);
    const folder = join(dir, '.elanous', 'desktop');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'browser-bridge-123-aaa.json'), JSON.stringify({ port: 45123, token: 'first', pid: process.pid }));
    writeFileSync(join(folder, 'browser-bridge-456-bbb.json'), JSON.stringify({ port: 45124, token: 'second', pid: process.pid }));
    writeFileSync(join(folder, 'browser-bridge-999-dead.json'), JSON.stringify({ port: 45125, token: 'dead', pid: 2147483647 }));
    const seen: string[] = [];
    setDesktopBrowserDeps({ home: () => dir, fetchImpl: async (url, init) => {
      seen.push(`${url} ${(init.headers as Record<string, string>).authorization} ${init.body}`);
      return new Response('{"ok":true}');
    } });
    const ambiguous = await rt('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
    expect(ambiguous.code).toBe('desktop-ambiguous');
    expect(ambiguous.instances).toEqual(['browser-bridge-123-aaa.json', 'browser-bridge-456-bbb.json']);
    expect(seen).toEqual([]);
    const missing = await rt('desktop_browser_state').run({ instance: 'missing' }, { surface: 'mcp' }) as Record<string, unknown>;
    expect(missing.code).toBe('desktop-instance-not-found');
    await rt('desktop_browser_state').run({ instance: 'browser-bridge-456-bbb.json' }, { surface: 'mcp' });
    expect(seen).toEqual(['http://127.0.0.1:45124/v1/browser/state Bearer second {}']);
    rmSync(join(folder, 'browser-bridge-456-bbb.json'));
    await rt('desktop_browser_state').run({}, { surface: 'mcp' });
    expect(seen[1]).toBe('http://127.0.0.1:45123/v1/browser/state Bearer first {}');
  });

  test('routes spaces by verified member identity and ignores a supplied member override', async () => {
    const dir = home(true);
    const seen: unknown[] = [];
    setDesktopBrowserDeps({ home: () => dir, fetchImpl: async (_url, init) => {
      seen.push(JSON.parse(String(init.body)));
      return new Response('{"ok":true}');
    } });
    await rt('desktop_browser_state').run({ spaceMember: 'Review' }, { surface: 'mcp', verifiedOwner: { id: 'Research' } });
    await rt('desktop_browser_state').run({ spaceMember: 'Research' }, { surface: 'mcp', verifiedOwner: { id: 'Review' } });
    expect(seen).toEqual([
      { spaceMember: 'Research', cursorMember: 'Research' },
      { spaceMember: 'Review', cursorMember: 'Review' },
    ]);
  });

  test('fourteen tools, each with an MCP catalog row', () => {
    expect(DESKTOP_BROWSER_RUNTIMES.map((r) => r.id)).toEqual([
      'desktop_browser_open', 'desktop_browser_state', 'desktop_browser_snapshot', 'desktop_browser_screenshot',
      'desktop_browser_click', 'desktop_browser_press_key', 'desktop_browser_hover', 'desktop_browser_select_option', 'desktop_browser_wait', 'desktop_browser_type', 'desktop_browser_scroll', 'desktop_browser_evaluate', 'desktop_browser_pick',
      'desktop_browser_handoff', 'desktop_browser_takeover', 'desktop_browser_fill_credential',
      'desktop_browser_import_session', 'desktop_browser_fill_otp', 'desktop_browser_oauth',
    ]);
    for (const r of DESKTOP_BROWSER_RUNTIMES) {
      expect(r.spec.name).toBe(r.id);
      expect(findNativeTool(r.id)?.host).toEqual(['tui', 'mcp']);
    }
  });

  test('no desktop app → a sentence telling the agent to ask the person, no network call', async () => {
    let called = 0;
    setDesktopBrowserDeps({ home: () => home(false), fetchImpl: (async () => { called += 1; return new Response('{}'); }) as unknown as typeof fetch });
    const out = await rt('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
    expect(out.ok).toBe(false);
    expect(out.code).toBe('desktop-not-running');
    expect(String(out.output)).toContain('Ask the person to open the Elanous desktop app');
    expect(called).toBe(0);
  });

  test('a click goes to POST /v1/browser/click on loopback with the bearer token', async () => {
    const seen: Array<{ url: string; auth: string; body: string }> = [];
    setDesktopBrowserDeps({
      home: () => home(true),
      paneId: () => undefined,
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen.push({ url, auth: String((init.headers as Record<string, string>).authorization), body: String(init.body) });
        return new Response(JSON.stringify({ ok: true, clicked: '#buy', x: 10, y: 20, url: 'https://shop.test/', title: 'Shop' }));
      }) as unknown as typeof fetch,
    });
    const out = await rt('desktop_browser_click').run({ selector: '#buy' }, { surface: 'mcp' }) as Record<string, unknown>;
    expect(seen).toEqual([{ url: 'http://127.0.0.1:45123/v1/browser/click', auth: 'Bearer tok-xyz', body: '{"selector":"#buy"}' }]);
    expect(out.output).toBe('clicked #buy · https://shop.test/ «Shop»');
  });

  test('DESKTOP-BROWSER-AS-CELL: an agent in a desktop pane names its pane as the driver (other pane ids do not)', async () => {
    const bodies: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => { bodies.push(String(init.body)); return new Response(JSON.stringify({ ok: true, clicked: '#a' })); }) as unknown as typeof fetch;
    setDesktopBrowserDeps({ home: () => home(true), paneId: () => 'split-k3x9', fetchImpl });
    await rt('desktop_browser_click').run({ selector: '#a' }, { surface: 'mcp' });
    setDesktopBrowserDeps({ home: () => home(true), paneId: () => 'p0c1be299', fetchImpl });
    await rt('desktop_browser_click').run({ selector: '#a' }, { surface: 'mcp' });
    expect(bodies).toEqual(['{"selector":"#a","driverPane":"split-k3x9"}', '{"selector":"#a"}']);
  });

  test('a screenshot is saved to a file and returned as an image result', async () => {
    const shots = mkdtempSync(join(tmpdir(), 'eln-dbr-shot-'));
    homes.push(shots);
    setDesktopBrowserDeps({
      home: () => home(true),
      screenshotDir: () => shots,
      now: () => new Date('2026-12-03T21:30:00.000Z'),
      fetchImpl: (async () => new Response(JSON.stringify({ ok: true, mediaType: 'image/png', dataB64: 'aGVsbG8=', url: 'https://example.com/' }))) as unknown as typeof fetch,
    });
    const out = await rt('desktop_browser_screenshot').run({}, { surface: 'mcp' }) as Record<string, unknown>;
    const path = join(shots, 'screenshot-2026-12-03T21-30-00-000Z.png');
    expect(out.path).toBe(path);
    expect(out.mediaType).toBe('image/png');
    expect(out.dataB64).toBe('aGVsbG8=');
    expect(existsSync(path)).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('hello');
    expect(out.output).toBe(`screenshot saved to ${path} · https://example.com/`);
  });

  test('a refused action keeps the bridge code and says why', async () => {
    setDesktopBrowserDeps({
      home: () => home(true),
      fetchImpl: (async () => new Response(JSON.stringify({ ok: false, code: 'refused', error: 'typing into a password field is not allowed; ask the person to sign in' }), { status: 403 })) as unknown as typeof fetch,
    });
    const out = await rt('desktop_browser_type').run({ selector: '#pw', text: 'x' }, { surface: 'mcp' }) as Record<string, unknown>;
    expect(out.ok).toBe(false);
    expect(out.output).toBe('desktop_browser_type failed (refused): typing into a password field is not allowed; ask the person to sign in');
  });

  test('a dead port (stale discovery file) reads as not running', async () => {
    setDesktopBrowserDeps({ home: () => home(true), fetchImpl: (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch });
    const out = await rt('desktop_browser_open').run({ url: 'example.com' }, { surface: 'mcp' }) as Record<string, unknown>;
    expect(out.code).toBe('desktop-not-running');
  });

  test('DESKTOP-BROWSER-SPACES-HANDOFF: a click that hit a sign-in wall tells the agent to STOP and how to resume', async () => {
    setDesktopBrowserDeps({
      home: () => home(true),
      fetchImpl: (async () => new Response(JSON.stringify({
        ok: true, clicked: '#signin', x: 1, y: 2, url: 'https://shop.test/login', title: 'Sign in',
        handoff: { space: 'agent', mode: 'handed-off', reason: 'login', prompt: 'Your turn: sign in here, then press Done' },
      }))) as unknown as typeof fetch,
    });
    const out = await rt('desktop_browser_click').run({ selector: '#signin' }, { surface: 'mcp' }) as Record<string, unknown>;
    expect(out.output).toBe('clicked #signin · https://shop.test/login «Sign in»\nSTOP — the tab is now the person\'s turn (login): «Your turn: sign in here, then press Done». Do not retry page actions; poll desktop_browser_state until handoff.mode is "returned", then call desktop_browser_takeover and take a new snapshot.');
  });

  test('DESKTOP-BROWSER-SPACES-HANDOFF: a page action during the handoff comes back as handed-off (409) with the reason', async () => {
    const seen: string[] = [];
    setDesktopBrowserDeps({
      home: () => home(true),
      fetchImpl: (async (url: string) => {
        seen.push(url);
        return new Response(JSON.stringify({ ok: false, code: 'handed-off', error: 'the tab is handed to the person (login); wait until they press Done, then call desktop_browser_takeover' }), { status: 409 });
      }) as unknown as typeof fetch,
    });
    const out = await rt('desktop_browser_snapshot').run({}, { surface: 'mcp' }) as Record<string, unknown>;
    expect(out.code).toBe('handed-off');
    expect(out.output).toBe('desktop_browser_snapshot failed (handed-off): the tab is handed to the person (login); wait until they press Done, then call desktop_browser_takeover');
    await rt('desktop_browser_takeover').run({}, { surface: 'mcp' });
    expect(seen).toEqual(['http://127.0.0.1:45123/v1/browser/snapshot', 'http://127.0.0.1:45123/v1/browser/takeover']);
  });

  test('DESKTOP-BROWSER-SPACES-HANDOFF: state shows the agent tab mode; returned asks for takeover', async () => {
    setDesktopBrowserDeps({
      home: () => home(true),
      fetchImpl: (async () => new Response(JSON.stringify({ ok: true, open: true, agentTab: true, url: 'https://shop.test/', title: 'Shop', handoff: { space: 'agent', mode: 'returned', reason: 'login' } }))) as unknown as typeof fetch,
    });
    const out = await rt('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
    expect(out.output).toBe('browser pane open · https://shop.test/ «Shop» · agent tab: returned\nThe person pressed Done — call desktop_browser_takeover, then take a new snapshot.');
  });

  test('BROWSER-SECRET-INJECT: fill_credential returns field names only, and a saved sign-in form says which tool to call', async () => {
    const seen: string[] = [];
    setDesktopBrowserDeps({
      home: () => home(true),
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen.push(`${url} ${String(init.body)}`);
        if (url.endsWith('/fill')) return new Response(JSON.stringify({ ok: true, filled: true, host: 'login.test', fields: ['username', 'password'], submitted: true, url: 'https://login.test/home', title: 'Home' }));
        return new Response(JSON.stringify({ ok: true, url: 'https://login.test/signin', title: 'Sign in', signIn: { savedCredential: true, host: 'login.test' } }));
      }) as unknown as typeof fetch,
    });
    const opened = await rt('desktop_browser_open').run({ url: 'https://login.test/signin' }, { surface: 'mcp' }) as Record<string, unknown>;
    expect(opened.output).toBe('browser pane open · https://login.test/signin «Sign in»\nSign-in form: a saved sign-in exists for login.test — call desktop_browser_fill_credential (submit: true). The app fills it; you never see the values. Do not type credentials yourself.');
    const filled = await rt('desktop_browser_fill_credential').run({ submit: true }, { surface: 'mcp' }) as Record<string, unknown>;
    expect(filled.output).toBe('filled the saved username and password for login.test and submitted the form · https://login.test/home «Home»');
    expect(seen[1]).toBe('http://127.0.0.1:45123/v1/browser/fill {"submit":true}');
  });

  test('BROWSER-SECRET-INJECT: nothing saved → no-credential tells how the person saves one', async () => {
    setDesktopBrowserDeps({
      home: () => home(true),
      fetchImpl: (async () => new Response(JSON.stringify({ ok: false, code: 'no-credential', error: 'no saved sign-in for login.test; the person can save one with «eln secret set site:login.test:password», or hand the tab over (desktop_browser_handoff)' }), { status: 404 })) as unknown as typeof fetch,
    });
    const out = await rt('desktop_browser_fill_credential').run({}, { surface: 'mcp' }) as Record<string, unknown>;
    expect(out.code).toBe('no-credential');
    expect(out.output).toBe('desktop_browser_fill_credential failed (no-credential): no saved sign-in for login.test; the person can save one with «eln secret set site:login.test:password», or hand the tab over (desktop_browser_handoff)');
  });
});

// ELANOUS-BROWSER-SESSION-IMPORT — the import waits for the person (consent + keychain): its own longer wait, counts-only summary.
describe('desktop_browser_import_session', () => {
  test('posts to /import and summarizes counts and domains', async () => {
    const home = mkdtempSync(join(tmpdir(), 'eln-dbi-'));
    mkdirSync(join(home, '.elanous', 'desktop'), { recursive: true });
    writeFileSync(join(home, '.elanous', 'desktop', 'browser-bridge-77-zzz.json'), JSON.stringify({ port: 45177, token: 'tk', pid: process.pid }));
    const seen: string[] = [];
    setDesktopBrowserDeps({
      home: () => home,
      fetchImpl: async (url, init) => {
        seen.push(`${url} ${String(init.body)}`);
        return new Response(JSON.stringify({ ok: true, host: 'github.com', label: 'Google Chrome', profile: 'elanoustest', imported: 3, skipped: 0, domains: ['github.com', 'gist.github.com'], url: 'https://github.com/', title: 'GitHub' }));
      },
    });
    try {
      const out = await DESKTOP_BROWSER_RUNTIMES.find((r) => r.id === 'desktop_browser_import_session')!.run({ site: 'github.com' }, { surface: 'mcp' }) as Record<string, unknown>;
      expect(seen).toEqual(['http://127.0.0.1:45177/v1/browser/import {"site":"github.com"}']);
      expect(out.output).toBe('brought the github.com sign-in over from Google Chrome «elanoustest»: 3 cookies (github.com, gist.github.com) · https://github.com/ «GitHub» — take a new snapshot');
    } finally {
      setDesktopBrowserDeps(null);
    }
  });
});

// ELANOUS-BROWSER-OTP-AUTOFILL — the agent asks, the app fills from Messages: the result says how many digits, never which.
describe('desktop_browser_fill_otp', () => {
  test('a code page points at the tool; the fill posts to /otp and summarizes counts only', async () => {
    const home = mkdtempSync(join(tmpdir(), 'eln-dbo-'));
    mkdirSync(join(home, '.elanous', 'desktop'), { recursive: true });
    writeFileSync(join(home, '.elanous', 'desktop', 'browser-bridge-78-yyy.json'), JSON.stringify({ port: 45178, token: 'tk', pid: process.pid }));
    const seen: string[] = [];
    setDesktopBrowserDeps({
      home: () => home,
      fetchImpl: async (url, init) => {
        seen.push(`${url} ${String(init.body)}`);
        if (url.endsWith('/otp')) return new Response(JSON.stringify({ ok: true, filled: true, host: 'bank.example', digits: 6, fields: 1, kind: 'single', source: 'Messages', submitted: true, url: 'https://bank.example/home', title: 'Home' }));
        return new Response(JSON.stringify({ ok: true, url: 'https://bank.example/verify', title: 'Verify', otpCode: { fromMessages: true, host: 'bank.example' } }));
      },
    });
    try {
      const byId = (id: string) => DESKTOP_BROWSER_RUNTIMES.find((r) => r.id === id)!;
      const opened = await byId('desktop_browser_open').run({ url: 'https://bank.example/verify' }, { surface: 'mcp' }) as Record<string, unknown>;
      expect(opened.output).toBe('browser pane open · https://bank.example/verify «Verify»\nVerification code page (bank.example): call desktop_browser_fill_otp (submit: true). The app fills the code texted to the person from Messages; you never see it. Do not ask for the code in chat.');
      const out = await byId('desktop_browser_fill_otp').run({ submit: true }, { surface: 'mcp' }) as Record<string, unknown>;
      expect(seen[1]).toBe('http://127.0.0.1:45178/v1/browser/otp {"submit":true}');
      expect(out.output).toBe('filled the verification code (6 digits · from Messages) for bank.example and submitted the form · https://bank.example/home «Home»');
    } finally {
      setDesktopBrowserDeps(null);
    }
  });
});
