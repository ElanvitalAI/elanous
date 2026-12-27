'use client';

// DESKTOP-TERMINAL-MODE-CONDUCTOR-CHAT (대표 12-08 · §4f) — the conductor tools above the Terminal mode's top-right chat:
// send one line to the chosen cells (the person's click is the approval, as for any broadcast) · a one-line summary per
// cell · one suggested next cell (a picker item — nothing runs until the person clicks it). The results join the same
// conversation (CONDUCTOR_NOTE_EVENT). With no terminal cell the tools are off and one line says why.
import { useState } from 'react';
import { debugLog } from '@/lib/debug';
import { useWords } from '@/lib/screen-words';
import {
  conductorSuggest, conductorSummary, conductorToolsOn, planCellsSend, stateWord,
  type ChatView, type ConductorContext,
} from '@/lib/conductor-view';

const button = 'rounded border border-border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-40';

export interface ConductorBarProps {
  readonly view: ChatView;
  readonly context: ConductorContext;
  readonly emptyNote: string;
  /** Write one line into one terminal (the cells' existing input path). */
  readonly write: (terminalId: string, data: string) => Promise<void>;
  readonly onFocus: (cellId: string) => void;
  readonly onNote: (text: string) => void;
}

export function ConductorBar({ view, context, emptyNote, write, onFocus, onNote }: ConductorBarProps) {
  const t = useWords();
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(new Set());
  const [line, setLine] = useState('');
  const [busy, setBusy] = useState(false);
  const [suggestion, setSuggestion] = useState<{ id: string; label: string } | null>(null);
  if (view !== 'conductor') return null;
  const on = conductorToolsOn(view, context);
  const chosen = context.rows.filter((row) => !unchecked.has(row.id)).map((row) => row.id);
  const log = (tool: string, cells: number) => debugLog('desktop.conductor.tool', { tool, cells });
  const send = async () => {
    const plan = planCellsSend(context, chosen, line);
    if (plan.length === 0 || busy) return;
    setBusy(true);
    let sent = 0;
    try {
      for (const step of plan) {
        try { await write(step.terminalId, step.data); sent++; } catch (reason) { debugLog('desktop.conductor.send-error', { reason: String(reason) }); }
      }
    } finally { setBusy(false); }
    log('cells.send', sent);
    const failed = plan.length - sent;
    onNote(`${t(plan.length === 1 ? 'Sent «{line}» to {sent} of {all} cell.' : 'Sent «{line}» to {sent} of {all} cells.', { line: line.trim(), sent, all: plan.length })}${failed > 0 ? ` ${t('{count} could not be reached.', { count: failed })}` : ''}`);
    setLine('');
  };
  return (
    <div data-el="conductor-view" data-conductor-tools={on ? 'on' : 'off'} className="flex shrink-0 flex-col gap-1 border-b border-border px-2 py-1 text-xs">
      <div className="flex items-center gap-2">
        <strong data-el="conductor-label">{t('Conductor')}</strong>
        {on && <span className="text-muted-foreground">{t('{count} cells', { count: context.rows.length + context.more })}</span>}
      </div>
      {!on ? <p role="status" data-el="conductor-empty" className="text-muted-foreground">{t(emptyNote)}</p> : <>
        <ul aria-label={t('Conducted cells')} className="flex flex-wrap gap-1">
          {context.rows.map((row) => <li key={row.id}>
            <label data-el="conductor-cell" data-cell={row.id} data-state={row.state} className="inline-flex items-center gap-1 rounded bg-muted px-1.5">
              <input type="checkbox" checked={!unchecked.has(row.id)} onChange={(event) => {
                const checked = event.currentTarget.checked;
                setUnchecked((prev) => { const next = new Set(prev); if (checked) next.delete(row.id); else next.add(row.id); return next; });
              }} />
              {row.body} · {t(stateWord(row.state))}
            </label>
          </li>)}
          {context.more > 0 && <li data-el="conductor-more" className="px-1 text-muted-foreground">{t('+{count} more', { count: context.more })}</li>}
        </ul>
        <form className="flex flex-wrap gap-1" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          <input data-el="conductor-line" aria-label={t('Line for the chosen cells')} value={line} onChange={(event) => setLine(event.currentTarget.value)}
            placeholder={t('A line for the chosen cells')} className="min-w-0 grow basis-40 rounded border border-border bg-background px-2 py-0.5" />
          <button type="submit" data-el="conductor-send" className={button} disabled={busy || !line.trim() || chosen.length === 0}>{t('Send')}</button>
          <button type="button" data-el="conductor-summary" className={button} onClick={() => {
            const lines = conductorSummary(context, t);
            log('cells.summary', context.rows.length);
            onNote(lines.join('\n'));
          }}>{t('Summary')}</button>
          <button type="button" data-el="conductor-suggest" className={button} onClick={() => {
            const next = conductorSuggest(context, t);
            log('cells.suggest', next ? 1 : 0);
            setSuggestion(next);
          }}>{t('Suggest')}</button>
        </form>
        {suggestion && <button type="button" data-el="conductor-suggestion" data-cell={suggestion.id} className={`${button} self-start`}
          onClick={() => { onFocus(suggestion.id); setSuggestion(null); }}>{t('Look at {name}', { name: suggestion.label })} →</button>}
      </>}
    </div>
  );
}
