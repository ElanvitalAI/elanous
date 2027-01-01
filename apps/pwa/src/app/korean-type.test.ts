import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { MAX_MUX_FRAME_BYTES } from '../../../../src/relay/mux';
import { PHONE_FONT } from '../lib/phone-font';

const app = import.meta.dir;
const read = (name: string) => readFileSync(resolve(app, name), 'utf8');
const css = read('pretendard.css');
const globals = read('globals.css');
const layout = read('layout.tsx');
const faces = [...read('fonts/pretendard-pieces.css').matchAll(/@font-face\s*\{([^}]+)\}/g)].map((found) => found[1]!);
// The first family has a name of its own, so that the phone app can wait for it (lib/phone-font.ts).
const first = css.match(/:root\s*\{\s*--app-face:\s*([^;]+);\s*\}/)![1];
const stack = globals.match(/--font-sans:\s*([^;]+);/)![1].replace('var(--app-face)', first);
const fallback = '-apple-system, BlinkMacSystemFont, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", system-ui, sans-serif';

describe('APP-KOREAN-TYPE-PRETENDARD', () => {
  test('C1: app imports a local variable face as the first family without a preload', () => {
    expect(layout).toContain("import './pretendard.css';");
    expect(stack).toBe(`"Pretendard Variable", ${fallback}`);
    expect(css).toContain("@import './fonts/pretendard-pieces.css';");
    const files = faces.map((face) => {
      expect(face).toMatch(/^font-family:"Pretendard Variable";font-style:normal;font-weight:45 920;font-display:swap;/);
      const bytes = readFileSync(resolve(app, 'fonts', face.match(/src:url\('(\.\/pieces\/[\w.]+\.woff2)'\) format\('woff2'\)/)![1]!));
      expect(bytes.subarray(0, 4).toString()).toBe('wOF2');
      expect(bytes.readUInt32BE(8)).toBe(bytes.length);
      // MEMBER-PAGE-FONT — each piece fits into one answer of the relay (src/relay/host-connector.ts); the whole file came as 413.
      expect(bytes.length < (MAX_MUX_FRAME_BYTES - 1024) * 0.7).toBe(true);
      return bytes;
    });
    expect(files.length).toBe(readdirSync(resolve(app, 'fonts/pieces')).length);
    expect(layout).not.toContain('rel="preload"');
    expect(layout).not.toMatch(/Pretendard|pretendard.*woff2/);
  });

  test('C1/U1: the pieces together hold every Korean syllable, the single letters, Latin, digits and punctuation', () => {
    const ranges = faces.flatMap((face) => face.match(/unicode-range:(.+)$/)![1]!.split(',')).map((part) => part.slice(2).split('-').map((hex) => Number.parseInt(hex, 16)));
    const missing: string[] = [];
    for (const [from, to] of [[0xac00, 0xd7a3], [0x3131, 0x318e], [0x20, 0x7e]] as const) for (let letter = from; letter <= to; letter++) {
      if (!ranges.some(([low, high]) => letter >= low! && letter <= (high ?? low!))) missing.push(String.fromCharCode(letter));
    }
    expect(missing).toEqual([]);
  });

  test('only a phone app that does not have it yet draws with its own letters', () => {
    expect(css.match(/\[data-phone-app\]:not\(\[data-phone-font\]\)\s*\{([^}]+)\}/)![1].trim()).toBe('--app-face: -apple-system;');
    expect(css.match(/--app-face:/g)).toHaveLength(2);
    expect(css).toContain(`Pretendard Variable ${PHONE_FONT} `);
  });

  test('E1: absent asset still leaves the existing PC fallback list intact', () => {
    // Model a failed face load: the browser continues down this same family list.
    const withoutWebFonts = stack.replace('"Pretendard Variable", ', '');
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
