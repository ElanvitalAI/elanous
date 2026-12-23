// Drive the shipped HTML and renderer bundle in a real headless browser, not the translation helper.
import { mkdir, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import type { SimWorldScenario } from '../types.js';

const root = join(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-ONE-49360-PROOF',
  title: 'Atelier renderer displays localized identity',
  async run(ctx) {
    const app = join(ctx.universeRoot, 'atelier');
    const source = join(app, 'src/booth-studio');
    const output = join(app, 'dist/booth-studio');
    await mkdir(source, { recursive: true });
    await mkdir(output, { recursive: true });
    await copyFile(join(root, 'apps/desktop/src/booth-studio/booth-studio.html'), join(source, 'booth-studio.html'));
    const build = await Bun.build({
      entrypoints: [join(root, 'apps/desktop/src/booth-studio/renderer.ts')],
      outdir: output, target: 'browser', format: 'iife',
    });
    if (!build.success) throw new Error(`Renderer build failed: ${build.logs.join('\n')}`);
    const failures: string[] = [];
    for (const [locale, expected] of [['en', 'Atelier · Pavilion'], ['ko', '아뜰리에 · 파빌리온']] as const) {
      const url = new URL(`file://${join(source, 'booth-studio.html')}`);
      url.searchParams.set('locale', locale);
      const browser = Bun.spawn(['chromium', '--headless', '--no-sandbox', '--disable-dev-shm-usage',
        '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
        '--user-data-dir=' + join(app, `profile-${locale}`), '--virtual-time-budget=1000', '--dump-dom', url.href],
      { stdout: 'pipe', stderr: 'pipe' });
      const [html, stderr, code] = await Promise.all([new Response(browser.stdout).text(), new Response(browser.stderr).text(), browser.exited]);
      if (code !== 0) throw new Error(`Browser failed (${code}): ${stderr}`);
      const { document } = parseHTML(html);
      const title = document.title;
      const heading = document.querySelector('h1')?.textContent;
      ctx.recorder.event('renderer.identity', { locale, title, heading });
      if (title !== expected || heading !== expected) failures.push(`${locale}: expected ${JSON.stringify(expected)}, title=${JSON.stringify(title)}, heading=${JSON.stringify(heading)}`);
    }
    return failures.length ? { ok: false, diff: failures.join('\n') } : { ok: true };
  },
}];
