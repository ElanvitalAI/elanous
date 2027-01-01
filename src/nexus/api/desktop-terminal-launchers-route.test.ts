import { expect, test } from 'bun:test';
import { handleDesktopTerminalLaunchers, ownElanous, loadDesktopTerminalLaunchers } from './desktop-terminal-launchers-route';
import { terminalLaunchers } from '../../../apps/pwa/src/lib/terminal-pane-tree';

const missingAgy = { env: { PATH: '' }, checkExecutable: () => 'missing' as const };

const req = (method = 'GET') => new Request('http://localhost/v1/desktop/terminal-launchers', { method });

test('daemon and PWA load the shipped pane and sign-in settings from the split policy', () => {
  const settings = {
    panes: {
      minPanePx: 120, // Source: #45759 shipped pane policy.
      dividerPx: 4,
      maxPanes: 4, // Source: #45759 shipped pane policy.
      storageKey: 'elanous.desktop.termPanes',
      runningMs: 10_000,
    },
    signIn: { cacheMs: 60_000 },
  };
  expect(loadDesktopTerminalLaunchers()).toMatchObject(settings);
  expect(terminalLaunchers()).toMatchObject(settings);
});

test('answers each launcher of the repo policy with installed = found on the pane shell PATH (the shell always)', async () => {
  const policy = loadDesktopTerminalLaunchers();
  const asked: string[] = [];
  const res = await handleDesktopTerminalLaunchers(req(), {
    authorize: () => true,
    policy: () => policy,
    platform: 'linux',
    agyOptions: missingAgy,
    which: (command) => { asked.push(command); return command === 'codex' || command === 'eln' ? `/usr/local/bin/${command}` : null; },
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  const body = await res.json() as { launchers: Array<{ id: string; installed: boolean; install: string }> };
  expect(body.launchers).toMatchObject([...policy.launchers]);
  expect(body.launchers.map((l) => [l.id, l.installed])).toEqual([['claude', false], ['codex', true], ['agy', false], ['eln', true], ['shell', true]]);
  expect(body.launchers.find((l) => l.id === 'agy')!.install).toBe('curl -fsSL https://antigravity.google/cli/install.sh | bash');
  expect(asked).toEqual(['claude', 'codex', 'eln']);
});

test('the elanous beside the service is given by its full path, and only from an installation', async () => {
  const root = '/home/me/.local/share/elanous/versions/9/node_modules/elanous';
  expect(ownElanous(root, 'darwin', (path) => path === '/home/me/.local/share/elanous/bin/elanous')).toBe('/home/me/.local/share/elanous/bin/elanous');
  expect(ownElanous(root, 'darwin', () => false)).toBeNull();
  expect(ownElanous(root, 'win32', () => true)).toBeNull();
  expect(ownElanous('/work/elanous-checkout', 'linux', () => true)).toBeNull();
  const res = await handleDesktopTerminalLaunchers(req(), { authorize: () => true, policy: () => loadDesktopTerminalLaunchers(), agyOptions: missingAgy, which: () => null, elanous: () => '/x/bin/elanous' });
  const { launchers } = await res.json() as { launchers: Array<{ id: string; installed: boolean; resolvedPath?: string | null }> };
  expect(launchers.find((one) => one.id === 'eln')).toMatchObject({ installed: false, resolvedPath: '/x/bin/elanous' });
});

test('refuses an unauthorized caller and anything but GET; a broken policy says so', async () => {
  const deps = { policy: () => loadDesktopTerminalLaunchers(), which: () => null };
  expect((await handleDesktopTerminalLaunchers(req(), { ...deps, authorize: () => false })).status).toBe(401);
  expect((await handleDesktopTerminalLaunchers(req('POST'), { ...deps, authorize: () => true })).status).toBe(405);
  const broken = await handleDesktopTerminalLaunchers(req(), { authorize: () => true, which: () => null, policy: () => { throw new Error('desktop-terminal-launchers policy: version must be 1'); } });
  expect(broken.status).toBe(500);
  expect(await broken.json()).toEqual({ error: 'policy-unreadable', reason: 'desktop-terminal-launchers policy: version must be 1' });
});

// DESKTOP-SPLIT-AGENT-PICK — §4b «미설치/미로그인은 회색 + Fix»: the picker learns signed in / out per launcher.
test('signed in per launcher: installed ones carry the detection answer, not-installed ones and unknowns carry null', async () => {
  const res = await handleDesktopTerminalLaunchers(req(), {
    authorize: () => true,
    policy: () => loadDesktopTerminalLaunchers(),
    agyOptions: missingAgy,
    which: (command) => (command === 'agy' ? null : `/bin/${command}`),
    signIn: async () => ({ claude: false, codex: true, agy: true }),
  });
  const body = await res.json() as { launchers: Array<{ id: string; installed: boolean; signedIn: boolean | null }> };
  expect(body.launchers.map((l) => [l.id, l.installed, l.signedIn])).toEqual([
    ['claude', true, false], ['codex', true, true], ['agy', false, null], ['eln', true, null], ['shell', true, null],
  ]);
});

test('a failing sign-in detection never fails the picker: every launcher answers «not known»', async () => {
  const res = await handleDesktopTerminalLaunchers(req(), {
    authorize: () => true,
    policy: () => loadDesktopTerminalLaunchers(),
    agyOptions: missingAgy,
    which: (command) => `/bin/${command}`,
    signIn: async () => { throw new Error('claude auth status timed out'); },
  });
  expect(res.status).toBe(200);
  const body = await res.json() as { launchers: Array<{ signedIn: boolean | null }> };
  expect(body.launchers.every((l) => l.signedIn === null)).toBe(true);
});

test('on Windows the install lines are PowerShell ones; elsewhere they stay as they were', async () => {
  const lines = async (platform: NodeJS.Platform) => {
    const res = await handleDesktopTerminalLaunchers(req(), {
      authorize: () => true, policy: () => loadDesktopTerminalLaunchers(), agyOptions: missingAgy, which: () => null, platform });
    const body = await res.json() as { launchers: Array<{ id: string; install: string }> };
    return Object.fromEntries(body.launchers.map((l) => [l.id, l.install]));
  };
  const windows = await lines('win32');
  expect(windows.claude).toBe('irm https://claude.ai/install.ps1 | iex');
  expect(windows.agy).toBe('irm https://antigravity.google/cli/install.ps1 | iex');
  expect(windows.eln).toBe('irm https://github.com/ElanvitalAI/elanous/releases/latest/download/install.ps1 | iex');
  expect(windows.codex).toBe('npm install -g @openai/codex');
  expect(Object.values(windows).filter((line) => /curl|bash/.test(line))).toEqual([]);
  expect((await lines('linux')).claude).toBe('curl -fsSL https://claude.ai/install.sh | bash');
});
