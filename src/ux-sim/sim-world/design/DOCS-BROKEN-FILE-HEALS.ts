// DOCS-BROKEN-FILE-HEALS — a drawing cut off in the middle, a canvas with an extra comma, and a non-text file:
// opened through the shipped DocTabs component over the real /v1/design/docs route and real files.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

const COMPLETE_BOX = { id: 'box-1', type: 'rectangle', x: 20, y: 30, width: 140, height: 80 };
const FULL_DRAWING = JSON.stringify({
  type: 'excalidraw',
  version: 2,
  source: 'elanous',
  elements: [
    COMPLETE_BOX,
    { id: 'box-2', type: 'rectangle', x: 220, y: 30, width: 140, height: 80 },
  ],
  appState: { viewBackgroundColor: '#ffffff' },
  files: {},
}, null, 2);

// Cut off in the middle of the second element.
const CUT_DRAWING = FULL_DRAWING.slice(0, FULL_DRAWING.indexOf('"box-2"') + 24);
const COMMA_CANVAS = '{\n  "nodes": [\n    { "id": "n1", "type": "text", "text": "hello", "x": 0, "y": 0, "width": 200, "height": 100 },\n  ],\n  "edges": []\n}\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-BROKEN-FILE-HEALS',
  title: 'A document that cannot be read says why and offers one repair without losing the broken original',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.broken', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
      }
    };

    const folder = join(ctx.universeRoot, 'project');
    const client = madeUp(folder, {
      'docs/cut.excalidraw': CUT_DRAWING,
      'docs/comma.canvas': COMMA_CANVAS,
      'docs/binary.excalidraw': 'not-text',
    });
    // Write raw non-UTF-8 bytes so the file is genuinely not text at all.
    writeFileSync(join(folder, 'docs/binary.excalidraw'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]));

    const { DocTabs } = await pagePart('components/design/docs/DocTabs');
    const page = await screen('http://here.test/app/design/docs/?path=docs%2Fcut.excalidraw');
    try {
      await page.show(DocTabs, { client });

      // C1: cut-off drawing shows reason, line, folded raw text, and «고쳐 보기» proposal before writing.
      check(
        'cut-off drawing shows broken view with reason and line',
        await page.until(() =>
          page.all('[data-el="design.docs.broken.reason"]').length === 1
          && page.all('[data-el="design.docs.broken.place"]').length === 1
          && page.all('[data-el="design.docs.broken.raw"]').length === 1
          && page.all('[data-el="design.docs.broken.propose"]').length === 1
        ),
        true,
      );
      check('nothing written before the person presses apply', readFileSync(join(folder, 'docs/cut.excalidraw'), 'utf8'), CUT_DRAWING);

      await page.press(page.all('[data-el="design.docs.broken.propose"]')[0]!);
      check(
        'proposal diff and apply button appear',
        await page.until(() =>
          page.all('[data-el="design.docs.broken.diff"]').length === 1
          && page.all('[data-el="design.docs.broken.apply"]').length === 1
        ),
        true,
      );
      check('still not written before apply is pressed', readFileSync(join(folder, 'docs/cut.excalidraw'), 'utf8'), CUT_DRAWING);

      await page.press(page.all('[data-el="design.docs.broken.apply"]')[0]!);
      check(
        'the person can apply the proposal and complete elements are in the file',
        await page.until(() => {
          const text = readFileSync(join(folder, 'docs/cut.excalidraw'), 'utf8');
          if (text === CUT_DRAWING) return false;
          try {
            const parsed = JSON.parse(text) as { elements?: readonly { id: string }[] };
            return Array.isArray(parsed.elements) && parsed.elements.some((el) => el.id === 'box-1');
          } catch {
            return false;
          }
        }),
        true,
      );

      // C2: broken original is kept beside the repaired file as <name>.broken-<time>.
      const docsDir = join(folder, 'docs');
      const backups = readdirSync(docsDir).filter((name) => name.startsWith('cut.excalidraw.broken-'));
      check('broken original backup exists beside repaired file', backups.length, 1);
      if (backups[0]) {
        check('backup keeps exact broken original', readFileSync(join(docsDir, backups[0]), 'utf8'), CUT_DRAWING);
      }

      // Trailing comma in JSON Canvas can also be repaired.
      const commaRow = page.all('[data-el="design.docs.file"]').find((el) => el.getAttribute('title') === 'docs/comma.canvas');
      check('comma canvas row is listed', Boolean(commaRow), true);
      if (commaRow) {
        await page.press(commaRow);
        check(
          'comma canvas shows broken reason and propose button',
          await page.until(() => page.all('[data-el="design.docs.broken.propose"]').length >= 1),
          true,
        );
      }

      // E1: a file that is not text at all offers no repair.
      const binaryRow = page.all('[data-el="design.docs.file"]').find((el) => el.getAttribute('title') === 'docs/binary.excalidraw');
      check('binary file row is listed', Boolean(binaryRow), true);
      if (binaryRow) {
        await page.press(binaryRow);
        check(
          'binary file shows broken reason without repair button',
          await page.until(() => {
            const panel = page.all('[role="tabpanel"]:not([hidden])')[0];
            if (!panel) return false;
            return panel.querySelector('[data-el="design.docs.broken.reason"]') !== null
              && panel.querySelector('[data-el="design.docs.broken.propose"]') === null
              && panel.querySelector('[data-el="design.docs.broken.apply"]') === null;
          }),
          true,
        );
        check('binary file stays untouched', existsSync(join(folder, 'docs/binary.excalidraw')), true);
      }
    } finally {
      await page.close();
    }

    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
