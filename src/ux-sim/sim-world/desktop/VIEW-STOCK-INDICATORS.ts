import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react');
const { renderToStaticMarkup } = requirePwa('react-dom/server');
const viewModule = '../../../../apps/pwa/src/components/views/GraphRunView.tsx';
const { GraphRunTabPanel, StockViewLauncher } = await import(viewModule);
const { create, act } = requirePwa('react-test-renderer');
import { stockView } from '../../../domains/view-contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'VIEW-STOCK-INDICATORS',
  title: 'Stock indicators from raw OHLCV',
  async run(ctx) {
    const bars = Array.from({ length: 250 }, (_, i) => {
      const close = 100 + i * 0.1 + Math.sin(i * 0.3) * 3;
      return { date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10), open: close, high: close + 1, low: close - 1, close, volume: i + 1 };
    });
    let tree: any;
    await act(async () => { tree = create(createElement(StockViewLauncher)); });
    await act(async () => { tree.root.findByType('button').props.onClick(); });
    await act(async () => { tree.root.findAllByType('input')[0].props.onChange({ target: { value: 'FIXTURE' } }); });
    await act(async () => { await tree.root.findAllByType('input')[1].props.onChange({ target: { files: [{ text: async () => JSON.stringify({ source: 'fixture', bars }) }] } }); });
    const shown = tree.root.findAll((node: any) => node.props['data-stock-indicator'] === 'ma20');
    assert.equal(shown.length, 1);
    assert.equal(shown[0].children.join(''), 'ma20: 124.0060');
    await act(async () => { tree.unmount(); });
    const render = (input: unknown) => renderToStaticMarkup(createElement(GraphRunTabPanel, {
      requests: [{ view: 'stock', params: { tickers: ['FIXTURE'] } }],
      resolveRun: () => null, resolveStock: () => input,
    }));
    const html = render(bars);
    assert.match(html, /data-view-kind="stock"/);
    for (const [name, value] of Object.entries({ ma20: '124.0060', ma60: '121.9670', ma120: '118.9127', bbMiddle: '124.0060', bbUpper: '127.5069', bbLower: '120.5051', rsi14: '50.4385', macd: '-0.0485', macdSignal: '0.3174', macdHistogram: '-0.3659' })) {
      assert.ok(html.includes(`data-stock-indicator="${name}">${name}: ${value}`), `missing ${name}: ${value}`);
    }
    assert.ok(render(bars.slice(0, 1)).includes('insufficient data: need 20 bars'));
    const badHtml = render([{ ...bars[0], close: NaN }]);
    assert.match(badHtml, /role="alert"/);
    assert.ok(badHtml.includes('Invalid OHLCV: invalid or unordered bar'));
    const result = stockView(bars);
    assert.ok(result.ok);
    const x = result.indicators;
    for (const [actual, expected] of [[x.ma20.value, 124.0060], [x.ma60.value, 121.9670], [x.ma120.value, 118.9127], [x.bb.upper.value, 127.5069], [x.bb.lower.value, 120.5051], [x.rsi14.value, 50.4385], [x.macd.line.value, -0.0485], [x.macd.signal.value, 0.3174], [x.macd.histogram.value, -0.3659]] as const) assert.ok(actual !== null && Math.abs(actual - expected) < 0.00005);
    assert.deepEqual(stockView(bars.map(b => ({ ...b, providerIndicator: -1 }))), result);
    assert.equal(result.weekly[0]?.date, '2024-01-01');
    assert.equal(result.weekly[0]?.volume, 28);
    const short = stockView(bars.slice(0, 1)); assert.ok(short.ok); assert.equal(short.indicators.ma20.value, null); assert.ok(short.indicators.ma20.reason);
    const invalid = stockView([{ ...bars[0], close: NaN }]); assert.ok(!invalid.ok); assert.ok(!invalid.error.includes('\n'));
    ctx.recorder.event('stock.indicators', { bars: bars.length, weekly: result.weekly.length });
    return { ok: true };
  },
}];
