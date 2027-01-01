import { expect, test } from 'bun:test';
import { AGY_LAUNCHER_CHECK_FAILED_MESSAGE, AGY_LAUNCHER_CHECKING_MESSAGE, isAgyLauncherPending, parseDesktopTerminalLaunchers } from './desktop-terminal-launchers';
import { launcherStartLine, terminalLaunchers, unknownLauncherStatuses } from '../../apps/pwa/src/lib/terminal-pane-tree';
import { simWorldScenarios } from '../ux-sim/sim-world/desktop/fu-terminal-launchers-agy-slow';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types';
import { tmpdir } from 'node:os';

test('the policy parser names the broken field', () => {
  // 출처: #45793 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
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
  // 출처: #45793 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
  expect(bad({ panes: { ...ok.panes, max_panes: 0 } })).toThrow('desktop-terminal-launchers policy: panes.max_panes must be a positive whole number');
});

test('a slow agy answer stays pending without holding back other launcher start lines', () => {
  const policy = terminalLaunchers();
  const pending = unknownLauncherStatuses(policy);
  const agy = pending.find((launcher) => launcher.id === 'agy');
  expect(isAgyLauncherPending(agy)).toBe(true);
  expect(launcherStartLine(policy, 'codex', pending)).toBe('codex\r');
  expect(launcherStartLine(policy, 'shell', pending)).toBeNull();
  expect(AGY_LAUNCHER_CHECKING_MESSAGE).toBe('Checking Antigravity before opening the terminal…');
  expect(AGY_LAUNCHER_CHECK_FAILED_MESSAGE).toBe('Could not check Antigravity. Try again.');

  const answered = pending.map((launcher) => launcher.id === 'agy' ? { ...launcher, installed: true, resolvedPath: '/tmp/fake-agy' } : launcher);
  expect(isAgyLauncherPending(answered.find((launcher) => launcher.id === 'agy'))).toBe(false);
  expect(launcherStartLine(policy, 'agy', answered)).toBe("'/tmp/fake-agy'\r");
});

test('remembered agy terminal explains delayed and failed checks', async () => {
  const result = await simWorldScenarios[0]!.run({ seed: 1, universeRoot: tmpdir(), recorder: { event() {} } } as unknown as SimWorldScenarioContext);
  expect(result).toEqual({ ok: true });
});
