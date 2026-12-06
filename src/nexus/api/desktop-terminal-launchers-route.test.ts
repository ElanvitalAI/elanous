import { expect, test } from 'bun:test';
import { handleDesktopTerminalLaunchers, handleDesktopTerminalStatus, loadDesktopTerminalLaunchers } from './desktop-terminal-launchers-route';
import { readFileSync } from 'node:fs';
import { parseDesktopTerminalLaunchers } from '../../maturity/desktop-terminal-launchers';

const req = (method = 'GET') => new Request('http://localhost/v1/desktop/terminal-launchers', { method });

test('answers each launcher of the repo policy with installed = found on the pane shell PATH (the shell always)', async () => {
  const asked: string[] = [];
  const res = await handleDesktopTerminalLaunchers(req(), {
    authorize: () => true,
    policy: () => loadDesktopTerminalLaunchers(),
    which: (command) => { asked.push(command); return command === 'codex' || command === 'eln' ? `/usr/local/bin/${command}` : null; },
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  const body = await res.json() as { launchers: Array<{ id: string; installed: boolean; install: string }> };
  expect(body.launchers.map((l) => [l.id, l.installed])).toEqual([['claude', false], ['codex', true], ['agy', false], ['eln', true], ['shell', true]]);
  expect(body.launchers.find((l) => l.id === 'agy')!.install).toBe('curl -fsSL https://antigravity.google/cli/install.sh | bash');
  expect(asked).toEqual(['claude', 'codex', 'agy', 'eln']);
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
  expect(parseDesktopTerminalLaunchers(ok).launchers).toEqual([{ id: 'shell', label: 'Shell', command: '', key: '5', install: '' }]);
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

test('the picker list is the desktop AGENT_CLI_PROFILES plus a shell, Claude Code first', () => {
  // apps/desktop is outside the daemon's type project: its profile list is read from the source text.
  const source = readFileSync(new URL('../../../apps/desktop/src/agent-terminals.ts', import.meta.url), 'utf8');
  const profiles = /AGENT_CLI_PROFILES = \[([^\]]*)\] as const/.exec(source)?.[1]?.match(/'([a-z]+)'/g)?.map((word) => word.slice(1, -1));
  expect(profiles).toEqual(['eln', 'agy', 'codex', 'claude']);
  const policy = loadDesktopTerminalLaunchers();
  const agents = policy.launchers.filter((l) => l.command !== '');
  expect(agents.map((l) => l.id).sort()).toEqual([...profiles!].sort());
  for (const agent of agents) expect(source).toContain(`command: '${agent.command}',`);
  expect(policy.launchers.map((l) => l.label)).toEqual(['Claude Code', 'Codex', 'Antigravity', 'Elanous', 'Shell']);
});

// DESKTOP-SPLIT-AGENT-PICK — §4b «미설치/미로그인은 회색 + Fix»: the picker learns signed in / out per launcher.
test('signed in per launcher: installed ones carry the detection answer, not-installed ones and unknowns carry null', async () => {
  const res = await handleDesktopTerminalLaunchers(req(), {
    authorize: () => true,
    policy: () => loadDesktopTerminalLaunchers(),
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
    which: (command) => `/bin/${command}`,
    signIn: async () => { throw new Error('claude auth status timed out'); },
  });
  expect(res.status).toBe(200);
  const body = await res.json() as { launchers: Array<{ signedIn: boolean | null }> };
  expect(body.launchers.every((l) => l.signedIn === null)).toBe(true);
});
