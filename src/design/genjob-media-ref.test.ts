import { test, expect } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignBoard, DESIGN_DEVICE_SPECS } from './design-model.js';
import { createDesignStore } from './design-store.js';
import { listGeneratedMedia, recordGeneratedMedia } from './genjob-media-ref.js';

test('keeps one private reference and never copies image bytes', () => {
  const root = mkdtempSync(join(tmpdir(), 'design-ref-'));
  try {
    execFileSync('git', ['init', '-q', root]);
    const store = createDesignStore({ projectRoot: root });
    store.saveBoard(createDesignBoard({ id: 'board', projectId: 'project', title: 'Board', frames: [{ id: 'frame', title: 'Frame', stepId: null, device: 'desktop', width: DESIGN_DEVICE_SPECS.desktop.width, height: DESIGN_DEVICE_SPECS.desktop.height, layers: [] }] }));
    const row = { boardId: 'board', frameId: 'frame', mediaRef: 'media:one', provider: 'synthetic' };
    writeFileSync(join(root, '.elanous/design/.gitignore'), '*\n!generated/\n!generated/**\n');
    expect(recordGeneratedMedia(root, row)).toBe('added');
    expect(recordGeneratedMedia(root, row)).toBe('already');
    expect(listGeneratedMedia(root, 'board')).toEqual([row]);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' })).toBe('');
    expect(readFileSync(join(root, '.elanous/design/.gitignore'), 'utf8')).toBe('*\n!generated/\n!generated/**\n*\n');
    expect(() => recordGeneratedMedia(root, { ...row, frameId: 'missing' })).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
