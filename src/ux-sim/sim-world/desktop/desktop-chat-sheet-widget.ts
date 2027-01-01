// Done when: a demo (고객사) booth quote the turn returns as a table shows as a sheet in the chat whose totals cross-check
//            catches the vendor's wrong total; the person fixes it by editing the cell and the check turns green; the
//            Amount column becomes a bar chart in one pick; a search narrows the rows; «Expand» opens the same sheet (same
//            edits) in the side panel; and the event schedule shows as a plain table (no Sum row, no chart picker).
// Requires the PWA's dependencies: cd apps/pwa && bun install --frozen-lockfile.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const fixture = (name: string) => readFileSync(new URL(`../../../../test/fixtures/chat-rich-widgets/${name}`, import.meta.url), 'utf8');

/** One CSV line → cells (quoted cells keep their commas). */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) { out.push(cell); cell = ''; } else cell += ch;
  }
  out.push(cell);
  return out;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CHAT-SHEET-WIDGET',
  title: 'A booth quote sheet catches a wrong total, takes an edit, charts a column, filters, expands to the side panel; a schedule stays a table',
  async run(ctx) {
    // The DOM goes up before React DOM loads: React checks for the input event once, at load.
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://device/app/chat/', pretendToBeVisual: true });
    const win = dom.window;
    // The side panel (a dialog portal) also reads the DOM classes and frame timing from the global scope.
    const DOM_GLOBALS = ['window', 'document', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'ShadowRoot', 'getComputedStyle',
      'requestAnimationFrame', 'cancelAnimationFrame', 'MutationObserver'] as const;
    const g = globalThis as Record<string, unknown>;
    const w = win as unknown as Record<string, unknown>;
    const saved = Object.fromEntries(DOM_GLOBALS.map((k) => [k, g[k]]));
    for (const k of DOM_GLOBALS) g[k] = typeof w[k] === 'function' && /^[a-z]/.test(k) ? (w[k] as (...a: unknown[]) => unknown).bind(win) : w[k];
    g.IS_REACT_ACT_ENVIRONMENT = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the PWA's React lives in apps/pwa/node_modules (no root types)
    const { createElement, act } = requirePwa('react') as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { createRoot } = requirePwa('react-dom/client') as any;
    const widgetModule = '../../../../apps/pwa/src/components/chat/blocks/SheetWidget.tsx';
    const { SheetWidget } = await import(widgetModule);
    const workbookModule = '../../../../apps/pwa/src/components/chat/blocks/WorkbookWidget.tsx';
    const { WorkbookWidget } = await import(workbookModule);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- SheetJS lives in apps/pwa/node_modules
    const XLSX = requirePwa('xlsx') as any;
    const roots: Array<{ unmount(): void }> = [];
    const checks: Array<{ edge: string; expected: string; observed: unknown; ok: boolean }> = [];
    const check = (edge: string, expected: string, ok: boolean, observed: unknown) => { checks.push({ edge, expected, observed, ok }); };

    const mountElement = async (element: unknown) => {
      const host = win.document.createElement('div');
      win.document.body.append(host);
      const root = createRoot(host);
      roots.push(root);
      await act(async () => { root.render(element); });
      return host;
    };
    const mount = (text: string, source: 'csv' | 'tsv', name: string) => mountElement(createElement(SheetWidget, { text, source, name }));
    const fire = async (el: Element | null | undefined, type: string) => {
      if (!el) throw new Error(`nothing to ${type}`);
      await act(async () => { el.dispatchEvent(new win.MouseEvent(type, { bubbles: true })); });
    };
    const type = async (el: HTMLInputElement | HTMLSelectElement | null, value: string, event = 'input') => {
      if (!el) throw new Error('no field');
      const proto = el instanceof win.HTMLSelectElement ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
        el.dispatchEvent(new win.Event(event, { bubbles: true }));
      });
    };
    const key = async (el: Element | null, k: string) => {
      if (!el) throw new Error('no element for key');
      await act(async () => { el.dispatchEvent(new win.KeyboardEvent('keydown', { key: k, bubbles: true })); });
    };
    const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

    try {
      // Main path: the quote arrives with the vendor's total 5,310,000 — the rows add up to 5,210,000.
      const quote = await mount(fixture('kd-booth-quote.csv'), 'csv', 'kd-booth-quote.csv');
      const checkLine = () => text(quote.querySelector('[data-elanous-sheet-check]'));
      const flagged = quote.querySelector('[data-elanous-sheet-mismatch]');
      check('wrong total caught', 'Amount totals cell flagged ≠ 5,210,000 · check line says it does not match',
        text(flagged).includes('≠ 5,210,000') && checkLine() === 'The totals row does not match the rows.',
        { flagged: text(flagged), line: checkLine() });

      // Edit: the person double-clicks the totals Amount cell and types the right sum.
      await fire(quote.querySelector('[data-elanous-sheet-cell="-1:3"]'), 'dblclick');
      const editor = quote.querySelector<HTMLInputElement>('[data-elanous-sheet-editor]');
      await type(editor, '5,210,000');
      await key(quote.querySelector('[data-elanous-sheet-editor]'), 'Enter');
      const download = decodeURIComponent(quote.querySelector('[data-elanous-sheet-download]')?.getAttribute('href') ?? '');
      check('edit fixes the total', 'check line green · 1 edit · Download CSV carries the edited total',
        checkLine() === 'The totals row matches the rows.' && text(quote.querySelector('[data-elanous-sheet-edited]')) === '· 1 edit'
          && download.includes('Total,18,,"5,210,000"'),
        { line: checkLine(), edited: text(quote.querySelector('[data-elanous-sheet-edited]')), total: download.split('\r\n').pop() });

      // Chart: pick «Chart Amount» → six bars, one per item, value on hover.
      await type(quote.querySelector<HTMLSelectElement>('[data-elanous-sheet-chart-column]'), '3', 'change');
      const bars = [...quote.querySelectorAll('[data-elanous-sheet-bar]')].map((b) => b.getAttribute('data-elanous-sheet-bar'));
      await act(async () => { quote.querySelector('[data-elanous-sheet-bar="Booth space 3x3m"]')!.dispatchEvent(new win.FocusEvent('focusin', { bubbles: true })); });
      const readout = text(quote.querySelector('[data-elanous-sheet-chart-readout]'));
      check('number column → chart', 'bar chart · 6 bars in row order · readout «2,400,000 · Booth space 3x3m»',
        quote.querySelector('[data-elanous-sheet-chart="bar"]') !== null && bars.length === 6 && bars[0] === 'Booth space 3x3m'
          && readout === '2,400,000 · Booth space 3x3m',
        { bars, readout });

      // Search: «print» keeps one row; the chart follows the rows shown.
      await type(quote.querySelector<HTMLInputElement>('[data-elanous-sheet-search]'), 'print');
      const kept = [...quote.querySelectorAll('tbody tr')].map((r) => text(r.querySelector('td')));
      const filteredCsv = decodeURIComponent(quote.querySelector('[data-elanous-sheet-download]')?.getAttribute('href') ?? '').split('\r\n');
      check('search narrows rows', '1 of 6 rows · Brochure printing (500) · chart shows 1 bar · the download holds that row and no totals row',
        text(quote.querySelector('[data-elanous-sheet-matches]')) === '1 of 6 rows' && kept.length === 1
          && kept[0] === 'Brochure printing (500)' && quote.querySelectorAll('[data-elanous-sheet-bar]').length === 1
          && filteredCsv.length === 2 && filteredCsv[1] === 'Brochure printing (500),1,"420,000","420,000"',
        { matches: text(quote.querySelector('[data-elanous-sheet-matches]')), kept, filteredCsv });
      await type(quote.querySelector<HTMLInputElement>('[data-elanous-sheet-search]'), '');

      // Expand: the same sheet (with the edit) opens in the side panel; the chat keeps a one-line stub.
      await fire(quote.querySelector('[data-elanous-sheet-expand]'), 'click');
      await act(async () => { await new Promise<void>((r) => setTimeout(r, 20)); });
      const panel = win.document.querySelector('[data-elanous-sheet-panel]');
      check('expand to side panel', 'side panel holds the sheet with 6 rows and the fixed total · chat shows the stub · no Expand inside',
        panel !== null && panel.querySelectorAll('tbody tr').length === 6
          && text(panel.querySelector('[data-elanous-sheet-check]')) === 'The totals row matches the rows.'
          && panel.querySelector('[data-elanous-sheet-expand]') === null && quote.querySelector('[data-elanous-sheet-in-panel]') !== null,
        { panel: panel !== null, rows: panel?.querySelectorAll('tbody tr').length, stub: text(quote.querySelector('[data-elanous-sheet-in-panel]')) });

      // The event schedule: a date column and text — a plain table, no Sum row, no chart picker.
      const schedule = await mount(fixture('kd-event-schedule.tsv'), 'tsv', 'kd-event-schedule.tsv');
      const types = [...schedule.querySelectorAll('th')].map((th) => th.getAttribute('data-elanous-sheet-type'));
      check('schedule → table', '6 sessions · date/text columns · no Sum row · no chart picker',
        schedule.querySelectorAll('tbody tr').length === 6 && types.join(',') === 'date,text,text,text'
          && schedule.querySelector('[data-elanous-sheet-sum]') === null && schedule.querySelector('[data-elanous-sheet-chart-column]') === null,
        { rows: schedule.querySelectorAll('tbody tr').length, types });

      // The same two tables as one .xlsx a tool returned (base64 bytes): a workbook with a Quote and a Schedule tab.
      const grid = (text: string, sep: string) => text.trim().split('\n').map((line) => (sep === ',' ? splitCsv(line) : line.split(sep)));
      const quoteCells = grid(fixture('kd-booth-quote.csv'), ',').map((r, i) => (i === 0 ? r : r.map((c) => (/^[\d,]+$/.test(c) ? Number(c.replace(/,/g, '')) : c))));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(quoteCells), 'Quote');
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(grid(fixture('kd-event-schedule.tsv'), '\t')), 'Schedule');
      const data = Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer).toString('base64');
      const book = await mountElement(createElement(WorkbookWidget, { name: 'kd-booth.xlsx', data }));
      for (let i = 0; i < 100 && book.querySelector('[data-elanous-workbook="ready"]') === null; i += 1) {
        await act(async () => { await new Promise<void>((r) => setTimeout(r, 20)); });
      }
      const shown = () => book.querySelector('[data-elanous-workbook-sheet]:not([hidden])')!;
      const tabs = [...book.querySelectorAll('[data-elanous-workbook-tab] option')].map((o) => o.textContent);
      await type(shown().querySelector<HTMLSelectElement>('[data-elanous-sheet-chart-column]'), '3', 'change');
      check('xlsx workbook → Quote tab', 'tab picker Quote/Schedule · wrong total flagged ≠ 5,210,000 · Amount chart 6 bars · Download xlsx offered',
        tabs.join('/') === 'Quote/Schedule' && text(shown().querySelector('[data-elanous-sheet-mismatch]')).includes('≠ 5,210,000')
          && shown().querySelectorAll('[data-elanous-sheet-bar]').length === 6 && shown().querySelector('[data-elanous-sheet-download-xlsx]') !== null,
        { tabs, flagged: text(shown().querySelector('[data-elanous-sheet-mismatch]')), bars: shown().querySelectorAll('[data-elanous-sheet-bar]').length });
      // Fix the total on the Quote tab, visit Schedule, come back: the edit is still there.
      await fire(shown().querySelector('[data-elanous-sheet-cell="-1:3"]'), 'dblclick');
      await type(shown().querySelector<HTMLInputElement>('[data-elanous-sheet-editor]'), '5,210,000');
      await key(shown().querySelector('[data-elanous-sheet-editor]'), 'Enter');
      await type(book.querySelector<HTMLSelectElement>('[data-elanous-workbook-tab]'), '1', 'change');
      const bookTypes = [...shown().querySelectorAll('th')].map((th) => th.getAttribute('data-elanous-sheet-type'));
      check('xlsx workbook → Schedule tab', '6 sessions · date/text columns · no chart picker',
        shown().querySelectorAll('tbody tr').length === 6 && bookTypes.join(',') === 'date,text,text,text'
          && shown().querySelector('[data-elanous-sheet-chart-column]') === null,
        { rows: shown().querySelectorAll('tbody tr').length, types: bookTypes, name: shown().querySelector('[data-elanous-sheet]')?.getAttribute('data-elanous-sheet-name') });
      await type(book.querySelector<HTMLSelectElement>('[data-elanous-workbook-tab]'), '0', 'change');
      check('tab edits survive a tab switch', 'back on Quote: 1 edit · the totals row matches the rows',
        text(shown().querySelector('[data-elanous-sheet-edited]')) === '· 1 edit'
          && text(shown().querySelector('[data-elanous-sheet-check]')) === 'The totals row matches the rows.',
        { edited: text(shown().querySelector('[data-elanous-sheet-edited]')), line: text(shown().querySelector('[data-elanous-sheet-check]')) });

      // Copying by hand: «Amount» holds the number 1234 (shown 1,234) and a cell where someone wrote 1,234 himself. Each is copied as it was written.
      // A subtotal's count and price are a written 0 that the table shows as nothing: the copy keeps it. A pick that ends before it does not take it.
      const both = await mount('Item,Amount,Note\nA,1234,"1,234"\nB,"1,234",x\nC,2996455,y\n', 'csv', 'both.csv');
      let sheetNow = both;
      const cellAt = (at: string) => sheetNow.querySelector(`[data-elanous-sheet-cell="${at}"]`)!;
      const copy = async (from: Element, to: Element, end?: number): Promise<string | null> => {
        const pick = win.document.createRange(), last = win.document.createTreeWalker(to, win.NodeFilter.SHOW_TEXT);
        let node = last.nextNode(); for (let next = node; next; next = last.nextNode()) node = next;
        pick.setStart(from, 0); if (node) pick.setEnd(node, end ?? node.textContent!.length); else pick.setEnd(to, 0);
        const selection = win.getSelection()!; selection.removeAllRanges(); selection.addRange(pick);
        let put: string | null = null;
        const event = Object.assign(new win.Event('copy', { bubbles: true, cancelable: true }), { clipboardData: { setData: (_kind: string, value: string) => { put = value; } } });
        await act(async () => { cellAt('0:0').dispatchEvent(event); });
        return put;
      };
      const table = await copy(cellAt('0:0'), cellAt('2:2')), number = await copy(cellAt('0:1'), cellAt('0:1'));
      const typed = await copy(cellAt('1:1'), cellAt('1:1')), note = await copy(cellAt('0:2'), cellAt('0:2')), piece = await copy(cellAt('2:1'), cellAt('2:1'), 5);
      check('copied as written', 'shown alike, copied apart: 1234 and 1,234; null = the browser copies what is seen (nothing was changed for reading, or only a piece is picked)',
        text(cellAt('0:1')) === '1,234' && text(cellAt('1:1')) === '1,234' && table === 'A\t1234\t1,234\nB\t1,234\tx\nC\t2996455\ty'
          && number === '1234' && typed === null && note === null && piece === null,
        { seen: [text(cellAt('0:1')), text(cellAt('1:1'))], table, number, typed, note, piece });
      sheetNow = await mount('품목,수량,단가,금액\n망고,473,6335,2996455\n감,189,5877,1110753\n소계,0,0,4107208\n부가세 10%,0,0,410721\n총액,0,0,9517929\n', 'csv', 'bill.csv');
      const subtotal = await copy(cellAt('2:0'), cellAt('2:3')), total = await copy(cellAt('-1:0'), cellAt('-1:3')), before = await copy(cellAt('1:3'), sheetNow.querySelector('tbody tr:nth-child(3) td')!, 0);
      const toZero = await copy(cellAt('2:0'), cellAt('2:1').closest('td')!, 0);
      check('a hidden 0 is copied', 'the subtotal line shows nothing for its count and price and is copied with both zeros; the wrong total is copied without the note beside it',
        text(cellAt('2:1')) === '' && text(cellAt('2:2')) === '' && subtotal === '소계\t0\t0\t4107208' && total === '총액\t0\t0\t9517929' && before === '1110753' && toZero === null,
        { seen: text(cellAt('2:0').closest('tr')), total: text(cellAt('-1:3')), subtotal, copiedTotal: total, before, toZero });

      for (const entry of checks) ctx.recorder.event('desktop.sheet.check', entry);
      const failed = checks.find((entry) => !entry.ok);
      if (failed) return { ok: false, reason: failed.edge, diff: `${failed.edge}: ${JSON.stringify(failed.observed)}` };
      return { ok: true };
    } finally {
      for (const root of roots) await act(async () => root.unmount());
      for (const k of DOM_GLOBALS) g[k] = saved[k];
      g.IS_REACT_ACT_ENVIRONMENT = false;
      win.close();
    }
  },
}];
