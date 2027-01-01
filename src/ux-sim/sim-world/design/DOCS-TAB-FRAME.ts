// The shipped document frame over the real documents route and a made-up project.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { madeUp } from './docs-made-up-set.js';
import { pagePart, screen } from './docs-screen.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DOCS-TAB-FRAME',
  title: 'Project documents stay open in tabs and can be switched on a phone',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown) => {
      ctx.recorder.event('design.docs', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, saw ${JSON.stringify(actual)}`);
    };
    const folder = join(ctx.universeRoot, 'project');
    const files = { 'docs/a.puml': 'first', 'docs/b.puml': 'second', 'docs/c.puml': 'third' };
    const client = madeUp(folder, files);
    const { DocTabs } = await pagePart('components/design/docs/DocTabs');
    const page = await screen();
    try {
      await page.show(DocTabs, { client });
      check('three files listed', await page.until(() => page.all('aside [data-el="design.docs.file"]').length === 3), true);
      for (const file of page.all('aside [data-el="design.docs.file"]')) await page.press(file);
      check('three tabs opened', await page.until(() => page.all('[role="tab"]').length === 3 && page.all('[data-el="design.docs.textarea"]').length === 3), true);
      check('all open files marked', page.all('aside [data-el="design.docs.open-mark"]').length, 3);
      for (const [path, text] of Object.entries(files)) {
        await page.press(page.all('[role="tab"]').find((tab) => tab.getAttribute('title') === path)!);
        const visible = page.all('[role="tabpanel"]:not([hidden]) textarea')[0] as HTMLTextAreaElement | undefined;
        check(`tab ${path} shows its file`, visible?.value, text);
      }
      const select = page.all('select[aria-label]')[0]!;
      await page.send(select, 'onChange', { target: { value: 'docs/a.puml' } });
      check('phone switcher reaches first document', (page.all('[role="tabpanel"]:not([hidden]) textarea')[0] as HTMLTextAreaElement | undefined)?.value, 'first');
      check('only one panel visible', page.all('[role="tabpanel"]:not([hidden])').length, 1);
      const editor = page.all('[role="tabpanel"]:not([hidden]) textarea')[0]!;
      await page.send(editor, 'onChange', { target: { value: 'unsaved words' } });
      const dirtyTab = page.all('[role="tab"]').find((tab) => tab.getAttribute('title') === 'docs/a.puml')!;
      check('dirty tab has a dot', dirtyTab.textContent?.includes('•'), true);
      await page.press(dirtyTab.parentElement!.querySelector('[data-el="design.docs.close"]')!);
      check('closing asks before discarding', page.all('[data-el="design.docs.closing"]').length, 1);
      check('file remains unchanged', readFileSync(join(folder, 'docs/a.puml'), 'utf8'), 'first');
      check('unsaved text remains', (page.all('[role="tabpanel"]:not([hidden]) textarea')[0] as HTMLTextAreaElement | undefined)?.value, 'unsaved words');
    } finally { await page.close(); }
    const empty = madeUp(join(ctx.universeRoot, 'empty'), {});
    const blank = await screen();
    try {
      await blank.show(DocTabs, { client: empty });
      check('an empty project says so in one sentence, offers a new document, and can be read again', [await blank.until(() => blank.all('summary').length > 0) && blank.all('p').length === 1, blank.all('summary').map((el) => el.textContent), blank.all('button').map((el) => el.textContent)],
        [true, ['New document'], ['Create document', 'Read again']]);
      check('empty project has no headings', blank.all('h1, h2, h3').length, 0);
    } finally { await blank.close(); }
    if (failures.length) return simWorldFailure(failures.join('\n'), failures[0]);
    return { ok: true };
  },
}];
