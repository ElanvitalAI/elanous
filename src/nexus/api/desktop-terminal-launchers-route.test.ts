import { expect, test } from 'bun:test';
import { handleDesktopTerminalLaunchers, handleDesktopTerminalStatus, loadDesktopTerminalLaunchers } from './desktop-terminal-launchers-route';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { agyBinPolicy } from '../../acp/agy-bin-policy';
import { launcherStartLine } from '../../../apps/pwa/src/lib/terminal-pane-tree';
import { handleDesktopOverviewPane, loadDesktopOverviewPolicy } from './desktop-overview-route';
import { parseDesktopTerminalLaunchers } from '../../maturity/desktop-terminal-launchers';

const missingAgy = { env: { PATH: '' }, checkExecutable: () => 'missing' as const };

const req = (method = 'GET') => new Request('http://localhost/v1/desktop/terminal-launchers', { method });

test('answers each launcher of the repo policy with installed = found on the pane shell PATH (the shell always)', async () => {
  const policy = loadDesktopTerminalLaunchers();
  const asked: string[] = [];
  const res = await handleDesktopTerminalLaunchers(req(), {
    authorize: () => true,
    policy: () => policy,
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

test('refuses an unauthorized caller and anything but GET; a broken policy says so', async () => {
  const deps = { policy: () => loadDesktopTerminalLaunchers(), which: () => null };
  expect((await handleDesktopTerminalLaunchers(req(), { ...deps, authorize: () => false })).status).toBe(401);
  expect((await handleDesktopTerminalLaunchers(req('POST'), { ...deps, authorize: () => true })).status).toBe(405);
  const broken = await handleDesktopTerminalLaunchers(req(), { authorize: () => true, which: () => null, policy: () => { throw new Error('desktop-terminal-launchers policy: version must be 1'); } });
  expect(broken.status).toBe(500);
  expect(await broken.json()).toEqual({ error: 'policy-unreadable', reason: 'desktop-terminal-launchers policy: version must be 1' });
});

test('the policy parser names the broken field', () => {
  const ok = { version: 1, launchers: [{ id: 'shell', label: 'Shell', command: '', key: '5' }], panes: { min_pane_px: 1, divider_px: 1, max_panes: 2, storage_key: 'k', running_seconds: 10 }, sign_in: { cache_seconds: 60 } };
  // DESKTOP-AGENT-DROPDOWN: a launcher without an icon draws the terminal icon; an unknown icon name is refused.
  expect(parseDesktopTerminalLaunchers(ok).launchers).toEqual([{ id: 'shell', label: 'Shell', command: '', key: '5', install: '', icon: 'terminal' }]);
  expect(() => parseDesktopTerminalLaunchers({ ...ok, launchers: [{ ...ok.launchers[0], icon: 'skull' }] }))
    .toThrow('desktop-terminal-launchers policy: launchers[0].icon must be one of sparkles · code · rocket · infinity · terminal');
  const bad = (patch: Record<string, unknown>) => () => parseDesktopTerminalLaunchers({ ...ok, ...patch });
  expect(bad({ version: 2 })).toThrow('desktop-terminal-launchers policy: version must be 1');
  expect(bad({ launchers: [{ id: 'x', label: 'X', command: 'rm -rf /', key: '1', install: 'no' }, ok.launchers[0]] }))
    .toThrow('desktop-terminal-launchers policy: launchers[0].command must be one program name (letters, digits, . _ -)');
  expect(bad({ launchers: [{ id: 'x', label: 'X', command: 'x', key: '1' }, ok.launchers[0]] }))
    .toThrow('desktop-terminal-launchers policy: launchers[0].install must say how to install the command');
  expect(bad({ launchers: [{ id: 'x', label: 'X', command: 'x', key: '5', install: 'get x' }, ok.launchers[0]] }))
    .toThrow('desktop-terminal-launchers policy: launchers repeats the key «5»');
  expect(bad({ launchers: [{ id: 'x', label: 'X', command: 'x', key: '1', install: 'get x' }] }))
    .toThrow("desktop-terminal-launchers policy: launchers must include a plain shell (command: '')");
  expect(bad({ panes: { ...ok.panes, max_panes: 0 } })).toThrow('desktop-terminal-launchers policy: panes.max_panes must be a positive whole number');
});

test('terminal status lists only desktop pane shells (split-…), once each, with alive and last output', async () => {
  const list = () => [
    { terminalId: 'split-a', isAlive: true, lastOutputAt: 1000 },
    { terminalId: 'term-tab-1', isAlive: true, lastOutputAt: 2000 },
    { terminalId: 'split-b', isAlive: false, lastOutputAt: 500 },
    { terminalId: 'split-a', isAlive: true, lastOutputAt: 900 },
  ];
  const res = await handleDesktopTerminalStatus(new Request('http://localhost/v1/desktop/terminal-status'), { authorize: () => true, list });
  expect(await res.json()).toEqual({ terminals: [
    { terminalId: 'split-a', alive: true, lastOutputAt: 1000 },
    { terminalId: 'split-b', alive: false, lastOutputAt: 500 },
  ] });
  expect((await handleDesktopTerminalStatus(new Request('http://localhost/x'), { authorize: () => false, list })).status).toBe(401);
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


test('picker and Overview skip the held first PATH copy and use the next executable', async () => {
  await exerciseAgyLaunchers(true);
}, agyBinPolicy().timeoutMs * 3);

test('picker and Overview show the same single remediation line when every copy is held', async () => {
  await exerciseAgyLaunchers(false);
}, agyBinPolicy().timeoutMs * 3);

async function exerciseAgyLaunchers(hasWorkingCopy: boolean): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'desktop-agy-'));
  try {
    const heldDir = join(folder, 'held');
    const goodDir = join(folder, "vendor's bin");
    mkdirSync(heldDir);
    mkdirSync(goodDir);
    const held = join(heldDir, 'agy');
    const good = join(goodDir, 'agy');
    writeFileSync(held, '#!/bin/sh\nexec /bin/sleep 60\n', { mode: 0o755 });
    if (hasWorkingCopy) writeFileSync(good, '#!/bin/sh\nprintf "agy ran\\n"\n', { mode: 0o755 });
    const agyOptions = {
      env: { HOME: folder, PATH: [heldDir, goodDir].join(delimiter) },
      checkExecutable: (path: string) => path === held || (path === good && hasWorkingCopy) ? 'executable' as const : 'missing' as const,
    };
    const authorize = () => true;
    const policy = loadDesktopTerminalLaunchers();
    const res = await handleDesktopTerminalLaunchers(req(), {
      authorize, policy: () => policy, which: () => held, agyOptions,
    });
    const { launchers } = await res.json();
    const agy = launchers.find((entry: { id: string }) => entry.id === 'agy');
    const splitLine = launcherStartLine(policy, 'agy', launchers);
    const commands: string[] = [];
    const opened = await handleDesktopOverviewPane(new Request('http://localhost/v1/desktop/overview/pane', {
      method: 'POST', body: JSON.stringify({ launcher: 'agy' }),
    }), {
      authorize, policy: loadDesktopOverviewPolicy, projectFolder: async () => null, defaultFolder: () => folder,
      agyOptions, spawnPane: async ({ command }) => { commands.push(command); return 'split-agy-test'; },
    });
    const openedBody = await opened.json();
    expect({ status: opened.status, body: openedBody }).toMatchObject({ status: 200, body: { resolvedPath: hasWorkingCopy ? good : null } });
    expect(commands).toHaveLength(1);
    const run = (line: string) => Bun.spawnSync(['/bin/sh', '-c', line], { env: agyOptions.env, timeout: 1000 });
    const overview = run(commands[0]!);
    expect(overview.exitCode).toBe(0);
    if (hasWorkingCopy) {
      expect(agy).toMatchObject({ installed: true, resolvedPath: good });
      expect(splitLine).toBe(commands[0] + '\r');
      expect(overview.stdout.toString()).toBe('agy ran\n');
    } else {
      const message = 'agy is blocked by macOS Gatekeeper — open it once from Finder';
      expect(agy).toMatchObject({ installed: false, resolvedPath: null, blockedReason: message });
      expect(splitLine).toBeNull();
      expect(overview.stdout.toString()).toBe(message + '\n');
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
