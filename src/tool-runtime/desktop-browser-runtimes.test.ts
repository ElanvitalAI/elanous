// DESKTOP-BROWSER-AGENT-TOOLS — daemon tools against the desktop bridge (fake fetch + a temp home). Literals (rule 11).
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startBrowserBridge, type StartedBridge } from '../../apps/desktop/src/browser-bridge.js';
import { findNativeTool } from '../native-tool-catalog.js';
import {
  DESKTOP_BROWSER_RUNTIMES,
  desktopBrowserDiscoveryDir,
  isDesktopBridgePidAlive,
  resolveDesktopBrowserHome,
  setDesktopBrowserDeps,
} from './desktop-browser-runtimes.js';

const homes: string[] = [];
const bridges: StartedBridge[] = [];
afterEach(() => {
  setDesktopBrowserDeps(null);
  for (const b of bridges.splice(0)) b.stop();
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function home(withBridge: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'eln-dbr-'));
  homes.push(dir);
  if (withBridge) {
    mkdirSync(join(dir, '.elanous', 'desktop'), { recursive: true });
    writeFileSync(join(dir, '.elanous', 'desktop', 'browser-bridge.json'), JSON.stringify({ port: 45123, token: 'tok-xyz', pid: process.pid }));
  }
  return dir;
}

const rt = (name: string) => {
  const found = DESKTOP_BROWSER_RUNTIMES.find((r) => r.id === name);
  if (!found) throw new Error(`missing ${name}`);
  return found;
};

