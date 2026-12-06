import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElsCore } from './core.js';
import { emptyJournal } from './space.js';
import { createOverlayRegistry } from './overlay-registry.js';
import { paintOrder } from './overlay-stack.js';
import { operatePopupTerminal, type PopupTerminalRequest } from './popup-terminal.js';
import { popupBrowserInput } from './popup-owner-client.js';
import { POPUP_WS } from './popup-workspace.js';
import type { AllowRule } from './control.js';

test('popup scene: agent prepares text, owner presses Enter, and mobile takes over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'els-popup-'));
  const writes: string[] = [];
  let pending = '';
  let screen = '$ ';
  let killed = false;
  const core = createElsCore({
    load: emptyJournal,
    save() {},
    spawn: () => ({
      id: 'popup-test-pty', isAlive: () => !killed, bracketedPasteEnabled: () => true,
      renderScreen: async () => screen, onExit() {}, kill() { killed = true; },
      write(bytes) {
        writes.push(bytes);
        if (bytes.startsWith('\x05\x15')) pending = '';
        pending += bytes.replace('\x05\x15', '').replaceAll('\x1b[200~', '').replaceAll('\x1b[201~', '');
        if (pending.endsWith('\r')) {
          screen += pending.trimEnd() + '\n' + pending.trimEnd().replace(/^echo /, '') + '\n$ ';
          pending = '';
        }
      },
    }),
  });
  try {
    const overlay = createOverlayRegistry({ dir, context: () => ({}) });
    const made = core.newPane({ ws: POPUP_WS, cwd: dir, command: ['sh'] });
    expect(made.exitCode).toBe(0);
    const { address, pane } = JSON.parse(made.message) as { address: string; pane: string };
    expect(overlay.apply({ action: 'open', kind: 'term', props: { pane } }).exitCode).toBe(0);
    expect(paintOrder(overlay.stack(), { cols: 60, rows: 29 }, undefined)[0]?.box).toMatchObject({ x: 0, w: 60 });
    let rules: AllowRule[] = [];
    const call = (input: PopupTerminalRequest, owner = false, native = false) => operatePopupTerminal(core, input, {
      host: 'test-host', stateDir: dir, principal: { id: 'els-pane:agent', kind: 'eln' }, owner,
      rules: () => rules,
      ...(native ? { native: {
        classify: (text: string) => ({ dangerous: text.startsWith('rm '), reason: 'destructive command' }),
        ask: async () => false,
      } } : {}),
      hide: target => {
        for (const layer of overlay.stack().layers) {
          if ((layer.props as { pane?: string }).pane === target) overlay.apply({ action: 'close', id: layer.id });
        }
      },
    });
    const send = { op: 'popup-terminal', action: 'send', pane: `test-host:${address}`, text: 'echo desktop' } as const;
    expect((await call({ ...send, enter: true })).exitCode).toBe(1);
    expect((await core.machineInput(pane, '\r')).exitCode).toBe(1);
    expect((await core.inputLine(pane, 'echo bypass', 'agent')).exitCode).toBe(1);
    expect((await core.sendVerified(pane, 'echo bypass')).exitCode).toBe(1);
    expect((await call({ ...send, enter: false, text: 'echo refuse\r' })).exitCode).toBe(2);
    const keys = { op: 'popup-terminal', action: 'keys', pane } as const;
    expect((await call({ ...keys, keys: ['left', 'enter'] })).exitCode).toBe(1);
    expect(writes).toEqual([]);
    expect((await call({ ...keys, keys: ['ctrl+u', 'esc', 'left'] })).exitCode).toBe(0);
    expect(writes.pop()).toBe('\x15\x1b\x1b[D');
    expect((await call({ ...send, text: 'rm -rf /', enter: true }, false, true)).exitCode).toBe(1);
    expect(writes).toEqual([]);
    expect((await call({ ...send, text: 'echo native', enter: true }, false, true)).exitCode).toBe(0);
    expect(writes.pop()).toBe('\x05\x15\x1b[200~echo native\x1b[201~\r');
    expect((await call({ ...send, enter: false })).exitCode).toBe(0);
    expect(writes).toEqual(['\x1b[200~echo desktop\x1b[201~']);
    expect(core.takePopupInput(pane, 'Desktop:viewer').exitCode).toBe(0);
    expect(core.personInput(pane, '\r').exitCode).toBe(0);
    const read = { op: 'popup-terminal', action: 'read', pane, lines: 2 } as const;
    expect((await call(read)).message).toBe('desktop\n$');

    const controller = crypto.randomUUID();
    const take = popupBrowserInput({ pane, controller, action: 'take' })!;
    const type = popupBrowserInput({ pane, controller, action: 'type', text: 'echo mobile', enter: true })!;
    expect((await call(take)).exitCode).toBe(1);
    expect((await call(type, true)).exitCode).toBe(1);
    expect((await call(take, true)).exitCode).toBe(0);
    expect(JSON.parse(core.list().message).panes[0].inputHolder).toBe('Mobile');
    expect((await call(type, true)).exitCode).toBe(0);
    expect((await call(read)).message).toBe('mobile\n$');
    expect(core.takePopupInput(pane, 'Desktop:viewer').exitCode).toBe(0);
    expect((await call(type, true)).exitCode).toBe(1);

    const workspace = core.workspaceOf(pane)!.id;
    rules = [{ principal: 'els-pane:agent', workspace, pane: '*', actions: ['input'] }];
    expect((await call({ ...send, enter: true })).exitCode).toBe(1);
    rules = [{ ...rules[0]!, pane }];
    expect((await call({ ...send, enter: true, text: 'echo granted' })).exitCode).toBe(0);
    expect((await call(read)).message).toBe('granted\n$');
    expect((await call({ op: 'popup-terminal', action: 'close', pane })).exitCode).toBe(0);
    expect(writes.join('')).not.toContain('⇢');
    expect(killed).toBe(true);
    expect(overlay.stack().layers).toEqual([]);
  } finally {
    core.stopAll();
    rmSync(dir, { recursive: true, force: true });
  }
});
