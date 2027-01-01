import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { assertDesignDocsBuild, inspectDesignDocsBuild, readDesignDocsPolicy, type DesignDocsSizePolicy } from './design-docs-chunks.js';

const shipped = readDesignDocsPolicy();
const built = inspectDesignDocsBuild();
if (!built) console.log('[design-docs] not measured: no built page (apps/pwa/out) in this checkout');

test.skipIf(!built)('the built page of this checkout loads no document viewer at the start of any page and keeps its size', () => {
  assertDesignDocsBuild(built!, shipped);
});

// A made page of a few bytes: the rule is tried everywhere, also where no page is built.
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const policy: DesignDocsSizePolicy = {
  ...shipped,
  routes: { '/design/docs': { measuredInitialLoadBytes: 1000 }, '/design': { measuredInitialLoadBytes: 1000 } },
  viewers: {
    mermaid: { ...shipped.viewers.mermaid, measuredChunkBytes: 500 }, pdf: { ...shipped.viewers.pdf, measuredChunkBytes: 500 },
    excalidraw: { ...shipped.viewers.excalidraw, measuredChunkBytes: 500 },
  },
};
function made(o: { page?: number; viewer?: number; atStart?: string } = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'design-docs-')); roots.push(root);
  const put = (path: string, text: string) => { const at = join(root, 'apps/pwa/out', path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); };
  put('_next/static/chunks/page.js', 'p'.repeat(o.page ?? 1000));
  for (const viewer of ['mermaid', 'pdf', 'excalidraw'] as const) put(`_next/static/chunks/${viewer}.js`, shipped.viewers[viewer].marker.padEnd(o.viewer ?? 500, ' '));
  const html = (...files: string[]) => files.map((file) => `<script src="/app/_next/static/chunks/${file}"></script>`).join('');
  put('design/index.html', html('page.js')); put('design/docs/index.html', html('page.js'));
  put('chat/index.html', html('page.js', ...(o.atStart ? [o.atStart] : [])));
  return root;
}
const judge = (root: string) => { const report = inspectDesignDocsBuild(root, policy); if (!report) throw new Error('not measured'); assertDesignDocsBuild(report, policy); };

test('a page that loads a viewer at its start fails with the page and the chunk', () => {
  expect(() => judge(made())).not.toThrow();
  for (const viewer of ['mermaid', 'pdf', 'excalidraw']) expect(() => judge(made({ atStart: `${viewer}.js` }))).toThrow(`chat/index.html (${viewer}.js)`);
});

test('a page and a viewer may grow by a tenth and no more', () => {
  expect(shipped.roomPercent).toBe(10);
  expect(() => judge(made({ page: 1100, viewer: 550 }))).not.toThrow();
  expect(() => judge(made({ page: 1101 }))).toThrow('/design/docs initial load 1101 exceeds 1100');
  expect(() => judge(made({ viewer: 551 }))).toThrow('mermaid viewer chunk mermaid.js is 551, limit 550');
});

test('without a built page nothing is measured and nothing is claimed', () => {
  const root = mkdtempSync(join(tmpdir(), 'design-docs-')); roots.push(root);
  expect(inspectDesignDocsBuild(root, policy)).toBeNull();
});
