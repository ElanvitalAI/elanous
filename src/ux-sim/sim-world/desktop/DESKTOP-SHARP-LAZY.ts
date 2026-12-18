// DESKTOP-SHARP-LAZY — the desktop starts without sharp; only PNG export is unavailable. Found 12-18: the 0.4.18 signed Windows
// installer crashed on first launch with «Could not load the "sharp" module using the win32-x64 runtime» because
// apps/desktop/src/design/design-store.ts imported sharp statically (#46098) and is reached from main.ts at module load
// (feature-list → features/browser → browser-pick-to-layer → design-store), while the installer carries no sharp native parts.
// Real parts: Bun.build of the real design-store (target node, as the desktop main build) loaded by real Node with a sharp
// package that throws on load exactly like a missing native binary.
// C1 the module loads · C2 a frame export writes SVG + HTML and no PNG (PNG unavailable) ·
// C3 mutation — a static `import 'sharp'` revived in the same bundle makes the load RED ·
// C4 a stem holding only an earlier PNG is taken (PNG-less export goes to the next stem) — mutation: skipping the check pairs them. 🔗 내부 문서 `DESKTOP-APP`
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const DESIGN = join(REPO, 'apps/desktop/src/design');
const SHARP_MISSING = 'Could not load the "sharp" module using the win32-x64 runtime';

const PROBE = `const m = await import('./dist/entry.js');
const mark = (line) => process.stdout.write('SHARP-LAZY ' + line + '\\n');
try {
  const root = process.env.SHARP_LAZY_PROJECT;
  const board = m.createDesignBoard({ id: 'board-flow', projectId: 'proj', title: 'Flow', activeDevice: 'web',
    themeTokens: { '--surface': '#ffffff', '--accent': '#2563eb', '--text': '#0f172a' },
    components: { 'comp-btn': { id: 'comp-btn', name: 'Button', tokenRefs: ['--accent', '--surface'] } },
    steps: [{ id: 'step-start', title: 'Cart', kind: 'screen', frameId: 'frame-start', nextStepIds: [] }],
    frames: [{ id: 'frame-start', title: 'Cart', stepId: 'step-start', device: 'web', width: m.DESIGN_DEVICE_SPECS.web.width,
      height: m.DESIGN_DEVICE_SPECS.web.height, layers: [{ id: 'layer-cta', name: 'Checkout CTA', kind: 'button', componentId: 'comp-btn',
      tokenRefs: { fill: '--accent', foreground: '--surface' }, dataEl: 'checkout-cta' }] }],
    updatedAt: '2026-12-18T00:00:00.000Z' });
  m.createDesignStore({ projectRoot: root }).saveBoard(board);
  if (process.env.SHARP_LAZY_OLD_PNG) {
    // an earlier export left only its PNG at the first stem: this export must take the next stem, not pair with it
    await m.exportDesignFrame(root, 'board-flow', 'frame-start').then((first) => {
      const fs = process.getBuiltinModule('node:fs');
      for (const f of first) fs.unlinkSync(f);
      fs.writeFileSync(first[0].replace(/\.[a-z]+$/, '.png'), 'old png');
    });
  }
  const files = await m.exportDesignFrame(root, 'board-flow', 'frame-start');
  const fs = process.getBuiltinModule('node:fs');
  const names = files.map((f) => f.split('/').pop());
  const contents = files.map((f) => fs.readFileSync(f, 'utf8'));
  if (!contents[0].includes('<svg ') || !contents[0].includes('Checkout CTA') ||
      !contents[1].startsWith('<!doctype html>') || !contents[1].includes('<svg ') || !contents[1].includes('Checkout CTA')) {
    throw new Error('missing drawn SVG or HTML content');
  }
  mark('exported ' + JSON.stringify(names));
} catch (error) { mark('export-threw ' + String(error && error.message || error).split('\\n')[0]); }
`;

