import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

// DESIGN.md is the law of the look, globals.css is where the app reads it. This keeps the two together and keeps new odd sizes out.
const src = resolve(import.meta.dir, '..');
const css = readFileSync(join(import.meta.dir, 'globals.css'), 'utf8');
const design = readFileSync(resolve(import.meta.dir, '../../../../DESIGN.md'), 'utf8');

test('ONE-DESIGN-BASE: the sizes the app draws are the sizes DESIGN.md names', () => {
  const named = design.match(/working sizes are ([\d · ]+)/)![1]!.trim().split(' · ').map(Number);
  const drawn = [...css.matchAll(/--text-[a-z0-9]+: ([\d.]+)rem;/g)].map((hit) => Number(hit[1]) * 16); // 출처: DESIGN.md «Typography» — 1rem = 16 px
  expect(drawn).not.toEqual([]);
  for (const size of drawn) expect(named).toContain(size);
});

test('ONE-DESIGN-BASE: no screen writes a text size below 11 px or an odd one of its own', () => {
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((name) => /\.tsx?$/.test(name) && !/\.test\./.test(name));
  const odd = files.flatMap((name) => [...readFileSync(join(src, name), 'utf8').matchAll(/\btext-\[([\d.]+)(px|rem)\]/g)]
    .filter((hit) => hit[2] !== 'px' || !['11', '13'].includes(hit[1]!)).map((hit) => `${name}: ${hit[0]}`));
  expect(odd).toEqual([]);
});

test('LEFT-MENU-CALM-SCROLL: the menu column shows no bar and never moves sideways; other places get the thin bar', () => {
  const calm = css.match(/^\.calm-scroll \{([^}]*)\}/m)![1]!;
  expect(calm).toMatch(/overflow: hidden auto;/);
  expect(calm).toMatch(/scrollbar-width: none;/);
  expect(css).toMatch(/@layer base \{\s*\* \{ scrollbar-width: thin; \}/);
  // Chromium leaves ::-webkit-scrollbar aside where scrollbar-color is set: only one of the two draws our bars.
  expect(css).toMatch(/scrollbar-color: color-mix/);
  expect(css).not.toContain('::-webkit-scrollbar');
});
