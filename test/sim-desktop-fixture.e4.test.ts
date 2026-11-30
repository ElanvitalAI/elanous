import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { SimDesktopFixture } from './fixtures/sim-desktop-fixture';

describe('isolated synthetic desktop world', () => {
  test('literal styled grid, wide Korean, alternate screen and reconnect replay', async () => {
    const world = new SimDesktopFixture();
    world.emitBytes('\x1b[1;31mA\x1b[0m한글');
    const first = await world.connect();
    const line = first.terminal.buffer.active.getLine(0)!;
    expect([0, 1, 2, 3, 4].map(i => {
      const c = line.getCell(i)!;
      return [c.getChars(), c.getWidth(), !!c.isBold(), c.getFgColorMode(), c.getFgColor()];
    })).toEqual([
      ['A', 1, true, 16777216, 1],
      ['한', 2, false, 0, -1],
      ['', 0, false, 0, -1],
      ['글', 2, false, 0, -1],
      ['', 0, false, 0, -1],
    ]);
    world.emitBytes('\x1b[?1049h\x1b[HALT');
    await world.sync(first);
    expect(first.terminal.buffer.active.type).toBe('alternate');
    expect(first.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe('ALT');
    const reconnected = await world.connect();
    expect(reconnected.terminal.buffer.active.type).toBe('alternate');
    expect(reconnected.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe('ALT');
    world.emitBytes('\x1b[?1049l!');
    await world.sync(first); await world.sync(reconnected); await world.sync(reconnected);
    expect(first.terminal.buffer.active.type).toBe('normal');
    expect(first.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe('A한글!');
    expect(reconnected.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe('A한글!');
    first.dispose(); reconnected.dispose();
  });

  test('literal approval events and isolated home/config do not leak across worlds', () => {
    const a = new SimDesktopFixture(); const b = new SimDesktopFixture();
    expect(a.home).not.toBe(b.home);
    expect(a.config).not.toBe(b.config);
    expect(a.env).toEqual({ HOME: a.home, XDG_CONFIG_HOME: a.config, ELANOUS_CONFIG_DIR: a.config });
    expect(a.home).not.toBe(process.env.HOME);
    a.approval('approval-1', 'echo safe'); a.approve('approval-1');
    expect(a.readEvents()).toEqual([
      { type: 'approval.requested', id: 'approval-1', command: 'echo safe' },
      { type: 'approval.approved', id: 'approval-1' },
    ]);
    expect(() => a.approve('approval-1')).toThrow('invalid approval');
    expect(() => b.approve('approval-1')).toThrow('invalid approval');
    expect(b.readEvents()).toEqual([]);
    expect(readdirSync(a.home)).toEqual([]);
    expect(readdirSync(a.config)).toEqual(['events.json']);
    expect(existsSync(join(a.root, 'seat-state'))).toBe(false);
  });
});
