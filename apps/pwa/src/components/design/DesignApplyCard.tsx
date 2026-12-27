'use client';

import { useEffect, useRef, useState } from 'react';
import { useWords } from '../../lib/screen-words';
import { requestDesignApply, type DesignApplyAction, type DesignApplyClient, type DesignApplyResult } from '../../lib/design/design-boards-client';

const buttonStyle = 'rounded-md border border-border px-2 py-1 text-sm disabled:opacity-50';

export function DesignApplyCard({ client, boardId, dataEl, properties, disabled, preview, clearPreview, refreshComputed }: {
  preview?: () => Promise<boolean>;
  clearPreview?: () => Promise<boolean>;
  refreshComputed?: () => Promise<string | null>;
  client: DesignApplyClient;
  boardId: string;
  dataEl: string;
  properties: Record<string, string>;
  disabled: boolean;
}) {
  const t = useWords();
  const [outcome, setOutcome] = useState<{ version: number; result: Extract<DesignApplyResult, { ok: true }> | null; error: string | null; uncertain?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [computed, setComputed] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [approvedId, setApprovedId] = useState<{ version: number; id: string } | null>(null);
  const [applied, setApplied] = useState(false);
  const inFlight = useRef(false);
  // Compare values rather than object identity: the editor may recreate an equivalent properties object.
  // Increment on every change, including A→B→A, so an old response can never become current again.
  const key = JSON.stringify([boardId, dataEl, disabled, Object.entries(properties).sort(([a], [b]) => a.localeCompare(b))]);
  const current = useRef({ key, client, version: 0 });
  if (current.current.key !== key || current.current.client !== client) {
    current.current = { key, client, version: current.current.version + 1 };
  }
  const version = current.current.version;
  const result = outcome?.version === version ? outcome.result : null;
  const error = outcome?.version === version ? outcome.error : null;
  const receiptKey = `design-apply:${boardId}`;
  useEffect(() => {
    const id = window.sessionStorage?.getItem(receiptKey);
    if (!id) return;
    let cancelled = false;
    void requestDesignApply(client, boardId, { action: 'status', id }).then(reply => {
      if (cancelled || current.current.version !== version) return;
      if (!reply.ok || reply.status !== 'approved') {
        window.sessionStorage?.removeItem(receiptKey);
        return;
      }
      setApprovedId({ version, id });
      setApplied(reply.applied === true);
      setOutcome({ version, result: reply, error: null });
    });
    return () => { cancelled = true; };
  }, [receiptKey, client, boardId, version]);
  useEffect(() => {
    if (!approvedId || approvedId.version !== version || disabled || applied) return;
    let cancelled = false;
    let checking = false;
    const timer = window.setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const reply = await requestDesignApply(client, boardId, { action: 'status', id: approvedId.id });
        if (!cancelled && current.current.version === version && reply.ok && reply.status === 'approved' && reply.applied) {
          setApplied(true);
          window.location.reload();
        }
      } catch { /* A transient polling failure must not create another goal or refresh early. */ }
      finally { checking = false; }
    }, 3000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [approvedId, version, disabled, applied, client, boardId]);

  const send = async (action: DesignApplyAction) => {
    if (inFlight.current || disabled || current.current.version !== version) return;
    if (action.action === 'rollback') {
      if (approvedId?.version !== version || approvedId.id !== action.id) return;
    } else if (action.action !== 'preview' && (result?.status !== 'ready' || result.id !== action.id)) return;
    inFlight.current = true;
    setBusy(true);
    setOutcome(null);
    try {
      if (action.action === 'preview' && preview) {
        const shown = await preview().catch(() => false);
        if (current.current.version !== version) return;
        if (!shown) {
          setOutcome({ version, result: null, error: t('Browser preview unavailable. Open the linked local page and retry.') });
          return;
        }
      }
      let reply = await requestDesignApply(client, boardId, action);
      if (current.current.version !== version) return;
      // A closed card after an approval may mean its success response was lost.
      if (action.action === 'approve' && !reply.ok && reply.status === 409 && reply.reason === 'confirmation closed or expired') {
        reply = await requestDesignApply(client, boardId, { action: 'status', id: action.id });
        if (current.current.version !== version) return;
        if (!reply.ok) {
          setOutcome({ version, result, uncertain: true, error: t('The approval result is unknown. Check the existing goal before creating another.') });
          return;
        }
      }
      if (!reply.ok && (action.action === 'apply' || action.action === 'preview') && clearPreview) {
        const cleared = await clearPreview().catch(() => false);
        if (current.current.version !== version) return;
        if (!cleared) {
          setOutcome({ version, result: null, error: `${reply.reason} ${t('The temporary browser preview could not be cleared.')}` });
          return;
        }
      }
      if (action.action === 'apply' && !reply.ok && reply.status === 0) {
        setOutcome({ version, result, uncertain: true, error: t('The apply result is unknown. Check the CSS file before trying again.') });
      } else if (action.action === 'status' && !reply.ok) {
        setOutcome({ version, result, uncertain: true, error: t('The approval result is unknown. Check the existing goal before creating another.') });
      } else if (reply.ok) {
        if (reply.status === 'approved') {
          if (action.action === 'preview') {
            setOutcome({ version, result: null, error: t('Unexpected approval response. Check the existing goal.') });
            return;
          }
          setApprovedId({ version, id: action.id });
          window.sessionStorage?.setItem(receiptKey, action.id);
          setApplied(reply.applied === true);
        }
        if (reply.status === 'rolled-back') {
          setApplied(false);
          setApprovedId(null);
          window.sessionStorage?.removeItem(receiptKey);
        }
        if (reply.status === 'applied') {
          const value = refreshComputed ? await refreshComputed().catch(() => null) : null;
          if (current.current.version !== version) return;
          setComputed(value);
          setRefreshError(value ? null : t('CSS was saved, but the linked preview could not be refreshed.'));
        }
        setOutcome({ version, result: reply, error: null });
      }
      else setOutcome({ version, result: reply.status === 409 ? null : result, error: reply.reason });
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <section data-el="design.canvas.apply" className="space-y-2 border-t border-border pt-3" aria-busy={busy}>
      {result?.status === 'ready' ? (
        <section className="space-y-2 rounded-md border border-border p-2" aria-label={t('Review code changes')} data-el="design.canvas.apply.confirm">
          <h3 className="break-all text-sm font-medium">{result.file}</h3>
          <pre className="max-h-64 overflow-auto rounded bg-muted p-2 text-xs">{result.diff}</pre>
          <div className="flex gap-2">
            {outcome?.uncertain && <button type="button" className={buttonStyle} disabled={busy || disabled} data-el="design.canvas.apply.status"
              onClick={() => void send({ action: 'status', id: result.id })}>{t('Check approval result again')}</button>}
            <button type="button" className={buttonStyle} disabled={busy || disabled || outcome?.uncertain} data-el="design.canvas.apply.write"
              onClick={() => void send({ action: 'apply', id: result.id })}>{t('Apply CSS')}</button>
            <button type="button" className={buttonStyle} disabled={busy || disabled || outcome?.uncertain} data-el="design.canvas.apply.approve"
              onClick={() => void send({ action: 'approve', id: result.id })}>{t('Approve and create goal')}</button>
            <button type="button" className={buttonStyle} disabled={busy || disabled || outcome?.uncertain} data-el="design.canvas.apply.reject"
              onClick={() => void send({ action: 'reject', id: result.id })}>{t('Reject')}</button>
          </div>
        </section>
      ) : (
        <button type="button" className={buttonStyle} disabled={disabled || busy || !Object.keys(properties).length}
          data-el="design.canvas.apply.preview" onClick={() => void send({ action: 'preview', dataEl, properties })}>{preview ? t('Preview on site and draft diff') : t('Review code diff')}</button>
      )}
      {result?.status === 'approved' && <p className="break-all text-xs" role="status">{t('Harness goal created')} <code>{result.goalFile}</code> · {applied ? t('CSS applied. Check the changed screen.') : t('CSS is not applied yet. The browser will refresh when application is confirmed.')}</p>}
      {result?.status === 'approved' && approvedId?.version === version && applied && <button type="button" className={buttonStyle} disabled={busy || disabled}
        onClick={() => void send({ action: 'rollback', id: approvedId.id })}>{t('Conditionally roll back CSS')}</button>}
      {result?.status === 'applied' && <p role="status">{computed ? t('CSS saved. Preview: {value}', { value: computed }) : refreshError}</p>}
      {result?.status === 'rolled-back' && <p role="status">{t('CSS rolled back')}</p>}
      {result?.status === 'rejected' && <p className="text-xs" role="status">{t('Change rejected')}</p>}
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </section>
  );
}
