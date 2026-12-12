import { expect, test } from 'bun:test';
import { stockView } from './view-contract';

const bars = Array.from({ length: 250 }, (_, i) => {
  const close = 100 + i * 0.1 + Math.sin(i * 0.3) * 3;
  return { date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10), open: close, high: close + 1, low: close - 1, close, volume: i + 1 };
});
test('stock view computes independent reference indicators for 250 bars', () => {
  const r = stockView(bars); if (!r.ok) throw new Error(r.error);
  const x = r.indicators;
  for (const [actual, expected] of [[x.ma20.value, 124.0060], [x.ma60.value, 121.9670], [x.ma120.value, 118.9127], [x.bb.upper.value, 127.5069], [x.bb.lower.value, 120.5051], [x.rsi14.value, 50.4385], [x.macd.line.value, -0.0485], [x.macd.signal.value, 0.3174], [x.macd.histogram.value, -0.3659]] as const) {
    expect(actual).not.toBeNull(); expect(actual!).toBeCloseTo(expected, 4);
  }
  expect(stockView(bars.map(b => ({ ...b, providerIndicator: 999 })))).toEqual(r);
});
test('weeks start on Monday and aggregate OHLCV', () => {
  const r = stockView(bars.slice(5, 9)); if (!r.ok) throw new Error(r.error);
  expect(r.weekly).toEqual([{ ...bars[5], date: '2024-01-01', high: Math.max(bars[5]!.high, bars[6]!.high), low: Math.min(bars[5]!.low, bars[6]!.low), close: bars[6]!.close, volume: bars[5]!.volume + bars[6]!.volume }, { ...bars[7], date: '2024-01-08', high: Math.max(bars[7]!.high, bars[8]!.high), low: Math.min(bars[7]!.low, bars[8]!.low), close: bars[8]!.close, volume: bars[7]!.volume + bars[8]!.volume }]);
});
test('insufficient and malformed input produce reasons without throwing', () => {
  const r = stockView(bars.slice(0, 10)); if (!r.ok) throw new Error(r.error);
  for (const v of [r.indicators.ma20, r.indicators.ma60, r.indicators.ma120, r.indicators.bb.upper, r.indicators.rsi14, r.indicators.macd.line, r.indicators.macd.signal]) { expect(v.value).toBeNull(); expect(v.reason).toContain('insufficient'); }
  expect(stockView([{ ...bars[0], close: NaN }])).toEqual({ ok: false, error: 'Invalid OHLCV: invalid or unordered bar' });
  expect(stockView(null)).toEqual({ ok: false, error: 'Invalid OHLCV: expected an array' });
});

 test('stock tab dispatch renders raw adapter bars and preserves graph dispatch', async () => {
  const { createRequire } = await import('node:module');
  const requirePwa = createRequire(new URL('../../apps/pwa/package.json', import.meta.url));
  const { createElement } = requirePwa('react');
  const { renderToStaticMarkup } = requirePwa('react-dom/server');
  const viewModule = '../../apps/pwa/src/components/views/GraphRunView.tsx';
  const { GraphRunTabPanel } = await import(viewModule);
  const open = { view: 'stock', params: { tickers: ['FIXTURE'] } };
  const html = renderToStaticMarkup(createElement(GraphRunTabPanel, { requests: [open], resolveRun: () => null, resolveStock: () => bars }));
  expect(html).toContain('data-view-kind="stock"');
  expect(html).toContain('data-stock-indicator="ma20">ma20: 124.0060');
  expect(html).toContain('data-stock-indicator="rsi14">rsi14: 50.4385');
  const graph = { graph: 'fixture', runId: 'run', done: false, nodes: [{ id: 'one', state: 'running' }], edges: [] };
  const graphHtml = renderToStaticMarkup(createElement(GraphRunTabPanel, { requests: [{ view: 'graph-run', params: { runId: 'run' } }], resolveRun: () => graph }));
  expect(graphHtml).toContain('data-view-kind="graph-run"');
  expect(graphHtml).toContain('data-graph-node="one"');
 });

test('stock launcher passes a provider OHLCV JSON file to the active view', async () => {
  const { createRequire } = await import('node:module');
  const requirePwa = createRequire(new URL('../../apps/pwa/package.json', import.meta.url));
  const { createElement } = requirePwa('react');
  const { create, act } = requirePwa('react-test-renderer');
  const viewModule = '../../apps/pwa/src/components/views/GraphRunView.tsx';
  const { StockViewLauncher } = await import(viewModule);
  let tree: any;
  await act(async () => { tree = create(createElement(StockViewLauncher)); });
  await act(async () => { tree.root.findByType('button').props.onClick(); });
  await act(async () => { tree.root.findAllByType('input')[0].props.onChange({ target: { value: 'FIXTURE' } }); });
  await act(async () => { await tree.root.findAllByType('input')[1].props.onChange({ target: { files: [{ text: async () => JSON.stringify({ source: 'provider', bars }) }] } }); });
  expect(tree.root.findByProps({ 'data-stock-indicator': 'ma20' }).children.join('')).toBe('ma20: 124.0060');
  await act(async () => { tree.root.findAllByType('input')[0].props.onChange({ target: { value: 'OTHER' } }); });
  expect(tree.root.findAllByProps({ 'data-stock-indicator': 'ma20' })).toHaveLength(0);
  let finish!: (text: string) => void;
  let pending!: Promise<void>;
  await act(async () => { pending = tree.root.findAllByType('input')[1].props.onChange({ target: { files: [{ text: () => new Promise<string>(resolve => { finish = resolve; }) }] } }); });
  await act(async () => { tree.root.findAllByType('input')[0].props.onChange({ target: { value: 'NEW' } }); });
  await act(async () => { finish(JSON.stringify(bars)); await pending; });
  expect(tree.root.findAllByProps({ 'data-stock-indicator': 'ma20' })).toHaveLength(0);
  await act(async () => { await tree.root.findAllByType('input')[1].props.onChange({ target: { files: [{ text: async () => 'null' }] } }); });
  expect(tree.root.findByProps({ role: 'alert' }).children.join('')).toBe('Invalid OHLCV: expected an array');
  await act(async () => { tree.unmount(); });
});
