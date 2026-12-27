import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { DesktopHome, GraphKindUsagePanel } from './DesktopHome';

test('renders graph kinds and hidden decisions', () => {
  const html = renderToStaticMarkup(<GraphKindUsagePanel usage={{ unreadable: 0, runs: [{
    graphId: 'sample', runId: 'run', kindDistribution: { counts: { llm: 1, code: 2, decision: 0, verify: 1, human: 0 }, other: { gate: 1 } },
    kindUsage: { total: 5, hiddenDecision: { detected: true, branches: [{ from: 'check', to: 'retry' }] } },
  }] }} />);
  expect(html).toContain('llm 1 · code 2 · decision 0 · verify 1 · human 0');
  expect(html).toContain('other: gate 1');
  expect(html).toContain('conditional branch without decision node (check → retry)');
});

test('handles missing usage, unavailable distribution and unreadable runs', () => {
  expect(renderToStaticMarkup(<GraphKindUsagePanel />)).toBe('');
  const html = renderToStaticMarkup(<GraphKindUsagePanel usage={{ unreadable: 1, error: 'unavailable', runs: [{
    graphId: 'sample', runId: 'run', kindDistribution: null,
    kindUsage: { total: 1, hiddenDecision: { detected: false, branches: [] } },
  }] }} />);
  expect(html).toContain('Graph run source unavailable.');
  expect(html).toContain('Some graph runs could not be read.');
  expect(html).toContain('kind distribution unavailable');
  expect(html).not.toContain('conditional branch without decision node');
});

function withDomGlobals<T>(fn: () => Promise<T>): Promise<T> {
  const g = globalThis as unknown as {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
    window?: unknown;
    navigator?: unknown;
  };
  const prevAct = g.IS_REACT_ACT_ENVIRONMENT;
  const prevWindow = g.window;
  const prevNavigator = g.navigator;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  if (!g.window) {
    g.window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: () => {},
      removeEventListener: () => {},
      location: { hash: '' },
    };
  }
  if (!g.navigator) g.navigator = { userAgent: 'bun-test' };
  return fn().finally(() => {
    g.IS_REACT_ACT_ENVIRONMENT = prevAct;
    g.window = prevWindow;
    g.navigator = prevNavigator;
  });
}

test('first connection refused runs doctor and shows Can\'t reach Elanous instead of staying on loading', async () => {
  await withDomGlobals(async () => {
    let rejectHome!: (reason: unknown) => void;
    const client = {
      fetchJson: (path: string) => {
        if (path.startsWith('/v1/desktop/home')) {
          return new Promise((_, reject) => { rejectHome = reject; });
        }
        return Promise.reject(new Error('connection refused'));
      },
    };
    const daemon = {
      client,
      sessionId: 's1',
      daemonAvailable: false,
      config: { baseUrl: 'http://127.0.0.1:8543', token: '', provider: '' },
      setConfig: () => {},
      setSessionId: () => {},
    } as unknown as NonNullable<import('react').ContextType<typeof DaemonContext>>;

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(createElement(DaemonContext.Provider, { value: daemon }, createElement(DesktopHome)));
    });
    try {
      const healthText = () => tree.root.findByProps({ 'aria-label': 'Health' })
        .findAllByType('span')
        .map((span) => span.children.filter((c): c is string => typeof c === 'string').join(''))
        .filter(Boolean)
        .join(' | ');

      const healthDots = () => tree.root.findByProps({ 'aria-label': 'Health' })
        .findAll((node) => typeof node.props?.['data-elanous-status'] === 'string')
        .map((node) => node.props['data-elanous-status'] as string);

      expect(healthText()).toBe('Looking at what is going on…');
      expect(healthDots()).toEqual(['idle']);

      await act(async () => {
        rejectHome(new Error('connection refused'));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(healthText()).toBe("Can't reach Elanous");
      expect(healthDots()).toEqual(['need']);
    } finally {
      await act(async () => tree.unmount());
    }
  });
});
