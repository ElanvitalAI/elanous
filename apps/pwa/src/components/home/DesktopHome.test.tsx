import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { GraphKindUsagePanel } from './DesktopHome';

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
