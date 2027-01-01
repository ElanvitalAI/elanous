import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Glob } from 'bun';
import { appPage } from './app-page';

const SRC = join(import.meta.dir, '..');
const START = /\(?\s*[`'"]\/(?!app[/`'"?#$]|v1\/|\/)/u.source;
/** A full load (or a plain link) of a page of this site that leaves «/app» out. */
const BARE = new RegExp(String.raw`(?:location\.(?:assign|replace)\s*|window\.open\s*|location(?:\.href)?\s*=\s*|<a\b[^>]*?\bhref=\{?\s*)${START}`, 'gu');
/** `<Link>` adds «/app» itself: written there too, it is doubled. */
const DOUBLED = /<Link\b[^>]*?\bhref=\{?\s*[`'"]\/app\//gu;

const bare = (source: string): string[] => [...source.matchAll(BARE), ...source.matchAll(DOUBLED)].map((hit) => hit[0].replace(/\s+/gu, ' '));

describe('the address of a page of the app', () => {
  test('has the folder of the app once, and a slash before the question mark', () => {
    expect(appPage('/bots/detail?id=x&secretary=1')).toBe('/app/bots/detail/?id=x&secretary=1');
    expect(appPage('/design?project=a/b')).toBe('/app/design/?project=a/b');
    expect(appPage('/chat')).toBe('/app/chat/');
    expect(appPage('/settings#keys')).toBe('/app/settings/#keys');
    expect(appPage('/app/chat/?project=p')).toBe('/app/chat/?project=p');
    expect(appPage('/apps')).toBe('/app/apps/');
  });

  test('the check sees the ways a page is loaded, and leaves right ones alone', () => {
    for (const wrong of ['window.location.assign(`/bots/detail?id=${id}`)', "location.replace('/chat')", 'window.location.href = "/rooms"', '<a className="x" href="/scraps">', "window.open('/apps')", '<Link href="/app/chat/">']) expect(bare(wrong)).toHaveLength(1);
    for (const right of ["location.assign('/app/chat/')", 'location.assign(`/app${to}`)', '<a href={`/v1/organs/x`}>', '<Link href="/bots">', '<Link href="/apps">', "window.open('', '_blank')", "location.assign('//cdn')"]) expect(bare(right)).toEqual([]);
  });

  test('no screen loads a page of the app without its folder', () => {
    const wrong: string[] = [];
    for (const file of new Glob('**/*.{ts,tsx}').scanSync(SRC)) {
      if (/\.test\.tsx?$/u.test(file)) continue;
      for (const hit of bare(readFileSync(join(SRC, file), 'utf8'))) wrong.push(`${file}: ${hit}`);
    }
    expect(wrong).toEqual([]);
  });
});
