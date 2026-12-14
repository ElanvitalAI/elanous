// ⭐P2 (capture substrate) — TuiMirrorView SSR smoke test. The PWA
// component-test harness is SSR-static (renderToStaticMarkup · effects do
// NOT run), so this covers the render surface (empty state · a11y labels),
// NOT the useEffect WS lifecycle. The connect/teardown wiring mirrors
// XtermView's proven pattern (unsubscribe→close, now try/finally-hardened);
// its pure halves (reducer · prune · stripAnsi) are unit-tested in
// tui-observe.test.ts.

import { describe, expect, test, mock } from 'bun:test';
import { restoreModuleMocksAfterAll } from '@/lib/testing/restore-module-mocks';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { act, type ReactElement } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { JSDOM } from 'jsdom';

// Mock the DaemonProvider hook so the SSR pass doesn't reach a real client.
// Effects don't fire under SSR, so connectAcp is never called here.
// R-TST23 — 아래 mock.module 은 프로세스 전역이다. 원본을 잡아 두고 파일 끝에 되돌린다(`@/lib/testing/restore-module-mocks`).
await restoreModuleMocksAfterAll([
  '@/components/providers/DaemonProvider',
], (specifier) => import(specifier));

mock.module('@/components/providers/DaemonProvider', () => ({
  useDaemon: () => ({ client: {}, config: { token: '', baseUrl: '' }, setSessionId: () => {} }),
}));

import { TerminalView, TuiMirrorView, XtermView } from './TerminalView';
import { PtyLiveViewLazy } from './PtyLiveView.lazy.js';
import { TuiMirrorViewLazy } from './TuiMirrorView.lazy.js';

test('mirror lazy boundary is client-only and leaves no server markup', () => {
  expect(renderToStaticMarkup(<TuiMirrorViewLazy sessionId="s1" />)).toBe('');
});

