'use client';

// DESKTOP-CHAT-RICH-WIDGETS round 2 — an .xlsx/.xls workbook (a file a tool returned, or a Google Sheets link on its own
// line) as the same sheet widget: a tab picker over its tabs, «Download xlsx» next to «Download CSV». One renderer for
// web and desktop. Product text is English.

import { useEffect, useState } from 'react';
import { base64ToBytes, googleSheetLink, workbookFromBytes, XLSX_MEDIA, type Workbook } from '@/lib/workbook';
import { SheetView } from './SheetWidget';

type Load = { state: 'loading' } | { state: 'ready'; book: Workbook } | { state: 'failed'; reason: string };

export function WorkbookWidget({ name, data }: { name: string; data: string }) {
  // The result is kept with the input it belongs to: a new file renders «Reading…» at once, never the previous workbook.
  const input = `${name}\u0000${data}`;
  const [result, setResult] = useState<{ input: string; load: Load } | null>(null);
  useEffect(() => {
    let live = true;
    workbookFromBytes(base64ToBytes(data), name)
      .then((book) => { if (live) setResult({ input, load: { state: 'ready', book } }); })
      .catch((e: unknown) => { if (live) setResult({ input, load: { state: 'failed', reason: e instanceof Error ? e.message : 'The workbook could not be read.' } }); });
    return () => { live = false; };
  }, [input, name, data]);
  return <WorkbookLoaded name={name} load={result?.input === input ? result.load : { state: 'loading' }} />;
}

/** A Google Sheets link on its own line: the link stays, and the workbook (every tab) shows under it when the sheet is
 *  shared so anyone with the link can view; otherwise one line says so and the link opens it in the browser. */
export function GoogleSheetWidget({ href, label }: { href: string; label?: string }) {
  const link = googleSheetLink(href);
  const input = `${link?.exportUrl ?? ''}\u0000${label ?? ''}`;
  const [result, setResult] = useState<{ input: string; load: Load } | null>(null);
  useEffect(() => {
    if (!link) return;
    let live = true;
    const done = (load: Load) => { if (live) setResult({ input, load }); };
    fetch(link.exportUrl, { credentials: 'omit' })
      .then(async (res) => {
        const media = res.headers.get('content-type') ?? '';
        if (!res.ok || !media.includes(XLSX_MEDIA)) throw new Error('This Google Sheet is not shared for anyone with the link. Open it in the browser to view it.');
        return workbookFromBytes(new Uint8Array(await res.arrayBuffer()), `${label || 'Google Sheet'}.xlsx`);
      })
      .then((book) => done({ state: 'ready', book }))
      .catch((e: unknown) => done({ state: 'failed', reason: e instanceof Error && e.message.startsWith('This') ? e.message : 'The Google Sheet could not be loaded. Open it in the browser to view it.' }));
    return () => { live = false; };
  }, [input]); // eslint-disable-line react-hooks/exhaustive-deps -- `input` is the link and label
  const load: Load = result?.input === input ? result.load : { state: 'loading' };
  if (!link) return null;
  return (
    <div data-elanous-google-sheet={link.id}>
      <a href={link.openUrl} target="_blank" rel="noopener noreferrer">{label || 'Google Sheet'}</a>
      <WorkbookLoaded name={label || 'Google Sheet'} load={load} />
    </div>
  );
}

function WorkbookLoaded({ name, load }: { name: string; load: Load }) {
  const [tab, setTab] = useState<number | null>(null);
  // Every tab opened so far stays mounted (hidden when not shown), so edits on one tab survive a visit to another.
  const [visited, setVisited] = useState<number[]>([]);
  // Another workbook (a new answer, a reload) starts over: no tab choice or mounted tabs carried across.
  const book = load.state === 'ready' ? load.book : null;
  const [seen, setSeen] = useState(book);
  if (book !== seen) { setSeen(book); setTab(null); setVisited([]); }
  if (load.state === 'loading') {
    return <div data-elanous-workbook="loading" className="my-2 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground not-prose">{`Reading ${name}…`}</div>;
  }
  if (load.state === 'failed') {
    return <div data-elanous-workbook="failed" role="status" className="my-2 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground not-prose">{load.reason}</div>;
  }
  const tabs = load.book.tabs;
  const first = tabs.findIndex((t) => t.sheet);
  const current = tab !== null && tabs[tab]?.sheet ? tab : first;
  if (current < 0) {
    return <div data-elanous-workbook="empty" className="my-2 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground not-prose">{`${name} has no table to show.`}</div>;
  }
  const kept = visited.filter((i) => tabs[i]?.sheet);
  const mounted = kept.includes(current) ? kept : [...kept, current];
  if (mounted.length !== visited.length || mounted.some((i, k) => visited[k] !== i)) setVisited(mounted);
  const picker = tabs.length > 1 ? (
    <select data-elanous-workbook-tab="" aria-label="Sheet tab" value={current} onChange={(e) => setTab(Number(e.target.value))}
      className="h-5 rounded-sm border border-border bg-background px-1 text-[11px] text-foreground">
      {tabs.map((t, i) => <option key={i} value={i} disabled={!t.sheet}>{t.sheet ? t.name : `${t.name} (empty)`}</option>)}
    </select>
  ) : null;
  return (
    <div data-elanous-workbook="ready" data-elanous-workbook-tabs={tabs.length}>
      {mounted.map((i) => (
        <div key={i} hidden={i !== current} data-elanous-workbook-sheet={i}>
          <SheetView sheet={tabs[i]!.sheet!} header={i === current ? picker : null} />
        </div>
      ))}
    </div>
  );
}
