import { PICK_PASSWORD_FUNCTION } from "./browser-element-pick";
// DESKTOP-BROWSER-ELEMENT-PICK v1 — styles and source location of a picked element. Expected values are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { pickAttachmentText } from './browser-agent-actions';
import {
  isDevServerUrl,
  PICK_SOURCE_FUNCTION,
  PICK_STYLES_FUNCTION,
  pickDesignLines,
  resolvePickSource,
  sourceFromReactStack,
  sourcePathFromUrl,
  splitLocation,
} from './browser-element-pick';

describe('dev server detection', () => {
  // 출처: graphs/policies/desktop-browser.yaml pick.dev_hosts (copied for this test only)
  const RULES = { devHosts: ['localhost', '127.0.0.1', '0.0.0.0'] };
  test('local hosts on http(s) only', () => {
    expect(isDevServerUrl('http://localhost:5173/', RULES)).toBe(true);
    expect(isDevServerUrl('https://127.0.0.1:3000/x', RULES)).toBe(true);
    expect(isDevServerUrl('https://example.com/', RULES)).toBe(false);
    expect(isDevServerUrl('about:blank', RULES)).toBe(false);
  });
});

describe('source location', () => {
  test('«file:line:col» values split', () => {
    expect(splitLocation('src/components/Button.tsx:12:7')).toEqual({ file: 'src/components/Button.tsx', line: 12, column: 7 });
    expect(splitLocation('src/App.vue:3')).toEqual({ file: 'src/App.vue', line: 3 });
    expect(splitLocation('src/App.tsx')).toEqual({ file: 'src/App.tsx' });
  });

  test('an explicit attribute wins, with separate line/column attributes', () => {
    expect(resolvePickSource({
      attr: { name: 'data-inspector-relative-path', value: 'src/Hero.tsx', line: '40', column: '9' },
      reactSource: { fileName: '/abs/src/Other.tsx', lineNumber: 1 },
    })).toEqual({ file: 'src/Hero.tsx', line: 40, column: 9, via: 'data-inspector-relative-path' });
    expect(resolvePickSource({ attr: { name: 'data-sentry-source-file', value: 'page.tsx' } })).toEqual({ file: 'page.tsx', via: 'data-sentry-source-file' });
  });

  test('React ≤18 _debugSource, then Vue __file, then Svelte meta', () => {
    expect(resolvePickSource({ reactSource: { fileName: '/home/me/app/src/Button.jsx', lineNumber: 8, columnNumber: 5 } }))
      .toEqual({ file: '/home/me/app/src/Button.jsx', line: 8, column: 5, via: 'react-source' });
    expect(resolvePickSource({ vueFile: '/home/me/app/src/components/Card.vue' })).toEqual({ file: '/home/me/app/src/components/Card.vue', via: 'vue-file' });
    expect(resolvePickSource({ svelte: { file: 'src/routes/+page.svelte', line: 3, column: 1 } })).toEqual({ file: 'src/routes/+page.svelte', line: 3, column: 1, via: 'svelte-meta' });
    expect(resolvePickSource({})).toBeNull();
    expect(resolvePickSource(null)).toBeNull();
  });

  test('React 19 _debugStack: the first project frame (Vite URL, webpack-internal) — library frames skipped', () => {
    const vite = [
      'Error: react-stack-top-frame',
      '    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1a2b:250:30)',
      '    at App (http://localhost:5173/src/App.tsx?t=1764800000000:21:7)',
      '    at renderWithHooks (http://localhost:5173/node_modules/.vite/deps/react-dom_client.js?v=1a2b:5000:22)',
    ].join('\n');
    expect(sourceFromReactStack(vite)).toEqual({ file: 'src/App.tsx', line: 21, column: 7, via: 'react-stack', approximate: true });
    const next = [
      'Error: react-stack-top-frame',
      '    at Page (webpack-internal:///(app-pages-browser)/./app/pricing/page.tsx:34:96)',
    ].join('\n');
    expect(sourceFromReactStack(next)).toEqual({ file: 'app/pricing/page.tsx', line: 34, column: 96, via: 'react-stack', approximate: false });
    expect(sourceFromReactStack('Error: x\n    at a (http://localhost:3000/_next/static/chunks/app.js:1:1)')).toBeNull();
  });

  test('bundler URLs → project paths; libraries and chunks → null', () => {
    expect(sourcePathFromUrl('http://localhost:5173/@fs/Users/me/app/src/Card.tsx?v=3')).toBe('/Users/me/app/src/Card.tsx');
    expect(sourcePathFromUrl('webpack-internal:///./src/index.js')).toBe('src/index.js');
    expect(sourcePathFromUrl('http://localhost:5173/node_modules/react/index.js')).toBeNull();
    expect(sourcePathFromUrl('http://localhost:3000/api/data')).toBeNull();
  });
});

describe('attachment', () => {
  test('source and styles lines join the pick text', () => {
    expect(pickDesignLines({ color: 'rgb(255, 255, 255)', 'background-color': 'rgb(47, 111, 235)' }, { file: 'src/App.tsx', line: 21, column: 7, via: 'react-stack', approximate: true }))
      .toEqual(['source: src/App.tsx:21:7 (via react-stack, line approximate)', 'styles: color: rgb(255, 255, 255); background-color: rgb(47, 111, 235)']);
    expect(pickDesignLines(undefined, null)).toEqual([]);
    const text = pickAttachmentText({
      selector: 'button.cta', outerHTML: '<button class="cta">Buy</button>', rect: { x: 1, y: 2, width: 80, height: 32 },
      text: 'Buy', url: 'http://localhost:5173/', title: 'Shop',
      styles: { 'font-size': '16px' }, source: { file: 'src/Hero.tsx', line: 40, via: 'data-source' },
    });
    expect(text).toBe('[Picked element] http://localhost:5173/\nselector: button.cta\nbox: 1,2 80×32\ntext: Buy\nsource: src/Hero.tsx:40 (via data-source)\nstyles: font-size: 16px\n```html\n<button class="cta">Buy</button>\n```\n');
  });

  test('page functions read React fibers, Vue instances and Svelte meta, and only read', () => {
    expect(PICK_SOURCE_FUNCTION).toContain("k.startsWith('__reactFiber$')");
    expect(PICK_SOURCE_FUNCTION).toContain('_debugSource');
    expect(PICK_SOURCE_FUNCTION).toContain('_debugStack');
    expect(PICK_SOURCE_FUNCTION).toContain('__vueParentComponent');
    expect(PICK_SOURCE_FUNCTION).toContain('__svelte_meta');
    expect(PICK_STYLES_FUNCTION).toContain('getComputedStyle(el)');
    for (const fn of [PICK_SOURCE_FUNCTION, PICK_STYLES_FUNCTION]) expect(fn).not.toMatch(/setAttribute|\.style\.|innerHTML\s*=/);
  });
});

describe('password pick protection', () => {
  test('refuses password fields and containers containing them', () => {
    const check = (node: object) => (eval(`(${PICK_PASSWORD_FUNCTION})`) as (this: object) => boolean).call(node);
    expect(check({ nodeType: 1, matches: (s: string) => s === 'input[type="password"]', querySelector: () => null })).toBe(true);
    expect(check({ nodeType: 1, matches: () => false, querySelector: () => ({}) })).toBe(true);
    expect(check({ nodeType: 1, matches: () => false, querySelector: () => null })).toBe(false);
    expect(check({ nodeType: 3, parentElement: null })).toBe(true);
  });
});
