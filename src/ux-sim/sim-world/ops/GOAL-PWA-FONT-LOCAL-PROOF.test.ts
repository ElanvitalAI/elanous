// PWA-FONT-LOCAL: 12-22 a host that could not reach fonts.googleapis.com got no web screen, twice, and the release build uses the same
// server. The font files are in the repository. PWA-BUILD-PACKAGE-RESOLVE and PWA-BUILD-STAGED-DESKTOP-SYMLINK build without a network.
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const app = resolve(import.meta.dir, '../../../../apps/pwa/src');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]);

test('the web build asks no font server', () => {
  const asks = files(app).filter(f => /\.(tsx?|css)$/.test(f) && !/\.test\.tsx?$/.test(f))
    .filter(f => /next\/font\/google|fonts\.(googleapis|gstatic)\.com/.test(readFileSync(f, 'utf8')));
  expect(asks).toEqual([]);
});

test('every interface font file the style sheet names is a real font in the repository', () => {
  expect(readFileSync(join(app, 'app/pretendard.css'), 'utf8')).toContain("@import './fonts/pretendard-pieces.css';");
  const css = readFileSync(join(app, 'app/fonts/pretendard-pieces.css'), 'utf8');
  const named = [...css.matchAll(/url\('\.\/(pieces\/[^']+)'\)/g)].map(m => `fonts/${m[1]!}`);
  expect([...named].sort()).toEqual(files(join(app, 'app/fonts/pieces')).map(f => `fonts/pieces/${basename(f)}`).sort());
  expect(named).not.toEqual([]);
  for (const f of named) expect(readFileSync(join(app, 'app', f)).subarray(0, 4).toString()).toBe('wOF2');
  expect(readFileSync(join(app, 'app/layout.tsx'), 'utf8')).toContain("import './pretendard.css'");
});

// The export copies `public` as it is, so the licence reaches every host and every installed app with the fonts.
test('the licence of every font family that ships is in the folder that ships', () => {
  const shipped = join(app, '../public/fonts'), licence = readFileSync(join(shipped, 'OFL.txt'), 'utf8');
  expect(licence).toContain('SIL Open Font License, Version 1.1');
  expect(licence).toContain('PERMISSION & CONDITIONS');
  const owner: Record<string, string> = { PretendardVariable: 'Kil Hyung-jin', JetBrainsMonoNerdFontMono: 'The JetBrains Mono Project Authors' };
  const fonts = [join(app, 'app/fonts'), shipped].flatMap(files).filter(f => /\.(woff2?|ttf|otf)$/.test(f));
  expect(fonts.filter(f => !f.includes('/pieces/'))).toHaveLength(5); // Pretendard whole, four JetBrains Mono
  for (const f of fonts) expect(licence).toContain(owner[basename(f).split(/[-.]/)[0]!] ?? `no licence for ${basename(f)}`);
});
