import type { Command } from 'commander';
import { createInterface } from 'node:readline/promises';
import { writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { inspectStaticFolder } from '../../app-card/add-folder.js';
import { prepareStaticSite } from '../../app-card/static-publish.js';

/** Preview the validated snapshot before asking permission to publish. */
export function registerAdd(app: Command): void {
  app.command('add <folder>').description('Check a folder before adding it as a site').action(async (folder: string) => {
    let input: ReturnType<typeof createInterface> | undefined;
    let lines: AsyncIterator<string> | undefined;
    const confirm = async () => {
      input ??= createInterface({ input: process.stdin });
      lines ??= input[Symbol.asyncIterator]();
      const answer = await lines.next();
      return !answer.done && /^y(?:es)?$/i.test(answer.value.trim());
    };
    try {
      try {
        inspectStaticFolder(folder);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith('Missing index.html.')) throw error;
        console.error('Missing index.html. Create one page that lists the files? [y/N]');
        if (!await confirm()) throw new Error('No index page created.');
        // Recheck the complete tree before writing; a newly added private file must still be refused.
        try { inspectStaticFolder(folder); } catch (again) {
          if (!(again instanceof Error) || !again.message.startsWith('Missing index.html.')) throw again;
        }
        const names = readdirSync(folder).sort();
        const escape = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
        const links = names.map(name => `<li><a href="${escape(encodeURIComponent(name))}">${escape(name)}</a></li>`).join('\n');
        writeFileSync(join(folder, 'index.html'), `<!doctype html>\n<title>Files</title>\n<ul>\n${links}\n</ul>\n`, { flag: 'wx' });
        console.log('Created index.html listing the files.');
        inspectStaticFolder(folder);
      }
      const site = await prepareStaticSite(folder);
      try {
        console.log(`Preview: ${site.previewUrl}`);
        console.error('Make this site live? [y/N]');
        if (!await confirm()) { console.log('Not published.'); return; }
        console.log(`Live: ${await site.publish()}`);
      } finally { site.cleanup(); }
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? (error as { code?: unknown }).code : undefined;
      console.error(code ? 'Could not read or write the folder' : error instanceof Error ? error.message : 'Could not check the folder');
      process.exitCode = 1;
    } finally { input?.close(); }
  });
}
