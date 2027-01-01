// Phone document edits travel through the link door and the shipped Markdown page into a made-up project.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { handleDesignDocs } from '../../../nexus/api/design-docs.js';
import { designLinkDoor, documentsOf, makeDesignLink } from '../../../nexus/api/design-link.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart } from './docs-screen.js';
import { phoneScreen } from './docs-phone-screen.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const original = 'First.\n\nWrong word.\n\nLast.\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-PHONE-SMALL-EDITS',
  title: 'A phone corrects a sentence online and offline',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project'), dir = join(ctx.universeRoot, 'config');
    madeUp(folder, { 'docs/online.md': original, 'docs/offline.md': original, 'docs/conflict.md': original, 'docs/look.md': original });
    const door = { trusted: true, dir, boards: () => new Response('{}'), docs: (req: Request, of: string) => handleDesignDocs(req, { resolveRepository: () => ({ repoRoot: of, repoSource: 'project' }) }) };
    const { default: MarkdownDoc } = await pagePart('components/design/docs/MarkdownDoc');
    const { DocBarPlace } = await pagePart('lib/design/doc-bar') as { DocBarPlace: { Provider: unknown } };
    const React = requirePwa('react') as { act(fn: () => unknown): Promise<void>; createElement(type: unknown, props: unknown): unknown };
    const viewPath = new URL('../../../../apps/pwa/node_modules/@codemirror/view/dist/index.js', import.meta.url).pathname;
    const { EditorView } = await import(viewPath) as { EditorView: { prototype: { posAtCoords: (...args: never[]) => number | null } } };
    const wasPos = EditorView.prototype.posAtCoords;
    EditorView.prototype.posAtCoords = () => 9;
    try {
      for (const kind of ['online', 'offline', 'conflict', 'look'] as const) {
        const link = makeDesignLink({ folder, docs: true, look: kind === 'look' }, dir);
        const opened = await designLinkDoor(new Request(`http://pc/design-link/${link.key}`), door);
        const cookie = opened?.headers.getSetCookie().find((one) => one.includes('Path=/v1/design/docs'))?.split(';')[0];
        const path = `docs/${kind}.md`, file = join(folder, path), page = await phoneScreen();
        const bar = document.createElement('div');
        document.body.append(bar);
        const DocumentWithBar = (props: object) => React.createElement(DocBarPlace.Provider, { value: bar, children: React.createElement(MarkdownDoc, props) });
        let writes = 0;
        const client = { alone: true, lookOnly: kind === 'look', fetchResponse: async (address: string, init?: RequestInit) => {
          if (init?.method === 'PUT') writes++;
          const headers = new Headers(init?.headers); headers.set('cookie', cookie ?? '');
          const req = new Request(`http://pc${address}`, { ...init, headers });
          // Fake the already-authorized headquarters session, not the document door or its file operations.
          if (kind !== 'look') return documentsOf(req, new URL(req.url), { folder, docs: true, edit: true }, door.docs);
          return (await designLinkDoor(req, door)) ?? new Response('{}', { status: 401 });
        } };
        try {
          await page.show(DocumentWithBar, { path, client, onDirty: () => {}, onOpen: () => {} });
          if (!await page.until(() => page.all('.cm-content').length === 1)) throw new Error(`${kind}: document did not open`);
          const editor = page.all('.cm-content')[0]!;
          const finger = (name: string, at: number) => {
            const event = new window.Event(name, { bubbles: true, cancelable: true });
            Object.defineProperties(event, { pointerType: { value: 'touch' }, clientX: { value: 10 }, clientY: { value: 10 }, timeStamp: { value: at } });
            editor.dispatchEvent(event);
          };
          await React.act(async () => { finger('pointerdown', 0); finger('pointerup', 600); });
          if (kind === 'look') {
            check('E1 look-only has no paragraph sheet', page.all('[data-el="phone-paragraph-edit"]').length, 0);
            check('E1 look-only sends no write', writes, 0);
            continue;
          }
          if (!await page.until(() => page.all('[data-el="phone-paragraph-edit"] textarea').length === 1)) throw new Error(`${kind}: long press did not open the paragraph sheet`);
          const input = page.all('[data-el="phone-paragraph-edit"] textarea')[0] as HTMLTextAreaElement;
          check(`${kind} sheet contains only the chosen paragraph`, input.value, 'Wrong word.');
          if (kind === 'offline') Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
          if (kind === 'conflict') writeFileSync(file, 'First.\n\nOther word.\n\nLast.\n');
          input.value = 'Right word.';
          await React.act(async () => { (page.all('[data-el="phone-paragraph-edit"] button')[0] as HTMLButtonElement).click(); });
          if (kind === 'offline') {
            check('C2 while offline the file is unchanged', readFileSync(file, 'utf8'), original);
            check('U1 no request leaves the offline phone', writes, 0);
            const status = [...bar.querySelectorAll('[aria-live="polite"]')].find((item) => item.textContent === 'Not saved');
            check('main keeps the unsaved status', status?.textContent, 'Not saved');
            check('main hides the status visually on a phone', status?.classList.contains('max-sm:sr-only'), true);
            check('main keeps the save action while offline', bar.querySelectorAll('[data-el="design.docs.save"]').length, 1);
            Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
            await React.act(async () => { window.dispatchEvent(new Event('online')); });
          }
          if (kind === 'conflict') {
            check('E2 conflict is reported', await page.until(() => page.text().includes('This file was changed somewhere else.')), true);
            check('E2 newer file remains', readFileSync(file, 'utf8'), 'First.\n\nOther word.\n\nLast.\n');
            check('E2 local change remains in editor', page.text().includes('Right word.'), true);
          } else {
            check(`${kind} save reached the file`, await page.until(() => readFileSync(file, 'utf8') === 'First.\n\nRight word.\n\nLast.\n'), true);
            check(`${kind === 'online' ? 'C1' : 'C2'} only the corrected paragraph changed`, readFileSync(file, 'utf8'), 'First.\n\nRight word.\n\nLast.\n');
            check(`${kind} one write`, writes, 1);
          }
        } finally { await page.close(); }
      }
    } catch (error) { failures.push(error instanceof Error ? error.message : String(error)); }
    finally { EditorView.prototype.posAtCoords = wasPos; }
    return failures.length ? simWorldFailure(failures.join('\n'), failures[0]) : { ok: true };
  },
}];
