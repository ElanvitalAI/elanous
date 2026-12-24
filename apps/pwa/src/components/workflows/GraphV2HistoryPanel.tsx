'use client';

// CANVAS-EDIT-DIFF (화면) — the Weave canvas's history for a graph.yaml v2: every [적용] and rollback row from the daemon's
// ledger (who · what · why · when · version), and two actions on a row: «되돌리기» undoes that row — an apply or a rollback —
// (back to the version it started from) · «이 판으로» makes the version it produced active again. Either appends a rollback row on the daemon;
// the editor then continues from the restored text. Same place and look as WorkflowHistoryPanel (no new screen).
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, History, Loader2, X } from 'lucide-react';
import { useKorean } from '@/lib/screen-words';
import type { GraphV2HistoryRow } from '@/nexus/client';
import { rollbackV2, undoRefusal, type GraphV2Client, type V2Session } from './graph-v2-session';

interface GraphV2HistoryPanelProps {
  id: string;
  client: GraphV2Client;
  /** The version the editor is on (marks the active row). */
  activeHash: string | null;
  /** The draft has edits that were not applied — a restore replaces the draft, so it asks first. */
  hasUnappliedEdits?: boolean;
  onRestored: (session: V2Session) => void;
  onClose: () => void;
}

type Load = { state: 'loading' } | { state: 'error' } | { state: 'ready'; rows: GraphV2HistoryRow[]; undo: boolean };

export function GraphV2HistoryPanel({ id, client, activeHash, hasUnappliedEdits = false, onRestored, onClose }: GraphV2HistoryPanelProps) {
  const locale = useKorean() ? 'ko' : 'en';
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  const request = useRef(0);
  /** A restore asked for while the draft has unapplied edits, waiting for «버리고 되돌리기» or «취소». */
  const [confirm, setConfirm] = useState<{ key: string; target: { row: number } | { toHash: string }; why: string } | null>(null);
  /** False once this panel is closed or switched to another graph: a late reply must not rewrite another editor. */
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, [id]);

  const refresh = useCallback(async () => {
    const mine = ++request.current;
    try {
      const { rows, undo } = await client.getGraphV2History(id);
      if (mine === request.current) setLoad({ state: 'ready', rows: [...rows].reverse(), undo: undo !== false });
    } catch {
      if (mine === request.current) setLoad({ state: 'error' });
    }
  }, [client, id]);
  useEffect(() => { void refresh(); return () => { request.current++; }; }, [refresh]);

  const restore = async (key: string, target: { row: number } | { toHash: string }, why: string, confirmed = false) => {
    if (busy !== null) return;
    if (hasUnappliedEdits && !confirmed) { setConfirm({ key, target, why }); return; }
    setConfirm(null);
    setBusy(key);
    setFailed(null);
    setRestored(null);
    try {
      const session = await rollbackV2(client, id, target, why);
      if (!alive.current) return;
      onRestored(session);
      setRestored(session.hash);
      await refresh();
    } catch (error) {
      if (alive.current) setFailed(undoRefusal(error, locale));
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  return (
    <section aria-label={`${id} 적용 이력`} className="flex min-h-0 flex-1 flex-col bg-surface">
      <header className="flex items-center gap-2 border-b border-border px-3 py-2">
        <History className="h-4 w-4 text-text-tertiary" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{id} · 적용 이력</h2>
        <button type="button" onClick={() => { request.current++; onClose(); }} aria-label="적용 이력 닫기" className="rounded p-1 text-text-tertiary hover:bg-surface-elevated">
          <X className="h-4 w-4" />
        </button>
      </header>
      {confirm && (
        <div role="alertdialog" aria-label="적용 안 된 편집" className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs">
          <span className="min-w-0 flex-1 text-amber-600">초안에 아직 적용하지 않은 편집이 있습니다. 되돌리면 그 편집은 사라집니다.</span>
          <button type="button" onClick={() => void restore(confirm.key, confirm.target, confirm.why, true)}
            className="shrink-0 rounded-md border border-border px-2 py-1 text-text-primary hover:bg-surface-elevated">버리고 되돌리기</button>
          <button type="button" onClick={() => setConfirm(null)}
            className="shrink-0 rounded-md border border-border px-2 py-1 text-text-primary hover:bg-surface-elevated">취소</button>
        </div>
      )}
      {restored && <p role="status" className="border-b border-border px-3 py-2 text-xs text-success">{`판 ${restored.slice(0, 12)} 으로 되돌렸습니다 — 초안이 그 판에서 이어집니다.`}</p>}
      {failed && <p role="alert" className="border-b border-border px-3 py-2 text-xs text-error">{failed}</p>}
      {load.state === 'loading' ? (
        <p role="status" className="flex items-center gap-2 px-3 py-4 text-xs text-text-tertiary"><Loader2 className="h-3 w-3 animate-spin" />이력을 읽는 중…</p>
      ) : load.state === 'error' ? (
        <p role="alert" className="flex items-center gap-2 px-3 py-4 text-xs text-error"><AlertCircle className="h-3 w-3" />이력을 읽지 못했습니다.</p>
      ) : load.rows.length === 0 ? (
        <p className="px-3 py-4 text-xs text-text-tertiary">아직 적용한 판이 없습니다</p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {load.rows.map((row) => (
            <li key={row.seq} aria-label={`이력 ${row.seq}`} className="border-b border-border px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="shrink-0 font-medium">{`#${row.seq} ${row.action === 'apply' ? '적용' : '되돌림'}`}</span>
                <span className="min-w-0 flex-1 truncate text-text-primary" title={row.what}>{row.what || '—'}</span>
                <code className={`shrink-0 ${row.toHash === activeHash ? 'text-success' : 'text-text-tertiary'}`}>{row.toHash.slice(0, 12)}</code>
              </div>
              <div className="mt-1 flex items-center gap-2 text-text-tertiary">
                <span className="min-w-0 flex-1 truncate" title={`${row.why} · ${row.by} · ${row.at}`}>{`${row.why} · ${row.by} · ${new Date(row.at).toLocaleString()}`}</span>
                {load.undo && <button type="button" disabled={busy !== null} onClick={() => void restore(`undo-${row.seq}`, { row: row.seq }, `undo #${row.seq}`)}
                  className="shrink-0 rounded-md border border-border px-2 py-1 text-text-primary hover:bg-surface-elevated disabled:opacity-50">
                  {busy === `undo-${row.seq}` ? '되돌리는 중…' : '되돌리기'}
                </button>}
                {load.undo && row.toHash !== activeHash && (
                  <button type="button" disabled={busy !== null} onClick={() => void restore(`to-${row.seq}`, { toHash: row.toHash }, `back to #${row.seq}`)}
                    className="shrink-0 rounded-md border border-border px-2 py-1 text-text-primary hover:bg-surface-elevated disabled:opacity-50">
                    {busy === `to-${row.seq}` ? '바꾸는 중…' : '이 판으로'}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
