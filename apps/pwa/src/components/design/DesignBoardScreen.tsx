'use client';

// DESIGN-BOARD-FLOW-WIREFRAME — the board screen's data side: load one board through /v1/design/boards, hand it to
// `DesignBoardView`, save edits back. An unknown id (or none) says «board not found» with a way back to /design.
// The page (`app/design/board/page.tsx`) only reads `?id=` and owns navigation.

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useKorean, useWords } from '@/lib/screen-words';
import type { DaemonClient } from '@/lib/daemon-client';
import { DESIGN_BOARDS_API, applyDesignSystem, getDesignBoard, saveDesignBoard, type DesignBoard } from '@/lib/design/design-boards-client';
import { pageProjectId, withProject } from '@/lib/design/design-project';
import { applyPaletteToBoard } from '@/lib/design/apply-palette';
import { DesignComparison } from './DesignComparison';
import { DesignCheckPanel } from './DesignCheckPanel';
import { DesignBoardView } from './DesignBoardView';
import { DesignPalette } from './DesignPalette';
import { DesignOrders } from './DesignOrders';
import { RemovedTargetNotes } from './RemovedTargetNotes';

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly board: DesignBoard }
  | { readonly kind: 'not-found' }
  | { readonly kind: 'failed'; readonly reason: string };

export interface DesignBoardScreenProps {
  id: string | null;
  client: Pick<DaemonClient, 'fetchResponse'>;
  onOpenFrame: (boardId: string, frameId: string) => void;
  runId?: string;
}

