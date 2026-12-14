import { expect, test } from 'bun:test';
import { handleDesktopTerminalLaunchers, loadDesktopTerminalLaunchers } from './desktop-terminal-launchers-route';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { agyBinPolicy } from '../../acp/agy-bin-policy';
import { launcherStartLine } from '../../../apps/pwa/src/lib/terminal-pane-tree';
import { handleDesktopOverviewPane, loadDesktopOverviewPolicy } from './desktop-overview-route';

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
    const res = await handleDesktopTerminalLaunchers(new Request('http://localhost/v1/desktop/terminal-launchers'), {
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
    // 출처: #45793 — 이 PR 이 정한 값 그대로(착지 자동 수리 · NUMGUARD)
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
