import { expect, test } from 'bun:test';
import { DESIGN_BROWSER_LINE, designMainScript, designPageLine, isSafeSelector, parseDesignMainDetail, parseDesignPageLine } from './browser-link';

test('page lines round-trip; anything else is not ours', () => {
  for (const m of [{ kind: 'hello' }, { kind: 'bye' }, { kind: 'highlight', selector: 'main > .card' }, { kind: 'highlight', selector: null }] as const) {
    expect(parseDesignPageLine(designPageLine(m))).toEqual(m);
  }
  expect(parseDesignPageLine('elanous-cells hello')).toBeNull();
  expect(parseDesignPageLine(`${DESIGN_BROWSER_LINE}not json`)).toBeNull();
  expect(parseDesignPageLine(`${DESIGN_BROWSER_LINE}{"kind":"eval","code":"1"}`)).toBeNull();
  expect(parseDesignPageLine(`${DESIGN_BROWSER_LINE}null`)).toBeNull();
});

test('unsafe selectors are refused on both sides', () => {
  for (const bad of ['', '   ', 'a{color:red}', 'a;b', 'a\u0000b', 'x'.repeat(1001), 5, undefined, {}]) {
    expect(isSafeSelector(bad)).toBe(false);
    expect(parseDesignPageLine(designPageLine({ kind: 'highlight', selector: bad as string }))).toBeNull();
    expect(parseDesignMainDetail({ kind: 'selected', selector: bad, dataEl: null, url: 'http://localhost:3000/' })).toBeNull();
  }
  expect(isSafeSelector('[data-el="a.b"] > li:nth-of-type(2)')).toBe(true);
});

test('main → page details: selection needs a web url, a bounded data-el; unknown kinds are dropped', () => {
  expect(parseDesignMainDetail({ kind: 'selected', selector: 'h1', dataEl: 'x.y', url: 'http://localhost:3000/' })).toEqual({ kind: 'selected', selector: 'h1', dataEl: 'x.y', url: 'http://localhost:3000/' });
  expect(parseDesignMainDetail({ kind: 'selected', selector: 'h1', url: 'https://a.test/' })).toEqual({ kind: 'selected', selector: 'h1', dataEl: null, url: 'https://a.test/' });
  expect(parseDesignMainDetail({ kind: 'selected', selector: 'h1', dataEl: null, url: 'javascript:alert(1)' })).toBeNull();
  expect(parseDesignMainDetail({ kind: 'selected', selector: 'h1', dataEl: '', url: 'http://a.test/' })).toBeNull();
  expect(parseDesignMainDetail({ kind: 'selected', selector: 'h1', dataEl: 'd'.repeat(201), url: 'http://a.test/' })).toBeNull();
  expect(parseDesignMainDetail({ kind: 'ready' })).toEqual({ kind: 'ready', browserOpen: false });
  expect(parseDesignMainDetail({ kind: 'ready', browserOpen: true })).toEqual({ kind: 'ready', browserOpen: true });
  expect(parseDesignMainDetail({ kind: 'ready', browserOpen: 'yes' })).toEqual({ kind: 'ready', browserOpen: false });
  expect(parseDesignMainDetail({ kind: 'gone' })).toEqual({ kind: 'gone' });
  expect(parseDesignMainDetail({ kind: 'x' })).toBeNull();
  expect(parseDesignMainDetail('ready')).toBeNull();
});

test('the main→page script carries the message as data: a hostile selector cannot break out', () => {
  const hostile = `'); window.pwned = 1; ('`;
  const script = designMainScript({ kind: 'selected', selector: hostile, dataEl: null, url: 'http://a.test/' });
  const seen: unknown[] = [];
  const win = { pwned: 0, dispatchEvent: (e: { detail: unknown }) => { seen.push(e.detail); return true; } };
  new Function('window', 'CustomEvent', script)(win, class { detail: unknown; constructor(_t: string, i: { detail: unknown }) { this.detail = i.detail; } });
  expect(win.pwned).toBe(0);
  expect(seen).toEqual([{ kind: 'selected', selector: hostile, dataEl: null, url: 'http://a.test/' }]);
});

test('preview cleanup requires null selector and empty properties; targets still require a URL', () => {
  expect(parseDesignPageLine(designPageLine({ kind: 'preview', id: 1, selector: null, properties: {} }))).toEqual({ kind: 'preview', id: 1, selector: null, properties: {} });
  expect(parseDesignPageLine(designPageLine({ kind: 'preview', id: 2, selector: null, properties: { color: 'red' } }))).toBeNull();
  expect(parseDesignPageLine(designPageLine({ kind: 'preview', id: 3, selector: 'button', properties: {} }))).toBeNull();
});
