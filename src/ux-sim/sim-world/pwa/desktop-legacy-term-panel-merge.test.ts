import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { legacyTerminalImporters } from './desktop-legacy-term-panel-merge.js';

test('pwa/DESKTOP-LEGACY-TERM-PANEL-MERGE mounts Workbench on /term with one split system and zero legacy importers', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'desktop-legacy-term-panel-merge-'));
  try {
    const result = await runSimWorlds({
      worldId: 'pwa', only: 'DESKTOP-LEGACY-TERM-PANEL-MERGE', engine: 'legacy',
      seed: 1, stateRoot, runId: 'desktop-legacy-term-panel-merge', isolate: 'inline', expectBaseFile: null,
    });
    expect(result.scenarios).toHaveLength(1);
    const row = result.scenarios[0]!;
    expect(row).toMatchObject({ expected: 'green', actual: 'pass', verdict: 'pass' });
    const events = readFileSync(join(row.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(events).toContainEqual(expect.objectContaining({
      kind: 'pwa.desktop-legacy-term-panel-merge.done-when',
      data: { workbench: true, ptyCell: true, terminalMode: true, legacyMarkupAbsent: true, zeroImporters: true, selectionUnchanged: true },
    }));
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30_000);

test('the importer scan names a production module that still imports a legacy terminal file', () => {
  const root = mkdtempSync(join(tmpdir(), 'legacy-term-importers-'));
  try {
    const { mkdirSync, writeFileSync } = require('node:fs') as typeof import('node:fs');
    mkdirSync(join(root, 'app/term'), { recursive: true });
    mkdirSync(join(root, 'components/terminal'), { recursive: true });
    writeFileSync(join(root, 'app/term/page.tsx'), "import { TerminalPanel } from '@/components/terminal/TerminalPanel';\n");
    writeFileSync(join(root, 'app/term/page.test.tsx'), "import { PtyWall } from '@/components/terminal/PtyWall';\n");
    writeFileSync(join(root, 'components/terminal/TerminalPanel.tsx'), "import { SplitDividers } from './SplitPanes';\n");
    expect(legacyTerminalImporters(root)).toEqual(['app/term/page.tsx']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
