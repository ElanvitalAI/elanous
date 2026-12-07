// DESKTOP-CHAT-RICH-WIDGETS round 2 — the found-values card: render contract (static markup) and clicks (test renderer).
import { afterEach, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { foundValuesFromOutput } from '@/lib/found-values';
import { CaptureCrop, FoundValuesCard, ValueChips } from './FoundValues';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
const originalClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
afterEach(async () => {
  if (tree) await act(async () => tree!.unmount());
  tree = undefined;
  if (originalClipboard) Object.defineProperty(globalThis.navigator, 'clipboard', originalClipboard);
  else delete (globalThis.navigator as { clipboard?: unknown }).clipboard;
});

const found = foundValuesFromOutput({
  capture: { src: 'https://cdn.example.com/shot.png', width: 1280, height: 2000 },
  source: { url: 'https://expo.example.com/booths', title: 'Booth prices' },
  values: [
    { kind: 'price', label: 'Booth 3x3m', value: '₩2,400,000', box: { x: 600, y: 900, w: 180, h: 28 } },
    { kind: 'table', label: 'Options', rows: [['Option', 'Price'], ['LED', '45,000']] },
    ...['a', 'b', 'c', 'd', 'e'].map((v) => ({ kind: 'text', value: v })),
  ],
})!;

type Node = { children: Array<string | Node> };
const label = (n: Node): string => n.children.map((c) => (typeof c === 'string' ? c : label(c))).join('');

describe('FoundValuesCard', () => {
  test('key region crop · six chips then «+1 more» · table chip closed · source line', () => {
    const html = renderToStaticMarkup(<FoundValuesCard found={found} />);
    expect(html).toContain('data-elanous-capture-crop="region"');
    expect(html).toContain('aspect-ratio:212 / 120');
    expect(html).toContain('Show the whole capture');
    expect(html.match(/data-elanous-value-chip="/g)?.length).toBe(6);
    expect(html).toContain('+1 more');
    expect(html).toContain('₩2,400,000');
    expect(html).not.toContain('data-elanous-value-table');
    expect(html).toContain('data-elanous-found-source="expo.example.com"');
  });

  test('no capture → chips only; capture without a size → the top strip until the picture says its size', () => {
    const html = renderToStaticMarkup(<FoundValuesCard found={{ chips: [{ kind: 'date', value: '2027-01-04' }] }} />);
    expect(html).not.toContain('data-elanous-capture-crop');
    expect(html).toContain('2027-01-04');
    const noSize = renderToStaticMarkup(<CaptureCrop src="https://cdn.example.com/a.png" chips={found.chips} alt="x" />);
    expect(noSize).toContain('data-elanous-capture-crop="top"');
    expect(noSize).toContain('Show the whole capture');
  });

  test('clicks: whole capture is explicit · copy says Copied only when the clipboard took it · table chip opens the rows as a sheet', async () => {
    await act(async () => { tree = create(<CaptureCrop src="https://cdn.example.com/a.png" chips={found.chips} width={1280} height={2000} alt="x" />); });
    const crop = () => tree!.root.findAll((n) => n.props['data-elanous-capture-crop'] !== undefined)[0]!.props['data-elanous-capture-crop'];
    expect(crop()).toBe('region');
    await act(async () => tree!.root.findByProps({ 'data-elanous-capture-whole': '' }).props.onClick());
    expect(crop()).toBe('whole');
    await act(async () => tree!.unmount());

    const copied: string[] = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText: async (v: string) => { copied.push(v); } } });
    await act(async () => { tree = create(<ValueChips chips={found.chips} />); });
    const chip = (kind: string) => tree!.root.findAll((n) => n.type === 'button' && n.props['data-elanous-value-chip'] === kind)[0]!;
    await act(async () => { await chip('price').props.onClick(); });
    expect([copied, label(chip('price') as unknown as Node)]).toEqual([['₩2,400,000'], 'Booth 3x3mCopied']);

    Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: undefined });
    await act(async () => { await tree!.root.findAll((n) => n.type === 'button' && n.props['data-elanous-value-chip'] === 'text')[0]!.props.onClick(); });
    expect(label(tree!.root.findAll((n) => n.type === 'button' && n.props['data-elanous-value-chip'] === 'text')[0]! as unknown as Node)).toBe('ValueCopy failed');

    expect(tree!.root.findAll((n) => n.props['data-elanous-value-table'] !== undefined)).toEqual([]);
    await act(async () => { chip('table').props.onClick(); });
    const table = tree!.root.findAll((n) => n.props['data-elanous-value-table'] !== undefined);
    expect(table.length).toBe(1);
    expect(table[0]!.findAll((n) => n.props['data-elanous-sheet-name'] === 'Options.tsv').length).toBe(1);
  });
});
