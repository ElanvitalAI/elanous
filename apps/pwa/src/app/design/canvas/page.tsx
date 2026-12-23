'use client';

// DESIGN-CANVAS-EDITOR-V0 — /design/canvas?board=<id>&frame=<frameId> (ED2 · Figma xq2 24:65).
// Static export: the board and frame come in the query, the page reads and saves through design-boards-client.
// No frame in the query → the board's first frame.

import { Suspense, useCallback, useEffect, useState } from 'react';
import { createDesktopBrowserBridge, type DesktopBrowserBridge } from '@/lib/design/desktop-browser-bridge';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { DesignCanvasEditor } from '@/components/design/DesignCanvasEditor';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { designBoardHref, getDesignBoard, saveDesignBoard, type DesignBoard } from '@/lib/design/design-boards-client';

export default function DesignCanvasPage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">캔버스를 불러오는 중…</p>}>
      <DesignCanvasRoute />
    </Suspense>
  );
}

type Load =
  | { readonly state: 'loading' }
  | { readonly state: 'ready'; readonly board: DesignBoard }
  | { readonly state: 'failed'; readonly reason: string };

function DesignCanvasRoute() {
  const params = useSearchParams();
  const boardId = params.get('board') ?? '';
  const frameParam = params.get('frame');
  const projectId = params.get('project') || undefined;
  const runId = params.get('runId') || undefined;
  const { client } = useDaemon();
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  // ED5: the desktop's native browser as the editor's browser column (stays «not connected» outside the desktop app).
  const [browser, setBrowser] = useState<DesktopBrowserBridge | null>(null);
  useEffect(() => {
    const bridge = createDesktopBrowserBridge();
    setBrowser(bridge);
    return () => { bridge.dispose(); };
  }, []);

  useEffect(() => {
    if (!boardId) { setLoad({ state: 'failed', reason: 'no-board' }); return; }
    let live = true;
    setLoad({ state: 'loading' });
    void getDesignBoard(client, boardId, projectId).then((r) => {
      if (!live) return;
      setLoad(r.ok ? { state: 'ready', board: r.board } : { state: 'failed', reason: r.reason });
    });
    return () => { live = false; };
  }, [client, boardId, projectId]);

  const onSave = useCallback(async (board: DesignBoard) => {
    const r = await saveDesignBoard(client, board, runId);
    if (!r.ok) throw new Error(`${r.reason}${r.errors?.length ? `: ${r.errors[0]}` : ''}`);
    return r.board;
  }, [client, runId]);

  return (
    <div data-el="design.canvas.page" className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-3 px-4 py-2 text-sm">
        {boardId ? (
          <Link href={`${designBoardHref(boardId)}${runId ? `&runId=${encodeURIComponent(runId)}` : ''}`} data-el="design.canvas.back" className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
            ← Board
          </Link>
        ) : null}
        <span className="font-medium">Canvas{load.state === 'ready' ? ` — ${load.board.title}` : ''}</span>
      </header>
      {load.state === 'loading' && <p className="p-6 text-sm text-muted-foreground">캔버스를 불러오는 중…</p>}
      {load.state === 'failed' && (
        <p data-el="design.canvas.load-failed" role="status" className="p-6 text-sm text-muted-foreground">
          {load.reason === 'no-board' ? '열 보드가 없습니다 (?board=<id>).' : `보드를 열 수 없습니다 (${load.reason}).`}
        </p>
      )}
      {load.state === 'ready' && (() => {
        const frameId = frameParam ?? load.board.frames[0]?.id ?? '';
        return <DesignCanvasEditor key={JSON.stringify([projectId, boardId, frameId])} board={load.board} frameId={frameId} onSave={onSave} applyClient={client} browser={browser ?? undefined} />;
      })()}
    </div>
  );
}
