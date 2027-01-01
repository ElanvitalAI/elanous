'use client';

// DESIGN-WEB-LINK — /design/link?board=<id>: what a web link opens (`eln design link`). Only the drawing board stands here: no menus, no chat,
// no sign-in of this device, and no key a browser may keep for the whole app is ever sent. The link's own cookie opens the boards and nothing else.
import { Suspense, useEffect, useMemo, useState } from 'react';
import { DesignStudio, type LiveBoard } from '@/components/design/DesignStudio';
import { viewerFor } from '@/components/design/docs/viewers';
import { DocsOnLink, useLinkDocs } from './DocsOnLink';
import { LockedAtDoor } from './LockedAtDoor';
import { linkClient as client, lineStands } from '@/lib/design/link-client';
import { getDesignBoard, listDesignBoards, type DesignBoardRow } from '@/lib/design/design-boards-client';
import { studioDoor } from '@/lib/design/studio-door';
import { useWords } from '@/lib/screen-words';

export default function DesignLinkPage() {
  return <Suspense fallback={null}><LockedAtDoor><Linked /></LockedAtDoor></Suspense>;
}

function Linked() {
  const t = useWords();
  const [id, setId] = useState<string | null>(null);
  const [rows, setRows] = useState<readonly DesignBoardRow[] | null>(null);
  const [board, setBoard] = useState<LiveBoard | null>(null);
  const [lost, setLost] = useState(false);
  useEffect(() => { setId(new URLSearchParams(window.location.search).get('board') ?? ''); }, []);
  const { docs, count, edit } = useLinkDocs();
  // Where documents may be changed, one that stands on a board opens from there too.
  const door = useMemo(() => ({ ...studioDoor(client as never, id ?? ''), ...(edit ? { docs, docsStay: true } : {}) }), [id, docs, edit]);
  useEffect(() => {
    if (id === null) return;
    let live = true;
    setBoard(null); setLost(false);
    void listDesignBoards(client as never, null).then((list) => { if (live) { setRows(list.boards); if (!id && list.reason) setLost(true); } }, () => { if (live) setLost(true); });
    if (id) void getDesignBoard(client as never, id, null).then((answer) => { if (live) { if (answer.ok) setBoard(answer.board); else setLost(true); } });
    return () => { live = false; };
  }, [id]);
  const go = (next: string): void => { window.history.replaceState(null, '', next ? `?board=${encodeURIComponent(next)}` : '?'); setId(next); };
  if (lost) return <p className="p-6 text-base">{t(lineStands() ? 'This link has ended. Please ask for a new one.' : 'There is no connection. Load this page again.')}</p>;
  if (id && board) return <div className="fixed inset-0 flex flex-col bg-background pb-[env(safe-area-inset-bottom)]">
    <div className="min-h-0 flex-1"><DesignStudio key={board.id} board={board} door={door} {...(edit ? { viewers: viewerFor } : {})} onLeave={rows && rows.length > 1 ? () => go('') : null} /></div>
  </div>;
  if (id || !rows) return <p className="p-6 text-sm text-muted-foreground">{t('Loading canvas…')}</p>;
  return <main className="mx-auto max-w-xl p-4">
    <h1 className="px-1 pb-3 text-lg font-semibold">Elanous Design</h1>
    <DocsOnLink />
    {rows.length > 0 && <ul className="divide-y divide-border rounded-lg border border-border">{rows.map((row) => (
      <li key={row.id}><button type="button" onClick={() => go(row.id)} className="w-full px-4 py-3 text-left text-base">{row.title}</button></li>))}</ul>}
    {rows.length === 0 && count === 0 && <p className="px-1 text-sm text-muted-foreground">{t('There is no drawing yet.')}</p>}
  </main>;
}
