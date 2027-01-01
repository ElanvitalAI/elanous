import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QualityBoard } from './QualityBoard';
import { graphRunFeedList } from '../../../../../src/nexus/api/graph-run-feed';

const result = { verdict: 'good', why: 'Measured', unmeasured: ['unsteady'], steps: {
  findings: { status: 'good', why: 'No findings', n: 0 }, tested: { status: 'bad', why: 'Missing coverage', n: 2 },
  breaks: { status: 'good', why: 'No breaks', n: 0 }, unsteady: { status: 'unmeasured', why: 'No samples' },
} };
function runs(count: number) {
  return Array.from({ length: count }, (_, i) => ({ graphId: 'g', runId: String(i), status: 'done', nodes: [
    { nodeId: 'q', ok: true, executed: true, exit: 0, output: JSON.stringify({ result }) },
  ], unitCalls: [{ node: 'q', unit: 'quality', version: 1, hash: 'h', childRunId: 'c', exit: 'done', steps: 4 }] })) as any;
}
test('the feed selects the latest quality call and node without ES2023 findLast', () => {
  const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, 'findLast');
  try {
    Object.defineProperty(Array.prototype, 'findLast', { configurable: true, value: undefined });
    const input = runs(1);
    input[0].unitCalls = [
      { node: 'old', unit: 'quality', version: 1 },
      { node: 'q', unit: 'quality', version: 1 },
      { node: 'ignored', unit: 'quality', version: 2 },
    ];
    input[0].nodes = [
      { nodeId: 'q', output: '{broken' },
      { nodeId: 'old', output: '{broken' },
      { nodeId: 'q', output: JSON.stringify({ result }) },
    ];
    expect(graphRunFeedList(input, 'g')[0]?.quality).toEqual({ node: 'q', result });
    expect(graphRunFeedList(input, 'g')[0]?.quality).toEqual({ node: 'q', result });
    input[0].nodes.pop();
    expect(graphRunFeedList(input, 'g')[0]?.quality).toEqual({ node: 'q', result: null });
    input[0].unitCalls = [];
    expect(graphRunFeedList(input, 'g')[0]?.quality).toBeUndefined();
  } finally {
    if (descriptor) Object.defineProperty(Array.prototype, 'findLast', descriptor);
    else Reflect.deleteProperty(Array.prototype, 'findLast');
  }
});

test('the feed selects actual quality@1 outputs, discloses malformed results, and keeps sample counts honest', () => {
  const one = graphRunFeedList(runs(1), 'g');
  expect(one[0]?.quality?.result?.steps.tested.why).toBe('Missing coverage');
  const other = runs(1); other[0].unitCalls[0].version = 2;
  expect(graphRunFeedList(other, 'g')[0]?.quality).toBeUndefined();
  const broken = runs(1); broken[0].nodes[0].output = '{broken';
  expect(graphRunFeedList(broken, 'g')[0]?.quality?.result).toBeNull();
  const html9 = renderToStaticMarkup(createElement(QualityBoard, { runs: graphRunFeedList(runs(9), 'g') }));
  expect(html9).toContain('Fewer than ten points (9)');
  expect(html9).toContain('Fewer than ten points (0)');
  const html10 = renderToStaticMarkup(createElement(QualityBoard, { runs: graphRunFeedList(runs(10), 'g'), unreadable: 1 }));
  expect(html10).not.toContain('Fewer than ten points (10)');
  expect(html10).toContain('Fewer than ten points (0)');
  expect(html10).toContain('trends are incomplete');
  const bad = renderToStaticMarkup(createElement(QualityBoard, { runs: graphRunFeedList(broken, 'g') }));
  expect(bad).toContain('Quality result could not be read');
});
