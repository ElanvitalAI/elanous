import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { renderPwa } from '../desktop/overview-render.js';

const PWA_SRC = new URL('../../../../apps/pwa/src/', import.meta.url).pathname;
const LEGACY = ['TerminalPanel', 'PtyWall', 'SplitPanes'] as const;
const LEGACY_DIR = 'components/terminal/';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** Production modules outside the legacy trio that still import one of its files. */
export function legacyTerminalImporters(root: string = PWA_SRC): string[] {
  const legacyFiles = new Set(LEGACY.map((name) => `${LEGACY_DIR}${name}.tsx`));
  const pattern = new RegExp(`(?:from\\s+|import\\()['"][^'"]*/(?:${LEGACY.join('|')})['"]`);
  return sourceFiles(root)
    .map((file) => relative(root, file))
    .filter((file) => !legacyFiles.has(file) && pattern.test(readFileSync(join(root, file), 'utf8')));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-LEGACY-TERM-PANEL-MERGE',
  title: '/term mounts the Workbench terminal space with one split system',
  async run({ recorder }) {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
    Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, get: () => window.HTMLElement });
    try {
      const page = await renderPwa('../../../../apps/pwa/src/app/term/page.tsx', 'default', () => [], {}, { url: 'http://device/app/term/?project=demo&pty=sim-target', sessionId: 'sim-conversation' });
      let receipt: Record<string, boolean>;
      try {
        const { termPtySelectionHref } = await import('../../../../apps/pwa/src/app/term/pty-selection-url.js');
        receipt = {
          workbench: page.doc.querySelector('[data-desktop-list]')?.getAttribute('data-desktop-list') === 'session-tree',
          ptyCell: page.doc.querySelector('[data-cell-session="sim-target"]') !== null,
          terminalMode: [...page.doc.querySelectorAll('button[aria-pressed="true"]')].some((button) => button.textContent === 'Terminal'),
          legacyMarkupAbsent: page.doc.querySelector('[data-pty-wall], [data-split-divider]') === null,
          zeroImporters: legacyTerminalImporters().length === 0,
          selectionUnchanged: termPtySelectionHref('https://device/app/term/?pty=sim-target', 'sim-target') === null,
        };
      } finally {
        await page.close();
      }
      recorder.event('pwa.desktop-legacy-term-panel-merge.done-when', receipt);
      const failures = Object.entries(receipt).filter(([, passed]) => !passed).map(([name]) => name);
      return failures.length ? { ok: false, diff: `Missing /term Workbench evidence: ${failures.join(', ')}` } : { ok: true };
    } finally {
      if (original) Object.defineProperty(globalThis, 'HTMLElement', original);
      else Reflect.deleteProperty(globalThis, 'HTMLElement');
    }
  },
}];