/** Build the real design-store for Node (sharp external) and load it with a sharp that throws on load. */
async function loadWithoutSharp(work: string, mutate?: (bundle: string) => string, oldPng = false): Promise<string> {
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, 'entry.ts'), `export { createDesignStore, exportDesignFrame } from '${join(DESIGN, 'design-store.ts')}';\n`
    + `export { createDesignBoard, DESIGN_DEVICE_SPECS } from '${join(DESIGN, 'design-model.ts')}';\n`);
  const built = await Bun.build({ entrypoints: [join(work, 'entry.ts')], outdir: join(work, 'dist'), target: 'node', external: ['electron', 'sharp'] });
  if (!built.success) return `build-failed ${built.logs.map(String).join(' | ')}`;
  if (mutate) writeFileSync(join(work, 'dist/entry.js'), mutate(readFileSync(join(work, 'dist/entry.js'), 'utf8')));
  writeFileSync(join(work, 'package.json'), '{"type":"module"}');
  mkdirSync(join(work, 'node_modules/sharp'), { recursive: true });
  writeFileSync(join(work, 'node_modules/sharp/package.json'), '{"name":"sharp","main":"index.cjs"}');
  writeFileSync(join(work, 'node_modules/sharp/index.cjs'), `throw new Error(${JSON.stringify(SHARP_MISSING)});\n`);
  writeFileSync(join(work, 'probe.mjs'), PROBE);
  const project = join(work, 'project');
  mkdirSync(project);
  spawnSync('git', ['init', '-q', project]);
  const run = spawnSync('node', ['probe.mjs'], { cwd: work, encoding: 'utf8', timeout: 60_000, env: { ...process.env, SHARP_LAZY_PROJECT: project, ...(oldPng ? { SHARP_LAZY_OLD_PNG: '1' } : {}) } });
  const line = `${run.stdout ?? ''}`.split('\n').find((l) => l.startsWith('SHARP-LAZY ')) ?? '';
  return line ? line.slice('SHARP-LAZY '.length) : `load-threw ${`${run.stderr ?? ''}`.split('\n').find((l) => /Error/.test(l)) ?? `exit ${run.status}`}`;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SHARP-LAZY',
  title: 'The desktop design module loads without sharp; frame export leaves only the PNG out',
  async run(ctx) {
    const work = mkdtempSync(join(ctx.universeRoot || tmpdir(), 'desktop-sharp-lazy-'));
    try {
      // C1 + C2 — loads with sharp unloadable; export = svg + html, PNG unavailable
      const ok = await loadWithoutSharp(join(work, 'ok')).catch((e) => `harness ${e}`);
      ctx.recorder.event('desktop.sharp-lazy.export', { result: ok });
      if (ok !== 'exported ["board-flow-frame-start.svg","board-flow-frame-start.html"]') return { ok: false, diff: `without sharp: ${ok}` };
      // C4 — a stem holding only an earlier export's PNG is taken: the PNG-less export moves to the next stem
      const lone = await loadWithoutSharp(join(work, 'lone'), undefined, true);
      ctx.recorder.event('desktop.sharp-lazy.lone-png', { result: lone });
      if (lone !== 'exported ["board-flow-frame-start-2.svg","board-flow-frame-start-2.html"]') return { ok: false, diff: `old lone PNG stem: ${lone}` };
      // C4 mutation — the stem check skips the PNG again (name check only on written formats) → the export pairs with the old PNG
      const paired = await loadWithoutSharp(join(work, 'paired'), (bundle) => {
        const mutated = bundle.replace(/(function takenName\w*\([^)]*\)\s*\{)/, '$1 return false;');
        if (mutated === bundle) throw new Error('takenName missing from the bundle');
        return mutated;
      }, true);
      ctx.recorder.event('desktop.sharp-lazy.lone-png-mutation', { result: paired });
      if (paired !== 'exported ["board-flow-frame-start.svg","board-flow-frame-start.html"]') return { ok: false, diff: `mutation did not pair with the old PNG: ${paired}` };
      // C3 — mutation: revive a static sharp import at the top of the same bundle → the load is RED
      const red = await loadWithoutSharp(join(work, 'bad'), (bundle) => `import "sharp";\n${bundle}`);
      ctx.recorder.event('desktop.sharp-lazy.static-import', { red: red.startsWith('load-threw') && red.includes('sharp') });
      if (!(red.startsWith('load-threw') && red.includes('sharp'))) return { ok: false, diff: `a static sharp import did not crash the load: ${red}` };
      return { ok: true };
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  },
}];
