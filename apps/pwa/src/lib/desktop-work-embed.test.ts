import { describe, expect, test } from 'bun:test';
import { desktopEmbedQuery, desktopWorkActionUrl, isDesktopEmbed, parseDesktopEmbedQuery, revealLabel, workBadgeLine } from './desktop-work-embed';

describe('DESKTOP-WORK-RIGHT-TAB — the Work page inside the desktop right panel', () => {
  test('embedded only with the shipped ?embed=desktop', () => {
    expect(desktopEmbedQuery()).toEqual({ embed: 'desktop' });
    expect(isDesktopEmbed('?embed=desktop')).toBe(true);
    expect(isDesktopEmbed('?organ=kd&embed=desktop')).toBe(true);
    expect(isDesktopEmbed('?embed=1')).toBe(false);
    expect(isDesktopEmbed('')).toBe(false);
  });

  test('the pack as text (webpack) or as an object (bun) gives the same query; a missing one throws', () => {
    expect(parseDesktopEmbedQuery('version: 1\nwork:\n  query: { embed: desktop }\n')).toEqual({ embed: 'desktop' });
    expect(() => parseDesktopEmbedQuery({ version: 1 })).toThrow('work.query must be a map');
  });

  test('the reveal button names the file manager of the platform', () => {
    expect(revealLabel('MacIntel')).toBe('Reveal in Finder');
    expect(revealLabel('Win32')).toBe('Reveal in Explorer');
    expect(revealLabel('Linux x86_64')).toBe('Show in Folder');
  });

  test('the two navigations and the badge line the desktop reads', () => {
    expect(desktopWorkActionUrl('reveal', '/Users/me/out/booth v2.png')).toBe('elanous-work://reveal?path=%2FUsers%2Fme%2Fout%2Fbooth%20v2.png');
    expect(desktopWorkActionUrl('open', '/tmp/a&b.pdf')).toBe('elanous-work://open?path=%2Ftmp%2Fa%26b.pdf');
    expect(workBadgeLine(2)).toBe('elanous-work-badge 2');
    expect(workBadgeLine(0)).toBe('elanous-work-badge 0');
  });
});