test('attach lazy entry loads TerminalView and forwards its props with attach mode', async () => {
  const source = readFileSync(new URL('./PtyLiveView.lazy.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  let load!: () => Promise<(props: Record<string, unknown>) => ReactElement>;
  let ssr: boolean | undefined;
  const realRequire = createRequire(import.meta.url);
  const module = { exports: {} };
  const requireFixture = (specifier: string) => {
    if (specifier === 'next/dynamic') return { __esModule: true, default: (loader: typeof load, options: { ssr: boolean }) => { load = loader; ssr = options.ssr; return () => null; } };
    if (specifier === './TerminalView') return { TerminalView };
    return realRequire(specifier);
  };
  new Function('require', 'module', 'exports', compiled)(requireFixture, module, module.exports);
  expect(ssr).toBe(false);
  const component = await load();
  const props = { terminal: { id: 'term-a' }, client: {}, onClose: () => {} };
  const element = component(props);
  expect(element.type).toBe(TerminalView);
  expect(element.props).toEqual({ ...props, mode: 'attach' });
});

test('attach lazy boundary executes with the existing loading surface', () => {
  const terminal = { id: 'term-a', kind: 'shell', alive: true, correlationId: '', instance: 'test', sessionId: '', startedAt: 1, accessMode: 'read' as const };
  const client = {
    snapshotTerminal: async () => ({ status: 'success' as const, screen: '' }),
    controlTerminal: async () => ({ status: 'success' as const }),
    sendTerminalText: async () => ({ status: 'success' as const }),
    sendTerminalKey: async () => ({ status: 'success' as const }),
  };
  expect(renderToStaticMarkup(<PtyLiveViewLazy terminal={terminal} client={client} onClose={() => {}} />)).toContain('터미널 연결 중');
});

test('TerminalView own mode preserves the existing terminal surface', () => {
  const props = { sessionId: 's1', terminalId: 'term-a', readOnly: true };
  expect(renderToStaticMarkup(<TerminalView mode="own" {...props} />)).toBe(renderToStaticMarkup(<XtermView {...props} />));
});

test('TerminalView attach mode starts read-only and exposes takeover', () => {
  const terminal = { id: 'term-a', kind: 'shell', alive: true, correlationId: '', instance: 'test', sessionId: '', startedAt: 1, accessMode: 'read' as const };
  const client = {
    snapshotTerminal: async () => ({ status: 'success' as const, screen: '' }),
    controlTerminal: async () => ({ status: 'success' as const }),
    sendTerminalText: async () => ({ status: 'success' as const }),
    sendTerminalKey: async () => ({ status: 'success' as const }),
  };
  const html = renderToStaticMarkup(<TerminalView mode="attach" terminal={terminal} client={client} onClose={() => {}} />);
  expect(html).toContain('읽기 전용');
  expect(html).toContain('takeover');
  expect(html).toContain('term-a 화면');
});

test('attach mode changes the real Ghostty input permission on takeover and release', async () => {
  const dom = new JSDOM('<div></div>', { url: 'http://device.test/' });
  const previousAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  const previousDocument = (globalThis as { document?: unknown }).document;
  const previousFetch = globalThis.fetch;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as { document?: unknown }).document = dom.window.document;
  globalThis.fetch = (() => Promise.reject(new Error('offline test boundary'))) as unknown as typeof fetch;
  dom.window.HTMLCanvasElement.prototype.getContext = (() => null) as typeof dom.window.HTMLCanvasElement.prototype.getContext;
  const host = dom.window.document.createElement('div');
  const terminal = { id: 'term-real', kind: 'shell', alive: true, correlationId: '', instance: 'test', sessionId: '', startedAt: 1, accessMode: 'read' as const };
  const client = {
    snapshotTerminal: async () => ({ status: 'success' as const, screen: 'ready' }),
    controlTerminal: async () => ({ status: 'success' as const }),
    sendTerminalText: async () => ({ status: 'success' as const }),
    sendTerminalKey: async () => ({ status: 'success' as const }),
  };
  let view: ReactTestRenderer | undefined;
  try {
    await act(async () => {
      view = create(<TerminalView mode="attach" terminal={terminal} client={client} onClose={() => {}} />, {
        createNodeMock: (element) => (element.props as Record<string, unknown>)['aria-label'] === `${terminal.id} 화면` ? host : null,
      });
    });
    const input = host.querySelector('textarea');
    expect(input).not.toBeNull();
    expect(input?.readOnly).toBe(true);
    await act(async () => view!.root.findAllByType('button').find((button) => button.props.children === 'takeover')?.props.onClick());
    expect(input?.readOnly).toBe(false);
    await act(async () => view!.root.findAllByType('button').find((button) => button.props.children === 'release')?.props.onClick());
    expect(input?.readOnly).toBe(true);
  } finally {
    if (view) await act(async () => view!.unmount());
    globalThis.fetch = previousFetch;
    dom.window.close();
    if (previousAct === undefined) delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
    else (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = previousAct;
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = previousDocument;
  }
});

test('TerminalView mirror mode preserves the read-only mirror surface', () => {
  const html = renderToStaticMarkup(<TerminalView mode="mirror" sessionId="s1" />);
  expect(html).toContain('TUI 관측');
  expect(html).toContain('선택한 TUI 화면의 라이브 렌더 프레임');
  expect(html).not.toContain('takeover');
});

describe('TuiMirrorView (SSR)', () => {
  test('renders the empty-state prompt + a11y labels without a live frame', () => {
    const html = renderToStaticMarkup(<TuiMirrorView sessionId="s1" />);
    expect(html).toContain('TUI 관측');
    expect(html).toContain('자기신고 화면 대기 중');
    // Empty state guidance (no frames yet).
    expect(html).toContain('대시보드(elanous)를 실행하면');
    // Accessibility — the live-frame region is labelled.
    expect(html).toContain('선택한 TUI 화면의 라이브 렌더 프레임');
  });
});