export function DesignBoardScreen({ id, client, onOpenFrame, runId }: DesignBoardScreenProps) {
  const t = useWords();
  const [state, setState] = useState<LoadState>(id ? { kind: 'loading' } : { kind: 'not-found' });
  const [frameId, setFrameId] = useState('');
  const [checkOpen, setCheckOpen] = useState(false);
  const checkLang = useKorean() ? 'ko' : 'en';
  const [evidence, setEvidence] = useState<{ board: DesignBoard; badge: string | null }>();
  const [applying, setApplying] = useState(false);
  const [boardBusy, setBoardBusy] = useState(false);
  const [simulationStatus, setSimulationStatus] = useState('');
  const [applyError, setApplyError] = useState('');
  const [windowsStatus, setWindowsStatus] = useState('');
  const [windowsMeasuring, setWindowsMeasuring] = useState(false);
  const comparisonWrite = useRef(false);

  const load = useCallback(async () => {
    if (!id) { setState({ kind: 'not-found' }); return; }
    setState({ kind: 'loading' });
    const res = await getDesignBoard(client, id);
    if (res.ok) setState({ kind: 'ready', board: res.board });
    else if (res.reason === 'not-found' || res.reason === 'invalid-id') setState({ kind: 'not-found' });
    else setState({ kind: 'failed', reason: res.reason });
  }, [client, id]);

  useEffect(() => { void load(); }, [load]);

  const onSave = useCallback(async (board: DesignBoard) => {
    const res = await saveDesignBoard(client, board, runId);
    if (!res.ok) throw new Error([res.reason, ...(res.errors ?? [])].join(' · '));
    setState({ kind: 'ready', board: res.board });
    return res.board;
  }, [client, runId]);

  if (state.kind === 'loading') {
    return <p data-el="design.board.loading" className="p-6 text-sm text-muted-foreground">{t('Loading board…')}</p>;
  }
  if (state.kind === 'not-found' || state.kind === 'failed') {
    return (
      <div data-el="design.board.not-found" className="mx-auto max-w-xl space-y-3 p-6 text-sm">
        <p className="font-medium">{state.kind === 'not-found' ? t('Board not found') : t('Could not load the board')}</p>
        <p className="text-muted-foreground">
          {state.kind === 'not-found' ? (id ? t('There is no board with id «{id}» in this project.', { id }) : t('No board id was provided.')) : state.reason}
        </p>
        <div className="flex gap-3">
          <Link href="/design" data-el="design.board.back-home" className="underline-offset-4 hover:underline">{t('← Design')}</Link>
          {state.kind === 'failed' && (
            <button type="button" data-el="design.board.reload" onClick={() => void load()} className="underline-offset-4 hover:underline">
              {t('Try again')}
            </button>
          )}
        </div>
      </div>
    );
  }
  const board = state.board;
  return (
    <div className="space-y-4 p-6">
      <div className="flex items-baseline gap-3">
        <Link href="/design" data-el="design.board.back-home" className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          {t('← Design')}
        </Link>
        <h1 className="text-lg font-semibold">{board.title}</h1>
        <span className="text-xs text-muted-foreground">{t('Board')}</span>
      </div>
      <RemovedTargetNotes board={board} />
      <div className="flex flex-wrap items-end gap-2">
        <button type="button" data-el="design.board.simulate-personas" disabled={applying || boardBusy}
          className="rounded border px-3 py-1 text-sm disabled:opacity-50"
          onClick={async () => {
            if (applying || boardBusy || comparisonWrite.current) return;
            setApplying(true); setApplyError(''); setSimulationStatus('');
            try {
              const response = await client.fetchResponse(`${DESIGN_BOARDS_API}/${encodeURIComponent(board.id)}`, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ action: 'simulate-personas' }),
              });
              const result = await response.json() as { ok: boolean; board: DesignBoard; reason?: string; outcomes: { blocked?: unknown }[] };
              if (!response.ok || !result.ok) {
                setApplyError(result.reason ?? `http-${response.status}`);
                return;
              }
              setState({ kind: 'ready', board: result.board });
              const blocked = result.outcomes.filter((outcome) => outcome.blocked).length;
              setSimulationStatus(t('{completed}/{total} personas completed · {blocked} blocked', { completed: result.outcomes.length - blocked, total: result.outcomes.length, blocked }));
            } catch {
              setApplyError(t('Could not load persona simulation results.'));
            } finally {
              setApplying(false);
            }
          }}>
          {t('Run personas')}
        </button>
        <button type="button" data-el="design.board.playtest" disabled={applying || boardBusy} onClick={async () => {
          setApplying(true); setApplyError(''); setSimulationStatus('');
          try {
            const response = await client.fetchResponse(`${DESIGN_BOARDS_API}/${encodeURIComponent(board.id)}`, {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'playtest' }),
            });
            const result = await response.json() as { ok: boolean; board?: DesignBoard; pins?: unknown[]; reason?: string; errors?: string[] };
            if (!response.ok || !result.ok || !result.board || !result.pins) throw new Error(result.errors?.join(' · ') || result.reason || t('Browser playtest failed.'));
            setState({ kind: 'ready', board: result.board });
            setSimulationStatus(t('{count} problems found.', { count: result.pins.length }));
          } catch (error) { setApplyError(error instanceof Error ? error.message : t('Browser playtest failed.')); }
          finally { setApplying(false); }
        }}>{t('Run browser playtest')}</button>
        {simulationStatus && <span role="status" className="text-sm">{simulationStatus}</span>}
        {applyError && <span role="alert" className="text-sm text-destructive">{applyError}</span>}
      </div>
      <div>
        <button type="button" data-el="design.board.measure-windows" disabled={windowsMeasuring} onClick={async () => {
          setWindowsMeasuring(true);
          setWindowsStatus(t('Measuring Windows screen…'));
          try {
            const response = await client.fetchResponse(withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(board.id)}`), {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'measure-windows-screen' }),
            });
            const body = await response.json();
            const result = body?.windowsScreen;
            if (response.ok && body?.ok === true && result?.measured === true && Number.isSafeInteger(result.width) && result.width > 0 && Number.isSafeInteger(result.height) && result.height > 0) {
              setWindowsStatus(t('Windows screen: {width} × {height}', { width: result.width, height: result.height }));
            } else {
              setWindowsStatus(result?.measured === false && typeof result.reason === 'string' && result.reason ? result.reason : t('Could not measure the Windows screen.'));
            }
          } catch { setWindowsStatus(t('Could not measure the Windows screen.')); }
          finally { setWindowsMeasuring(false); }
        }}>{t('Measure Windows screen')}</button>
        {windowsStatus && <span role="status" data-el="design.board.windows-status">{windowsStatus}</span>}
      </div>
      <div id="palette"><DesignPalette client={client} disabled={applying || boardBusy} onTheme={async (system) => {
        if (applying || boardBusy || comparisonWrite.current) throw new Error(t('A board save is already in progress.'));
        setApplying(true); setApplyError('');
        try {
          const result = await applyDesignSystem(client, board.id, system);
          if (!result.ok) throw new Error([result.reason, ...(result.errors ?? [])].join(' · '));
          setState({ kind: 'ready', board: result.board });
        } finally { setApplying(false); }
      }} onApply={async (roles) => {
        if (applying || boardBusy || comparisonWrite.current) throw new Error(t('A board save is already in progress.'));
        comparisonWrite.current = true;
        setApplying(true);
        try {
          const saved = await applyPaletteToBoard(client, board.id, roles, pageProjectId());
          setState({ kind: 'ready', board: saved });
        } finally {
          comparisonWrite.current = false;
          setApplying(false);
        }
      }} /></div>
      <DesignComparison
        board={board}
        onEvidence={(source, badge) => setEvidence({ board: source, badge })}
        busy={applying || boardBusy}
        onChoose={async (draft) => {
          if (applying || boardBusy || comparisonWrite.current) throw new Error(t('The board is being saved.'));
          comparisonWrite.current = true;
          setApplying(true);
          setApplyError('');
          setSimulationStatus('');
          try {
            await onSave({ ...draft, updatedAt: new Date().toISOString(), ...('revision' in board ? { revision: board.revision } : {}) });
          } finally {
            comparisonWrite.current = false;
            setApplying(false);
          }
        }}
      />
      <div className="space-y-2 rounded-lg border p-4">
        <label>{t('Frame')} <select data-el="design.check.select" value={frameId} onChange={event => setFrameId(event.target.value)}><option value="">{t('Select a frame')}</option>{board.frames.map(frame => <option key={frame.id} value={frame.id}>{frame.title}</option>)}</select></label>
        <button type="button" data-el="design.check.tab" aria-pressed={checkOpen} onClick={() => setCheckOpen(!checkOpen)}>{t('Check')}</button>
        {checkOpen && (board.frames.some(frame => frame.id === frameId) ? <DesignCheckPanel lang={checkLang} board={board} frameId={frameId} badge={evidence?.board === board ? evidence.badge ?? undefined : undefined} /> : <p>{t('Select a frame to check.')}</p>)}
      </div>
      <DesignOrders client={client} boardId={board.id} />
      <DesignBoardView locale={checkLang} board={board} locked={applying} onBusyChange={setBoardBusy} onSave={onSave} onOpenFrame={(frameId) => onOpenFrame(board.id, frameId)} />
    </div>
  );
}
