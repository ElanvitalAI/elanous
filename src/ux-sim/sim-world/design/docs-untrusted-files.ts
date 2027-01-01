// A 50 MiB drawing is refused by the actual tab and document route without freezing.
import { openSync, closeSync, ftruncateSync, statSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-UNTRUSTED-FILES',
  title: 'An oversized drawing is refused without freezing',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.untrusted', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    const client = madeUp(folder, { 'docs/huge.drawio': '', 'docs/other.puml': 'untouched' });
    const target = join(folder, 'docs/huge.drawio');
    const fd = openSync(target, 'w');
    ftruncateSync(fd, 50 * 1024 * 1024); // source: 내부 문서 `PROJECT-DOCUMENTS-IN-DESIGN` — 50 MB drawing edge
    closeSync(fd);
    const asked: string[] = [];
    const seen = { ...client, fetchResponse: (path: string, init?: RequestInit) => { asked.push(`${init?.method ?? 'GET'} ${path}`); return client.fetchResponse(path, init); } };
    const { DocTabs } = await pagePart('components/design/docs/DocTabs');
    const page = await screen('http://here.test/app/design/docs/?path=docs%2Fhuge.drawio');
    try {
      await page.show(DocTabs, { client: seen });
      const refused = await page.until(() => page.text().includes('This file is too large to open here.'));
      check(`oversized drawing says why it cannot be opened (screen: ${page.text()})`, refused, true);
      check('oversized drawing is unchanged', statSync(target).size, 50 * 1024 * 1024); // source: 내부 문서 `PROJECT-DOCUMENTS-IN-DESIGN`
      check('other document is unchanged', readFileSync(join(folder, 'docs/other.puml'), 'utf8'), 'untouched');
      check('no file write requested', asked.filter((a) => /^(PUT|PATCH|DELETE) /u.test(a)), []);
    } finally { await page.close(); }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}, {
  id: 'DOCS-UNTRUSTED-FILES-C1',
  title: 'Untrusted documents open only inside the app and never run their contents',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs.untrusted.conditions', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
    };
    const hostile = {
      'docs/hostile.md': '# hostile\n<img src="https://evil.invalid/pixel" onerror="globalThis.__docsHostileRan = true">\n<script>globalThis.__docsHostileRan = true</script>',
      'docs/hostile.excalidraw': JSON.stringify({ type: 'excalidraw', elements: [{ type: 'text', text: '<script>globalThis.__docsHostileRan = true</script>' }], appState: { collaborators: {} } }),
      'docs/hostile.canvas': JSON.stringify({ nodes: [{ id: 'x', text: '<script>globalThis.__docsHostileRan = true</script>', url: 'https://evil.invalid' }], edges: [] }),
      'docs/hostile.mmd': 'flowchart LR\n  A[hostile] -->|<script>globalThis.__docsHostileRan = true</script>| B\n  click A "javascript:globalThis.__docsHostileRan = true"',
      'docs/hostile.puml': '@startuml\n!include https://evil.invalid/hostile.puml\nnote as N\n<script>globalThis.__docsHostileRan = true</script>\n@enduml',
      'docs/hostile.pdf': '%PDF-1.7\n1 0 obj<</JavaScript (globalThis.__docsHostileRan = true)>>endobj\n',
      'docs/huge-hostile.drawio': '<mxfile><diagram><script>globalThis.__docsHostileRan = true</script><a href="https://evil.invalid">hostile</a></diagram></mxfile>',
    } as const;
    const folder = join(ctx.universeRoot, 'project');
    const client = madeUp(folder, { ...hostile, 'docs/untouched.md': '# Untouched project document\n' });
    const target = join(folder, 'docs/huge-hostile.drawio');
    const fd = openSync(target, 'w');
    const DRAWING_MOST = 50 * 1024 * 1024; // source: 내부 문서 `PROJECT-DOCUMENTS-IN-DESIGN` — 50 MB drawing edge
    ftruncateSync(fd, DRAWING_MOST);
    closeSync(fd);
    const asked: string[] = [];
    const external: string[] = [];
    const savedFetch = globalThis.fetch;
    globalThis.fetch = ((input: unknown) => {
      external.push(String(input));
      return Promise.reject(new Error('external request from an untrusted document'));
    }) as typeof globalThis.fetch;
    const seen = { ...client, fetchResponse: (path: string, init?: RequestInit) => { asked.push(`${init?.method ?? 'GET'} ${path}`); return client.fetchResponse(path, init); } };
    const marker = globalThis as unknown as Record<string, unknown>;
    marker.__docsHostileRan = false;
    const { DocTabs } = await pagePart('components/design/docs/DocTabs');
    const page = await screen('http://here.test/app/design/docs/');
    try {
      await page.show(DocTabs, { client: seen });
      const listed = () => [...new Set(page.all('[data-el="design.docs.file"]').map((entry) => entry.getAttribute('title')))];
      await page.until(() => listed().length === Object.keys(hostile).length + 1);
      check('all hostile files are listed at the shipped entry', listed().sort(), Object.keys(hostile).concat('docs/untouched.md').sort());
      for (const path of Object.keys(hostile)) {
        const row = page.all('[data-el="design.docs.file"]').find((entry) => entry.getAttribute('title') === path);
        if (!row) { failures.push(`missing hostile file row: ${path}`); continue; }
        await page.press(row);
        check(`opened ${path} as a tab`, await page.until(() => page.all('[role="tab"]').length === Object.keys(hostile).indexOf(path) + 1), true);
      }
      check('C1 requests stay on the app document server', asked.length > 0 && asked.every((entry) => entry.slice(entry.indexOf(' ') + 1).startsWith('/v1/design/docs')), true);
      check('C1 no external address was requested', external, []);
      check('C1 hostile contents did not execute', marker.__docsHostileRan, false);
      check('C2 opening hostile files made no project write request', asked.filter((entry) => /^(PUT|PATCH|DELETE) /u.test(entry) || (/^POST /u.test(entry) && !entry.includes('?action=versions'))), []);
      check('C2 another project file stayed unchanged', readFileSync(join(folder, 'docs/untouched.md'), 'utf8'), '# Untouched project document\n');
      check('C3 50 MB drawing is refused with an explanatory sentence', await page.until(() => page.text().includes('This file is too large to open here.')), true);
      const untouched = page.all('[data-el="design.docs.file"]').find((entry) => entry.getAttribute('title') === 'docs/untouched.md');
      if (untouched) await page.press(untouched);
      check('C3 page remains responsive after refusal', await page.until(() => page.all('[role="tab"]').some((entry) => entry.getAttribute('aria-selected') === 'true' && entry.getAttribute('title') === 'docs/untouched.md')), true);
    } finally {
      await page.close();
      globalThis.fetch = savedFetch;
      delete marker.__docsHostileRan;
    }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
