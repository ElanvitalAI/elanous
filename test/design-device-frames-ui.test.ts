import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignBoard, type DesignDevice } from '../src/design/design-model.js';
import { createDesignStore, handleDesignBoardEvent } from '../src/design/design-store.js';

test('three device events preserve all tokens and unknown devices leave the board pinned', () => {
  const projectRoot = mkdtempSync(join(tmpdir(), 'design-devices-'));
  try {
    const store = createDesignStore({ projectRoot });
    store.saveBoard(createDesignBoard({
      id: 'board', projectId: 'project', title: 'Board', activeDevice: 'web', updatedAt: '2026-01-01T00:00:00.000Z',
      themeTokens: { '--surface': '#ffffff', '--accent': '#2563eb' },
      frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'web', width: 1440, height: 900, layers: [] }],
    }));
    let previous = [1440, 900];
    for (const [device, width, height] of [['mobile', 390, 844], ['desktop', 1280, 800], ['web', 1440, 900]] as const) {
      const current = handleDesignBoardEvent({ type: 'design.board.flow.requested', projectRoot, mutation: { kind: 'switch-device', boardId: 'board', device } }).board;
      expect(current.activeDevice).toBe(device);
      expect([current.frames[0]!.width, current.frames[0]!.height]).toEqual([width, height]);
      expect([width, height]).not.toEqual(previous);
      previous = [width, height];
      expect(current.themeTokens).toEqual({ '--surface': '#ffffff', '--accent': '#2563eb' });
      const hash = createHash('sha256').update(JSON.stringify(Object.entries(current.themeTokens).sort(([a], [b]) => a.localeCompare(b)))).digest('hex');
      expect(hash).toBe('91d4b7f2ea5513121ddf3a9ab5b605c83e1abf21ec9973c25e4d961b7720995d');
    }
    const before = readFileSync(store.boardPath('board'), 'utf8');
    expect(() => handleDesignBoardEvent({ type: 'design.board.flow.requested', projectRoot, mutation: { kind: 'switch-device', boardId: 'board', device: 'unknown' as DesignDevice } })).toThrow('unsupported design device: unknown');
    expect(readFileSync(store.boardPath('board'), 'utf8')).toBe(before);
  } finally { rmSync(projectRoot, { recursive: true, force: true }); }
});
