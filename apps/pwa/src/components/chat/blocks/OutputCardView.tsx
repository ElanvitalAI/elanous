'use client';

// COEVO-CHAT-CARD-THREE-DOORS — the chat's computer-use result card: result line, blocked step, three doors and a correction.
// A door click or a correction posts the card back to the daemon (POST OUTPUT_CARD_ACTION_PATH), which saves a draft only.
import { outputCardLayerRow } from '../../../../../../src/rtcu/output-card-types';
import { RtcuReplayView } from '@/components/views/RtcuReplayView';
import { viewTabKey } from '../../../../../../src/domains/view-contract';
import { useRef, useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { OUTPUT_CARD_ACTION_PATH, outputCardActionBody, type OutputCard, type OutputCardEvent } from '@/lib/output-card';

export function OutputCardView({ card }: { card: OutputCard }) {
  const daemon = useOptionalDaemon();
  const replayButton = useRef<HTMLButtonElement>(null);
  const [replayKey, setReplayKey] = useState<string | null>(null);
  const replayOpen = { view: 'rtcu-replay' as const, params: { ...card.ref } };
  const currentReplayKey = viewTabKey(replayOpen);
  const [saved, setSaved] = useState<readonly string[]>([]);
  const [correction, setCorrection] = useState('');
  /** Counts edits to the box: a kept correction clears it only if nothing was typed while it was in flight. */
  const edits = useRef(0);
  const [error, setError] = useState<string | null>(null);
  /** A correction repairs a finished run; a failed or needs-human card shows its one human action instead. */
  const canCorrect = card.status === 'done' && !!daemon;
  /** True once the daemon kept it; a failure leaves the card (and a typed correction) as it was, to try again. */
  const send = async (event: OutputCardEvent, mark: string): Promise<boolean> => {
    if (!daemon) return false;
    setError(null);
    try {
      await daemon.client.fetchJson<unknown>(OUTPUT_CARD_ACTION_PATH, { method: 'POST', body: outputCardActionBody(card, event) });
      setSaved(prev => prev.includes(mark) ? prev : [...prev, mark]);
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
  };
  return <section data-elanous-output-card data-run-id={card.ref.run} data-status={card.status}
    className="my-2 max-w-xl rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
    <div data-output-card-result className="font-semibold">{card.result}</div>
    <div className="mt-1 text-muted-foreground">{card.title}</div>
    {card.blocked && <div role="alert" className="mt-2 text-destructive">{card.blocked.what} — {card.blocked.humanAction}</div>}
    <div data-output-card-evidence className="mt-2 text-xs text-muted-foreground">
      Evidence: {card.evidence.frameHashes.length} frames · {card.evidence.mode}
    </div>
    <div data-output-card-layers className="mt-1 text-xs text-muted-foreground">
      {outputCardLayerRow(card.evidence.layerCounts)}
    </div>
    <button ref={replayButton} type="button" data-output-card-replay onClick={() => setReplayKey(currentReplayKey)}
      className="mt-2 inline-block text-xs underline">{card.replay.label}</button>
    {replayKey === currentReplayKey && <RtcuReplayView key={currentReplayKey} card={card} open={replayOpen} onClose={() => { setReplayKey(null); replayButton.current?.focus(); }} />}
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {card.buttons.map(button => <button key={button.door} type="button" data-output-card-door={button.door}
        disabled={button.disabled || !daemon} data-saved={saved.includes(button.door) ? 'true' : 'false'}
        onClick={() => send({ door: button.door, runId: button.runId }, button.door)}
        className="rounded-md border border-border px-2 py-1 text-xs">{saved.includes(button.door) ? '✓ ' : ''}{button.label}</button>)}
    </div>
    <form className="mt-2 flex gap-2" data-output-card-correction onSubmit={event => {
      event.preventDefault();
      const text = correction.trim();
      // Clear only what was sent: any edit made while the request was in flight stays.
      const at = edits.current;
      return text && canCorrect ? send({ correction: text }, 'repair').then(ok => { if (ok && edits.current === at) setCorrection(''); }) : undefined;
    }}>
      <input value={correction} onChange={event => { edits.current++; setCorrection(event.target.value); }} disabled={!canCorrect} aria-label="Correction"
        className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs" />
      <button type="submit" disabled={!canCorrect || !correction.trim()} className="rounded-md border border-border px-2 py-1 text-xs">Correct</button>
    </form>
    {error && <p className="mt-2 text-destructive" role="alert">{error}</p>}
  </section>;
}
