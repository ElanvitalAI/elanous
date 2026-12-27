'use client';

// PR #4.5 — 세션 잊기 confirmation. picker hover 의 🗑 또는 SessionPill
// dropdown 의 "이 세션 잊기" 가 호출. 단순 modal — backdrop 클릭 / Esc
// 로 cancel.

import { useEffect } from 'react';
import { Trash2 } from 'lucide-react';
import type { SessionSummary } from '@/lib/sessions-service';
import { useWords } from '@/lib/screen-words';

export interface SessionDeleteConfirmProps {
  open: boolean;
  session: SessionSummary | null;
  onCancel: () => void;
  onConfirm: () => void;
  busy?: boolean;
  /** Why the last attempt failed — shown inside the dialog, which stays open (nothing was removed). */
  error?: string | null;
}

export function SessionDeleteConfirm({
  open,
  session,
  onCancel,
  onConfirm,
  busy,
  error,
}: SessionDeleteConfirmProps) {
  const t = useWords();
  useEffect(() => {
    if (!open) return;
    // The dialog is the top layer: it takes Esc in the capture phase and stops it, so a layer beneath that also
    // listens on document (the phone list drawer) is not closed by the same key (#38333 REVIEW-1).
    const doc = document;
    const onEsc = (e: KeyboardEvent): void => {
      // An Esc that ends an IME composition is the composition's, not the dialog's.
      if (e.key !== 'Escape' || e.isComposing) return;
      e.stopPropagation();
      onCancel();
    };
    doc.addEventListener('keydown', onEsc, true);
    return () => doc.removeEventListener('keydown', onEsc, true);
  }, [open, onCancel]);

  if (!open || !session) return null;

  const preview = session.lastMsgPreview ?? t('(empty conversation)');

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40"
      onClick={onCancel}
    >
      <div
        data-elanous-delete-panel
        onClick={(e) => e.stopPropagation()}
        className="w-[min(420px,calc(100vw-2rem))] rounded-lg border border-border bg-card p-5 shadow-lg"
      >
        <div className="flex items-start gap-3">
          <Trash2 className="mt-0.5 h-5 w-5 shrink-0 text-rose-500" aria-hidden />
          <div className="min-w-0 space-y-2">
            <h2 className="text-base font-semibold">{t('Delete conversation')}</h2>
            <p className="truncate font-mono text-xs text-muted-foreground">
              "{preview}"
            </p>
            <p className="text-xs text-muted-foreground">
              {session.origin && (
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono uppercase mr-1.5">
                  {session.origin}
                </span>
              )}
              {t('{count} messages', { count: session.msgCount })}
            </p>
            <p className="text-sm">
              {t('This deletes the conversation for good. It cannot be brought back, and another device that has it open cannot go on with it.')}
            </p>
          </div>
        </div>
        {error && (
          <p role="status" data-elanous-delete-error className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
            {t('It was not deleted: {why}', { why: error })}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-sm hover:bg-secondary disabled:opacity-50"
          >
            {t('Cancel')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="rounded-md bg-rose-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-rose-600 disabled:opacity-50"
          >
            {t(busy ? 'Deleting…' : 'Delete')}
          </button>
        </div>
      </div>
    </div>
  );
}
