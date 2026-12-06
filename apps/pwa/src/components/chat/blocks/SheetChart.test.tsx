// DESKTOP-CHAT-RICH-WIDGETS round 2 — chart and check-line render contract (static markup).
import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { editSheet, sheetFromText } from '@/lib/rich-widgets';
import { SheetChart } from './SheetChart';
import { totalsCheckWords } from './SheetWidget';

const textX = (html: string, label: string) => {
  const group = html.split('<g ').find((g) => g.includes(`data-elanous-sheet-bar="${label}"`))!;
  const texts = [...group.matchAll(/<text x="([-\d.]+)"[^>]*text-anchor="(start|end)"[^>]*>([^<]*)<\/text>/g)];
  const path = /<path d="M([-\d.]+),[-\d.]+ h([-\d.]+)/.exec(group)!;
  return { value: texts.at(-1)!, baseline: Number(path[1]), step: Number(path[2]) };
};

describe('SheetChart', () => {
  test('bars: a positive value sits after its data end, a negative one before it (anchored at the end)', () => {
    const s = sheetFromText('Item,Change\nUp,40\nDown,-30\n', 'csv')!;
    const html = renderToStaticMarkup(<SheetChart sheet={s} rows={s.rows} valueColumn={1} big={false} />);
    expect(html).toContain('data-elanous-sheet-chart="bar"');
    const up = textX(html, 'Up');
    const down = textX(html, 'Down');
    expect([up.value[2], up.value[3], down.value[2], down.value[3]]).toEqual(['start', '40', 'end', '-30']);
    // Path = baseline, a straight run of (length − 4), then the 4px round end: bar end = baseline ± (|run| + 4).
    // The positive label starts 4px right of the bar's end; the negative label ends 4px left of it.
    expect(Number(up.value[1]) - up.baseline).toBe(up.step + 4 + 4);
    expect(down.baseline - Number(down.value[1])).toBe(Math.abs(down.step) + 4 + 4);
  });

  test('a date column draws a line; nothing numeric → a one-line note', () => {
    const t = sheetFromText('Day,Visits\n2026-12-01,3\n2026-12-02,5\n', 'csv')!;
    expect(renderToStaticMarkup(<SheetChart sheet={t} rows={t.rows} valueColumn={1} big />)).toContain('data-elanous-sheet-chart="line"');
    expect(renderToStaticMarkup(<SheetChart sheet={t} rows={[]} valueColumn={1} big={false} />)).toContain('No numbers to chart.');
  });
});

describe('totals check line', () => {
  test('matches · does not match · nothing to check · partial check names the skipped column', () => {
    const s = sheetFromText('Item,Qty,Amount\nA,1,10\nB,2,20\nTotal,3,30\n', 'csv')!;
    expect(totalsCheckWords(s, false)).toBe('The totals row matches the rows.');
    const wrong = editSheet(s, 0, 2, '11');
    expect(totalsCheckWords(wrong, true)).toBe('The totals row does not match the rows.');
    const partly = editSheet(s, 0, 1, 'one');
    expect(totalsCheckWords(partly, false)).toBe('The totals row matches the rows. Not checked: Qty.');
    const none = sheetFromText('Item,Note\nA,x\nTotal,3\n', 'csv')!;
    expect(totalsCheckWords(none, false)).toBe('The totals row has no numbers to check. Not checked: Note.');
  });
});
