import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignBoard } from './design-model.js';
import { createDesignStore } from './design-store.js';
import { copyDesignProject, nextProjectCopyName } from './project-copy.js';
import { setElanousConfigDir, resetElanousConfigDir } from '../elanous-config-dir.js';

test('names skip existing entries without overwriting', () => {
  expect(nextProjectCopyName('B', ['B', 'B (2)'])).toBe('B (3)');
  expect(() => nextProjectCopyName('../B', [])).toThrow();
});

test('copies both boards and system with new identity and no shared state', () => {
  const root = mkdtempSync(join(tmpdir(), 'project-copy-'));
  setElanousConfigDir(join(root, 'config'));
  try {
    const a = join(root, 'A'); mkdirSync(join(a, 'design/system'), { recursive: true });
    writeFileSync(join(a, 'design/system/tokens.css'), ':root { --ink: red; }');
    const store = createDesignStore({ projectRoot: a });
    for (const id of ['one', 'two']) store.saveBoard(createDesignBoard({ id, projectId: 'source', title: id, themeTokens: { '--ink': 'red' } }));
    const before = readFileSync(store.boardPath('one'), 'utf8');
    mkdirSync(join(root, 'B')); writeFileSync(join(root, 'B/keep'), 'keep');
    const b = copyDesignProject(a, root, 'B');
    expect(b.projectRoot).toBe(join(root, 'B (2)'));
    expect(readFileSync(join(root, 'B/keep'), 'utf8')).toBe('keep');
    expect(readFileSync(join(b.projectRoot, '.elanous/design/system/tokens.css'), 'utf8')).toBe(':root { --ink: red; }');
    const copied = createDesignStore({ projectRoot: b.projectRoot });
    expect(copied.listBoards().map(x => x.id).sort()).toEqual(['one', 'two']);
    expect(copied.loadBoard('one')?.projectId).toBe(b.projectId);
    copied.saveBoard({ ...copied.loadBoard('one')!, title: 'changed' });
    expect(readFileSync(store.boardPath('one'), 'utf8')).toBe(before);
  } finally { resetElanousConfigDir(); rmSync(root, { recursive: true, force: true }); }
});
