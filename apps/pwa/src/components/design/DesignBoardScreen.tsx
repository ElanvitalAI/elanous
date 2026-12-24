'use client';

// DESIGN-BOARD-FLOW-WIREFRAME — the board screen's data side: load one board through /v1/design/boards, hand it to
// `DesignBoardView`, save edits back. An unknown id (or none) says «board not found» with a way back to /design.
// The page (`app/design/board/page.tsx`) only reads `?id=` and owns navigation.

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { DaemonClient } from '@/lib/daemon-client';
import { DESIGN_BOARDS_API, applyDesignSystem, getDesignBoard, saveDesignBoard, type DesignBoard } from '@/lib/design/design-boards-client';
import { withProject } from '@/lib/design/design-project';
import { DesignComparison } from './DesignComparison';
import { DesignCheckPanel } from './DesignCheckPanel';
import { DesignBoardView } from './DesignBoardView';
import { DesignPalette } from './DesignPalette';
import { DesignOrders } from './DesignOrders';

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
  const [state, setState] = useState<LoadState>(id ? { kind: 'loading' } : { kind: 'not-found' });
  const [system, setSystem] = useState('minimal');
  const [frameId, setFrameId] = useState('');
  const [checkOpen, setCheckOpen] = useState(false);
  const [checkLang, setCheckLang] = useState<'ko' | 'en'>('ko');
  useEffect(() => {
    const lang = document.documentElement.lang.toLowerCase();
    setCheckLang(lang === 'ko' || lang.startsWith('ko-') ? 'ko' : 'en');
  }, []);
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
    return <p data-el="design.board.loading" className="p-6 text-sm text-muted-foreground">보드를 불러오는 중…</p>;
  }
  if (state.kind === 'not-found' || state.kind === 'failed') {
    return (
      <div data-el="design.board.not-found" className="mx-auto max-w-xl space-y-3 p-6 text-sm">
        <p className="font-medium">{state.kind === 'not-found' ? '보드를 찾을 수 없음' : '보드를 불러오지 못했습니다'}</p>
        <p className="text-muted-foreground">
          {state.kind === 'not-found' ? (id ? `id «${id}» 인 보드가 이 프로젝트에 없습니다.` : '열 보드 id 가 없습니다.') : state.reason}
        </p>
        <div className="flex gap-3">
          <Link href="/design" data-el="design.board.back-home" className="underline-offset-4 hover:underline">← Design</Link>
          {state.kind === 'failed' && (
            <button type="button" data-el="design.board.reload" onClick={() => void load()} className="underline-offset-4 hover:underline">
              다시 시도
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
          ← Design
        </Link>
        <h1 className="text-lg font-semibold">{board.title}</h1>
        <span className="text-xs text-muted-foreground">Board</span>
      </div>
      <form onSubmit={async (event) => {
        event.preventDefault();
        if (applying || boardBusy || comparisonWrite.current) return;
        setApplying(true); setApplyError('');
        const result = await applyDesignSystem(client, board.id, system);
        if (result.ok) setState({ kind: 'ready', board: result.board });
        else setApplyError([result.reason, ...(result.errors ?? [])].join(' · '));
        setApplying(false);
      }} className="flex flex-wrap items-end gap-2">
        <label className="text-sm">디자인 시스템
          <select value={system} onChange={(event) => setSystem(event.target.value)} disabled={applying} className="ml-2 rounded border bg-background p-1">
            <option value="minimal">Minimal</option><option value="brutalism">Brutalism</option>
          </select>
        </label>
        <button type="submit" disabled={applying || boardBusy} className="rounded border px-3 py-1 text-sm disabled:opacity-50">{applying ? '적용 중…' : '보드에 적용'}</button>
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
              setSimulationStatus(`${result.outcomes.length - blocked}/${result.outcomes.length} personas completed · ${blocked} blocked`);
            } catch {
              setApplyError('Could not load persona simulation results.');
            } finally {
              setApplying(false);
            }
          }}>
          Run personas
        </button>
        <button type="button" data-el="design.board.playtest" disabled={applying || boardBusy} onClick={async () => {
          setApplying(true); setApplyError(''); setSimulationStatus('');
          try {
            const response = await client.fetchResponse(`${DESIGN_BOARDS_API}/${encodeURIComponent(board.id)}`, {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'playtest' }),
            });
            const result = await response.json() as { ok: boolean; board?: DesignBoard; pins?: unknown[]; reason?: string; errors?: string[] };
            if (!response.ok || !result.ok || !result.board || !result.pins) throw new Error(result.errors?.join(' · ') || result.reason || 'Browser playtest failed.');
            setState({ kind: 'ready', board: result.board });
            setSimulationStatus(`${result.pins.length} problems found.`);
          } catch (error) { setApplyError(error instanceof Error ? error.message : 'Browser playtest failed.'); }
          finally { setApplying(false); }
        }}>Run browser playtest</button>
        {simulationStatus && <span role="status" className="text-sm">{simulationStatus}</span>}
        {applyError && <span role="alert" className="text-sm text-destructive">{applyError}</span>}
      </form>
      <div>
        <button type="button" data-el="design.board.measure-windows" disabled={windowsMeasuring} onClick={async () => {
          setWindowsMeasuring(true);
          setWindowsStatus('Measuring Windows screen…');
          try {
            const response = await client.fetchResponse(withProject(`${DESIGN_BOARDS_API}/${encodeURIComponent(board.id)}`), {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'measure-windows-screen' }),
            });
            const body = await response.json();
            const result = body?.windowsScreen;
            if (response.ok && body?.ok === true && result?.measured === true && Number.isSafeInteger(result.width) && result.width > 0 && Number.isSafeInteger(result.height) && result.height > 0) {
              setWindowsStatus(`Windows screen: ${result.width} × ${result.height}`);
            } else {
              setWindowsStatus(result?.measured === false && typeof result.reason === 'string' && result.reason ? result.reason : 'Could not measure the Windows screen.');
            }
          } catch { setWindowsStatus('Could not measure the Windows screen.'); }
          finally { setWindowsMeasuring(false); }
        }}>Measure Windows screen</button>
        {windowsStatus && <span role="status" data-el="design.board.windows-status">{windowsStatus}</span>}
      </div>
      <div id="palette"><DesignPalette disabled={applying || boardBusy} onApply={async (roles) => {
        if (applying || boardBusy || comparisonWrite.current) throw new Error('A board save is already in progress.');
        comparisonWrite.current = true;
        setApplying(true);
        try {
          await onSave({ ...board, themeTokens: { ...board.themeTokens, ...roles }, updatedAt: new Date().toISOString() });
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
          if (applying || boardBusy || comparisonWrite.current) throw new Error('보드 저장이 진행 중입니다.');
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
        <label>{checkLang === 'ko' ? '프레임 ' : 'Frame '}<select data-el="design.check.select" value={frameId} onChange={event => setFrameId(event.target.value)}><option value="">{checkLang === 'ko' ? '프레임 선택' : 'Select a frame'}</option>{board.frames.map(frame => <option key={frame.id} value={frame.id}>{frame.title}</option>)}</select></label>
        <button type="button" data-el="design.check.tab" aria-pressed={checkOpen} onClick={() => setCheckOpen(!checkOpen)}>{checkLang === 'ko' ? '점검' : 'Check'}</button>
        {checkOpen && (board.frames.some(frame => frame.id === frameId) ? <DesignCheckPanel lang={checkLang} board={board} frameId={frameId} badge={evidence?.board === board ? evidence.badge ?? undefined : undefined} /> : <p>{checkLang === 'ko' ? '점검할 프레임을 선택하세요.' : 'Select a frame to check.'}</p>)}
      </div>
      <DesignOrders client={client} boardId={board.id} />
      <DesignBoardView board={board} locked={applying} onBusyChange={setBoardBusy} onSave={onSave} onOpenFrame={(frameId) => onOpenFrame(board.id, frameId)} />
    </div>
  );
}
