import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

const app = import.meta.dir;
const read = (name: string) => readFileSync(resolve(app, name), 'utf8');
const css = read('pretendard.css');
const globals = read('globals.css');
const layout = read('layout.tsx');
const face = css.match(/@font-face\s*\{([^}]+)\}/)![1];
const stack = globals.match(/--font-sans:\s*([^;]+);/)![1];
const fallback = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", system-ui, sans-serif';

describe('APP-KOREAN-TYPE-PRETENDARD', () => {
  test('C1: app imports a local variable face after Geist without a preload', () => {
    expect(layout).toContain("import './pretendard.css';");
    expect(stack).toBe(`var(--font-geist), "Pretendard Variable", ${fallback}`);
    expect(face).toMatch(/font-family:\s*"Pretendard Variable"\s*;/);
    expect(face).toMatch(/font-display:\s*swap\s*;/);
    expect(face).toMatch(/font-weight:\s*45 920\s*;/);
    expect(face).toMatch(/font-style:\s*normal\s*;/);
    const src = face.match(/src:\s*url\(['"]([^'"]+)['"]\)\s*format\(['"]woff2['"]\)/)![1];
    expect(src.startsWith('./fonts/')).toBe(true);
    expect(src.endsWith('.woff2')).toBe(true);
    const bytes = readFileSync(resolve(app, src));
    expect(bytes.subarray(0, 4).toString()).toBe('wOF2');
    expect(bytes.readUInt32BE(8)).toBe(bytes.length);
    // Only Geist is explicitly preloaded. CSS is the sole Pretendard reference.
    expect(layout.match(/<link\b[^>]*rel="preload"[^>]*>/g)).toEqual([
      '<link rel="preload" href={GEIST_LATIN} as="font" type="font/woff2" crossOrigin="" />',
    ]);
    expect(layout).not.toMatch(/Pretendard|pretendard.*woff2/);
  });

  test('C1/U1: the entire declared Unicode set is exactly the five Korean blocks', () => {
    const declaration = face.match(/unicode-range:\s*([^;]+);/)![1];
    const ranges = declaration.split(',').map((part) => {
      const match = part.trim().match(/^U\+([0-9A-F]+)-([0-9A-F]+)$/i)!;
      expect(match).not.toBeNull();
      return [parseInt(match[1], 16), parseInt(match[2], 16)];
    });
    expect(ranges).toEqual([
      [0x1100, 0x11ff], [0x3130, 0x318f], [0xa960, 0xa97f],
      [0xac00, 0xd7a3], [0xd7b0, 0xd7ff],
    ]);
    const selects = (code: number) => ranges.some(([start, end]) => code >= start && code <= end);
    for (const char of '한글ᄀㄱꥠힰ') expect(selects(char.codePointAt(0)!)).toBe(true);
    for (const char of 'English 0123456789.,!?—“”()，。') expect(selects(char.codePointAt(0)!)).toBe(false);
  });

  test('E1: absent asset still leaves the existing PC fallback list intact', () => {
    // Model a failed face load: the browser continues down this same family list.
    const withoutWebFonts = stack.replace('var(--font-geist), "Pretendard Variable", ', '');
    expect(withoutWebFonts).toBe(fallback);
  });

  test('C3: the complete OFL and pinned provenance accompany the font', () => {
    const license = read('fonts/Pretendard-LICENSE.txt');
    expect(license).toContain('Copyright (c) 2021, Kil Hyung-jin');
    expect(license).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(license).toContain('TERMINATION');
    expect(license).toContain('DISCLAIMER');
    const notices = read('../../../../THIRD_PARTY_NOTICES.md');
    expect(notices).toContain('`pretendard` 1.3.9');
    expect(notices).toContain('https://registry.npmjs.org/pretendard/-/pretendard-1.3.9.tgz');
    expect(notices).toContain('Pretendard-LICENSE.txt');
  });

  test('C2: terminal and mono CSS rules retain their pre-change bytes', () => {
    const rules = [...globals.matchAll(/[^{}]*\{[^{}]*\}/g)]
      .map(([rule]) => rule)
      .filter((rule) => rule.includes('JetBrainsMono Nerd Font') || rule.includes('--font-mono'))
      .join('\n');
    // SHA-256 of these rules from the parent commit, before adding Pretendard.
    expect(createHash('sha256').update(rules).digest('hex'))
      .toBe('5a3c4098d8a5289c504643c253aa6645cb507ed01a003afa093d371f1f99e8ba');
  });
});
