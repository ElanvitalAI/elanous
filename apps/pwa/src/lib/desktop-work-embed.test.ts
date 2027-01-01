import { describe, expect, test } from 'bun:test';
import { desktopEmbedQuery, desktopWorkActionUrl, isDesktopEmbed, parseDesktopEmbedQuery, revealLabel, samePane, workBadgeLine } from './desktop-work-embed';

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

test('a page loaded inside a pane stays without the menus of the web', () => {
  const pane = { href: 'http://device:1/app/chat/?embed=desktop', search: '?embed=desktop' };
  expect(samePane('/app/chat/?project=a', pane)).toBe('/app/chat/?project=a&embed=desktop');
  expect(samePane(new URL('http://device:1/app/chat/#x'), pane)).toBe('/app/chat/?embed=desktop#x');
  expect(samePane('/app/work/?embed=stage', pane)).toBe('/app/work/?embed=stage');
  expect(samePane('https://example.com/app/chat/', pane)).toBe('https://example.com/app/chat/');
  expect(samePane('/app/chat/', { href: 'http://device:1/app/chat/', search: '' })).toBe('/app/chat/');
});
