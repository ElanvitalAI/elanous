import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { publishStaticGeneration } from '../../../../apps/pwa/scripts/publish-static-generation';
import { validateStaticExport } from '../../../../apps/pwa/scripts/static-generation';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PWA-APP-ROOT-EXPORT-CRASH',
  title: 'A root prerender failure leaves the active PWA export readable',
  async run({ recorder, universeRoot }) {
    const root = await mkdtemp(join(universeRoot, 'pwa-root-export-'));
    const candidate = join(root, 'candidate');
    const index = join(candidate, 'index.html');
    const active = join(root, 'out', 'index.html');
    const clean = '<html lang="ko"><body>chat</body></html>';
    try {
      await mkdir(join(candidate, '_next'), { recursive: true });
      await mkdir(join(candidate, 'term'));
      await writeFile(join(candidate, '_next', 'app.js'), '/* synthetic asset */');
      await writeFile(join(candidate, 'term', 'index.html'), '<html><body>terminal</body></html>');
      await writeFile(index, clean);
      validateStaticExport(candidate);
      await publishStaticGeneration(candidate, root);

      await writeFile(index, '<html id="__next_error__"></html>');
      let validationError = '';
      try {
        validateStaticExport(candidate);
      } catch (error) {
        validationError = String(error);
      }
      const publishError = await publishStaticGeneration(candidate, root).then(() => '', String);
      const activePreserved = await readFile(active, 'utf8') === clean;

      await writeFile(index, clean);
      validateStaticExport(candidate);
      await publishStaticGeneration(candidate, root);
      const recovered = await readFile(active, 'utf8') === clean;
      const observed = { validationError, publishError, activePreserved, recovered };
      recorder.event('pwa.root-export-validation', observed);
      return validationError.includes('__next_error__') && publishError.includes('__next_error__')
        && activePreserved && recovered
        ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
}];
