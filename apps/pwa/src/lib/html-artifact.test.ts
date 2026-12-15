import { describe, expect, test } from 'bun:test';
import { HTML_PREVIEW_SANDBOX, besideTarget, htmlFrameSrc, htmlHref, htmlName, mcpResultHtmls, paragraphHtmlHref } from './html-artifact';

describe('DESKTOP-HTML-ARTIFACT-WIDGET — pure rules', () => {
  test('the preview sandbox never grants the app origin or top navigation', () => {
    expect(HTML_PREVIEW_SANDBOX).toContain('allow-scripts');
    expect(HTML_PREVIEW_SANDBOX).not.toContain('allow-same-origin');
    expect(HTML_PREVIEW_SANDBOX).not.toContain('allow-top-navigation');
  });
  test('htmlHref: only http(s) addresses whose path ends in .html/.htm', () => {
    expect(htmlHref('https://x.test/r/weekly.html')).toBe('https://x.test/r/weekly.html');
    expect(htmlHref(' http://x.test/a.HTM ')).toBe('http://x.test/a.HTM');
    expect(htmlHref('https://x.test/page')).toBeNull();
    expect(htmlHref('/Users/me/report.html')).toBeNull();
    expect(htmlHref('javascript:alert(1)//.html')).toBeNull();
    expect(htmlHref('file:///tmp/report.html')).toBeNull();
    expect(htmlHref('see https://x.test/a.html')).toBeNull();
  });
  test('htmlFrameSrc: http(s) or the daemon artifact file path only', () => {
    expect(htmlFrameSrc('/v1/artifacts/0123456789abcdef/file')).toBe('/v1/artifacts/0123456789abcdef/file');
    expect(htmlFrameSrc('/v1/artifacts/../../etc/file')).toBeNull();
    expect(htmlFrameSrc('data:text/html,<b>x</b>')).toBeNull();
    expect(htmlFrameSrc('https://x.test/a')).toBe('https://x.test/a');
  });
  test('htmlName: title first · last path part · report.html for an untitled artifact', () => {
    expect(htmlName('https://x.test/r/weekly%20report.html')).toBe('weekly report.html');
    expect(htmlName('/v1/artifacts/0123456789abcdef/file')).toBe('report.html');
    expect(htmlName('https://x.test/r/a.html', ' Customer ')).toBe('Customer');
  });
  test('besideTarget: own file → side panel · web page → desktop side browser / web new tab', () => {
    const origin = 'http://127.0.0.1:7777';
    expect(besideTarget('/v1/artifacts/0123456789abcdef/file', { desktop: true, origin })).toEqual({ kind: 'side-panel' });
    expect(besideTarget('http://127.0.0.1:7777/v1/artifacts/0123456789abcdef/file', { desktop: true, origin })).toEqual({ kind: 'side-panel' });
    // Another page on the app's origin is a web page, not the owner's artifact.
    expect(besideTarget('http://127.0.0.1:7777/reports/weekly.html', { desktop: true, origin }))
      .toEqual({ kind: 'side-browser', url: `elanous://open-in-browser?url=${encodeURIComponent('http://127.0.0.1:7777/reports/weekly.html')}` });
    expect(besideTarget('http://127.0.0.1:7777/reports/weekly.html', { desktop: false, origin }))
      .toEqual({ kind: 'new-tab', url: 'http://127.0.0.1:7777/reports/weekly.html' });
    expect(besideTarget('https://r.test/a.html', { desktop: true, origin }))
      .toEqual({ kind: 'side-browser', url: `elanous://open-in-browser?url=${encodeURIComponent('https://r.test/a.html')}` });
    expect(besideTarget('https://r.test/a.html', { desktop: false, origin })).toEqual({ kind: 'new-tab', url: 'https://r.test/a.html' });
  });
  test('mcpResultHtmls: explicit text/html links only — a search hit or an MCP app ui:// resource is not a report', () => {
    expect(mcpResultHtmls({ content: [{ type: 'resource_link', uri: 'https://r.test/w.html', name: 'w.html', mimeType: 'text/html' }] }))
      .toEqual([{ href: 'https://r.test/w.html', title: 'w.html' }]);
    expect(mcpResultHtmls({ results: [{ url: 'https://r.test/guide/index.html', title: 'Guide' }] })).toEqual([]);
    expect(mcpResultHtmls({ resource: { uri: 'ui://app/main', mimeType: 'text/html;profile=mcp-app' } })).toEqual([]);
    // A search hit that carries a text/html mime is still a search hit.
    expect(mcpResultHtmls({ results: [{ url: 'https://r.test/a.html', mimeType: 'text/html', title: 'Hit' }] })).toEqual([]);
    expect(mcpResultHtmls({ content: [{ type: 'resource', resource: { uri: 'https://r.test/a', mimeType: 'text/html; charset=utf-8' } },
      { type: 'resource_link', uri: 'https://r.test/a', mimeType: 'text/html' }] })).toEqual([{ href: 'https://r.test/a' }]);
  });
  test('paragraphHtmlHref: an autolink or a plain address is the report · a titled link stays a link', () => {
    expect(paragraphHtmlHref({ link: { href: 'https://r.test/w.html', text: 'https://r.test/w.html' } })).toBe('https://r.test/w.html');
    expect(paragraphHtmlHref({ link: { href: 'https://r.test/w.html', text: 'Search result' } })).toBeNull();
    expect(paragraphHtmlHref({ text: 'https://r.test/w.html' })).toBe('https://r.test/w.html');
    expect(paragraphHtmlHref({ text: 'The report is at https://r.test/w.html' })).toBeNull();
    expect(paragraphHtmlHref({})).toBeNull();
  });
});