describe('desktop_browser_* tools', () => {
  test('OAuth agent result exposes only status, including on bridge errors', async () => {
    const dir = home(true);
    for (const ok of [true, false]) {
      setDesktopBrowserDeps({ home: () => dir, fetchImpl: async () => Response.json({
        ok, kind: ok ? 'callback' : 'error', url: '?code=private-code', error: 'private-code',
      }) });
      const result = await rt('desktop_browser_oauth').run({}, { surface: 'mcp' });
      expect(result).toMatchObject({ ok, kind: ok ? 'callback' : 'human' });
      expect(JSON.stringify(result)).not.toContain('private-code');
    }
  });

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

  test('desktop browser tools, each with an MCP catalog row', () => {
    expect(DESKTOP_BROWSER_RUNTIMES.map((r) => r.id)).toEqual([
      'desktop_browser_open', 'desktop_browser_state', 'desktop_browser_snapshot', 'desktop_browser_screenshot', 'desktop_browser_print_pdf',
      'desktop_browser_credential_recipe',
      'desktop_browser_recipe',
      'desktop_browser_click', 'desktop_browser_press_key', 'desktop_browser_hover', 'desktop_browser_select_option', 'desktop_browser_wait', 'desktop_browser_type', 'desktop_browser_scroll', 'desktop_browser_evaluate', 'desktop_browser_pick',
      'desktop_browser_handoff', 'desktop_browser_takeover', 'desktop_browser_fill_credential', 'desktop_browser_capture_secret',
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

describe('WIN-NATIVE-BROWSER · win32 bridge discovery seam', () => {
  test('resolves Windows USERPROFILE ahead of Git Bash HOME and builds backslash discovery paths', () => {
    expect(resolveDesktopBrowserHome('win32', {
      NODE_ENV: 'test',
      USERPROFILE: 'C:\\Users\\홍길동',
      HOME: '/c/Users/홍길동',
    }, () => '/fallback')).toBe('C:\\Users\\홍길동');
    expect(resolveDesktopBrowserHome('win32', {
      NODE_ENV: 'test',
      HOMEDRIVE: 'D:',
      HOMEPATH: '\\Users\\김영희',
    }, () => '/fallback')).toBe('D:\\Users\\김영희');
    expect(resolveDesktopBrowserHome('win32', {
      NODE_ENV: 'test',
      HOME: 'C:\\Temp\\probe-home',
    }, () => '/fallback')).toBe('C:\\Temp\\probe-home');
    expect(resolveDesktopBrowserHome('darwin', {
      NODE_ENV: 'test',
      USERPROFILE: 'C:\\Users\\홍길동',
    }, () => '/Users/local')).toBe('/Users/local');
    expect(desktopBrowserDiscoveryDir('C:\\Users\\홍길동', 'win32')).toBe('C:\\Users\\홍길동\\.elanous\\desktop');
  });

  test('treats only ESRCH and EINVAL as dead and keeps candidate on EPERM, EACCES, EIO, unknown, or missing code', () => {
    expect(isDesktopBridgePidAlive(0)).toBe(false);
    expect(isDesktopBridgePidAlive(-5)).toBe(false);
    expect(isDesktopBridgePidAlive(12.5)).toBe(false);
    expect(isDesktopBridgePidAlive(4242, () => undefined)).toBe(true);

    const cases: Array<{ label: string; err: unknown; alive: boolean }> = [
      { label: 'ESRCH', err: Object.assign(new Error('ESRCH'), { code: 'ESRCH' }), alive: false },
      { label: 'EINVAL', err: Object.assign(new Error('EINVAL'), { code: 'EINVAL' }), alive: false },
      { label: 'EPERM', err: Object.assign(new Error('EPERM'), { code: 'EPERM' }), alive: true },
      { label: 'EACCES', err: Object.assign(new Error('EACCES'), { code: 'EACCES' }), alive: true },
      { label: 'EIO', err: Object.assign(new Error('EIO'), { code: 'EIO' }), alive: true },
      { label: 'EUNKNOWN', err: Object.assign(new Error('EUNKNOWN'), { code: 'EUNKNOWN' }), alive: true },
      { label: 'missing-code', err: new Error('no errno code'), alive: true },
    ];
    for (const c of cases) {
      expect(
        isDesktopBridgePidAlive(4242, () => { throw c.err; }),
        `code=${c.label}`,
      ).toBe(c.alive);
    }
  });

  test('pairs real startBrowserBridge with daemon runtime over 127.0.0.1 through a Korean win32 seam', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eln-win-bridge-'));
    homes.push(dir);
    const localHome = join(dir, 'Users', '홍길동');
    const winHome = 'C:\\Users\\홍길동';
    const bridge = await startBrowserBridge({
      home: localHome,
      file: 'browser-bridge.json',
      maxBodyBytes: 65536,
      handler: async (action, args) => {
        if (action === 'state') {
          return { open: true, agentTab: true, url: 'https://example.test/win', title: 'Windows Native' };
        }
        if (action === 'snapshot') {
          expect(args.selector).toBe('main');
          return { snapshot: 'heading "Windows Native"\n  button "Continue"', truncated: false, url: 'https://example.test/win', title: 'Windows Native' };
        }
        throw new Error(`unexpected action ${action}`);
      },
    });
    bridges.push(bridge);

    const localDesktopDir = join(localHome, '.elanous', 'desktop');
    const deadPid = 444444;
    writeFileSync(join(localDesktopDir, 'browser-bridge-444444-dead.json'), JSON.stringify({ port: 45199, token: 'dead-token', pid: deadPid }));

    const observedDirs: string[] = [];
    const observedFiles: string[] = [];
    const mountWinPath = (winPath: string) => {
      const prefix = `${winHome}\\`;
      if (!winPath.startsWith(prefix)) throw new Error(`unexpected win32 path: ${winPath}`);
      return join(localHome, ...winPath.slice(prefix.length).split('\\'));
    };
    setDesktopBrowserDeps({
      platform: 'win32',
      env: { NODE_ENV: 'test', USERPROFILE: winHome, HOME: '/c/Users/ignored' },
      isPidAlive: (pid) => isDesktopBridgePidAlive(pid, (target) => {
        if (target === deadPid) throw Object.assign(new Error('kill EINVAL'), { code: 'EINVAL' });
        process.kill(target, 0);
      }),
      readDir: (d) => {
        observedDirs.push(d);
        return readdirSync(mountWinPath(d));
      },
      readText: (p) => {
        observedFiles.push(p);
        return readFileSync(mountWinPath(p), 'utf8');
      },
    });

    const state = await rt('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
    expect(state.ok).toBe(true);
    expect(state.output).toBe('browser pane open · https://example.test/win «Windows Native»');
    expect(observedDirs[0]).toBe('C:\\Users\\홍길동\\.elanous\\desktop');
    expect(observedFiles.some((p) => p.startsWith('C:\\Users\\홍길동\\.elanous\\desktop\\browser-bridge-'))).toBe(true);
    expect(JSON.stringify(state)).not.toContain(bridge.discovery.token);

    const snap = await rt('desktop_browser_snapshot').run({ selector: 'main' }, { surface: 'mcp' }) as Record<string, unknown>;
    expect(snap.ok).toBe(true);
    expect(JSON.parse(String(snap.output))).toMatchObject({ trust: 'untrusted', data: { snapshot: 'heading "Windows Native"\n  button "Continue"', url: 'https://example.test/win' } });

    bridge.stop();
    bridges.splice(0);
    expect(readdirSync(localDesktopDir)).toEqual(['browser-bridge-444444-dead.json']);
    const afterStop = await rt('desktop_browser_state').run({}, { surface: 'mcp' }) as Record<string, unknown>;
    expect(afterStop.ok).toBe(false);
    expect(afterStop.code).toBe('desktop-not-running');
    expect(afterStop.output).toBe('The Elanous desktop app is not running (or its browser bridge is not up). Ask the person to open the Elanous desktop app, then retry.');
  });

  test('live discovery-file fixtures do not use literal POSIX init pid', () => {
    const source = readFileSync(join(import.meta.dir, 'desktop-browser-runtimes.test.ts'), 'utf8');
    const liveFixtureLines = source
      .split(/\r?\n/)
      .filter((line) => line.trimStart().startsWith('writeFileSync(') && line.includes('browser-bridge') && !line.includes('dead'));
    expect(liveFixtureLines.length).toBeGreaterThan(0);
    expect(liveFixtureLines.filter((line) => /["']?pid["']?\s*:\s*1\b/.test(line))).toEqual([]);
  });
});


test('recipe tool exposes replay facts and propagates a stopped replay as a failure', async () => {
  let outcome = 'done';
  const replay = { runId: 'recipe-test', revision: 2, modelCalls: 0 };
  const dir = home(true);
  setDesktopBrowserDeps({ home: () => dir, fetchImpl: (async (url: string | URL | Request) => {
    expect(new URL(String(url)).pathname).toBe('/v1/browser/recipe');
    return new Response(JSON.stringify({ ok: true, outcome, replay }), { status: 200 });
  }) as typeof fetch });
  const result = await rt('desktop_browser_recipe').run({ recipe: '{}', runId: replay.runId }, { surface: 'mcp' }) as Record<string, unknown>;
  expect(result).toMatchObject({ ok: true, replay });
  outcome = 'needs-human';
  expect(await rt('desktop_browser_recipe').run({ recipe: '{}', runId: replay.runId }, { surface: 'mcp' })).toMatchObject({ ok: false });
});
