'use client';

import { useId, useState } from 'react';
import { viewOpenErrors, viewTabKey, VIEW_CONTRACT, type ViewOpen } from '../../../../../src/domains/view-contract';
import { outputCardLayerRow, type OutputCard } from '../../../../../src/rtcu/output-card-types';

/** Read-only recorded evidence. Opening or stepping never invokes the computer-use runner. */
export function RtcuReplayView({ card, open, onClose, hosted = false }: { card: OutputCard; open: ViewOpen; onClose: () => void; hosted?: boolean }) {
  const [cursor, setCursor] = useState(0);
  const panelId = useId();
  const valid = viewOpenErrors(open).length === 0;
  const lines = card.evidence.stepLines ?? [];
  const index = Math.min(cursor, Math.max(0, lines.length - 1));
  const matches = open.view === 'rtcu-replay' && Object.entries(card.ref).every(([k, v]) => open.params[k] === v);
  return <section aria-label="Process replay" onKeyDown={event => { if (event.key === 'Escape') onClose(); }} data-view={VIEW_CONTRACT} data-view-kind="rtcu-replay"
    className={hosted ? 'overflow-auto rounded-xl border border-border bg-background p-4 text-foreground' : 'fixed inset-4 z-50 overflow-auto rounded-xl border border-border bg-background p-4 text-foreground shadow-xl'}>
    <header className="flex flex-wrap justify-end gap-3 border-b border-border pb-3">
      {!hosted && valid && <div role="tablist" aria-label="Open view tabs"><button type="button" role="tab" aria-selected="true"
        aria-controls={panelId} data-view-tab={viewTabKey(open)}>View process · {card.ref.run}</button></div>}
      <button type="button" autoFocus onClick={onClose}>Close process</button>
    </header>
    {!valid || !matches ? <p role="alert">Cannot open this process. Close it and reopen the result card.</p> :
      <div role="tabpanel" id={panelId} aria-label="View process" className="space-y-3 pt-3">
        <h2 className="text-lg font-semibold">{card.title}</h2>
        <p>{card.result}</p>
        <p data-replay-status>{card.status} · {card.evidence.mode}</p>
        <p>{outputCardLayerRow(card.evidence.layerCounts)}</p>
        {card.evidence.layerDetails?.map((line, i) => <p key={i}>{line}</p>)}
        {card.evidence.screenWarning && <p role="alert">{card.evidence.screenWarning}</p>}
        <p>Started: {card.evidence.startedAt ?? 'Unavailable'} · Ended: {card.evidence.endedAt ?? 'Unavailable'}</p>
        <p>Stop reason: {card.evidence.stopReason || 'Unavailable'}</p>
        {card.blocked && <p role="alert">{card.blocked.what} — {card.blocked.humanAction}</p>}
        {lines.length ? <>
          <p aria-live="polite" data-replay-step>Step {index + 1} of {lines.length}: {lines[index]}</p>
          <nav aria-label="Recorded steps" className="flex gap-3">
            <button type="button" disabled={index === 0} onClick={() => setCursor(index - 1)}>Previous step</button>
            <button type="button" disabled={index === lines.length - 1} onClick={() => setCursor(index + 1)}>Next step</button>
          </nav>
        </> : <p data-replay-empty>No recorded steps are available for this run.</p>}
        <details><summary>Frame references ({card.evidence.frameHashes.length})</summary>
          <p>Frame references are evidence identifiers; screen images are not included in this card.</p>
          {card.evidence.frameHashes.length ? <ol className="break-all">{card.evidence.frameHashes.map((hash, i) => <li key={i}>{hash}</li>)}</ol>
            : <p>No recorded frames are available for this run.</p>}
        </details>
      </div>}
  </section>;
}
