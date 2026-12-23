import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { termPtySelectionHref, termWorkbenchHref } from './pty-selection-url';

const PAGE_SRC = readFileSync(join(import.meta.dir, 'page.tsx'), 'utf8');

describe('termPtySelectionHref', () => {
  test('replaces only the PTY query value while preserving other query values and the fragment', () => {
    expect(termPtySelectionHref('https://example.test/app/term/?view=raw&pty=old#screen', 'tui:42'))
      .toBe('/app/term/?view=raw&pty=tui%3A42#screen');
  });

  test('does not create a replacement when the direct selection already matches the URL', () => {
    expect(termPtySelectionHref('https://example.test/app/term/?pty=tui%3A42#screen', 'tui:42')).toBeNull();
  });
});

describe('termWorkbenchHref', () => {
  test('keeps /term, the PTY, the project and the fragment while requesting terminal mode', () => {
    expect(termWorkbenchHref('https://example.test/term/?project=demo&pty=tui%3A42#screen'))
      .toBe('/term/?project=demo&pty=tui%3A42&mode=terminal#screen');
  });

  test('drops a new-chat request because /term opens the terminal space', () => {
    expect(termWorkbenchHref('https://example.test/term/?new-chat=1&mode=chat'))
      .toBe('/term/?mode=terminal');
  });
});

describe('/term page wiring', () => {
  test('mounts the CellShell Workbench instead of the legacy TerminalPanel', () => {
    expect(PAGE_SRC).toContain('<CellShell desktopSpaces');
    expect(PAGE_SRC).not.toContain('TerminalPanel');
  });

  test('replaces the address instead of pushing history', () => {
    expect(PAGE_SRC).toContain('window.history.replaceState(');
    expect(PAGE_SRC).not.toContain('router.push(');
  });
});
