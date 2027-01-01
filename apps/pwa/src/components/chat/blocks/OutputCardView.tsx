'use client';

// COEVO-CHAT-CARD-THREE-DOORS — the chat's computer-use result card: result line, blocked step, three doors and a correction.
// A door click or a correction posts the card back to the daemon (POST OUTPUT_CARD_ACTION_PATH), which saves a draft only.
import { DrawnPicture } from './DrawnPicture';
import { timelineFromCard } from '../../../../../../src/rtcu/multi-os/timeline';
import { crossOsPlainSentence, crossOsResultLink } from '../../../../../../src/rtcu/multi-os/card-plain';
import { outputCardLayerRow } from '../../../../../../src/rtcu/output-card-types';
import { crossOsCardWords } from '../../../../../../src/rtcu/multi-os/card-words';
import { weaveDraftHref } from './WeaveDraftCard';
import { OutputCardDoorView, type OutputCardDoor, type OutputCardDoorDestination } from '@/components/views/OutputCardDoorView';
import { RtcuReplayView } from '@/components/views/RtcuReplayView';
import { useReplayTabHost } from '@/components/views/ReplayTabHost';
import { viewTabKey } from '../../../../../../src/domains/view-contract';
import { useEffect, useRef, useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { OUTPUT_CARD_ACTION_PATH, outputCardActionBody, type OutputCard, type OutputCardEvent } from '@/lib/output-card';
import { useKorean } from '@/lib/screen-words';
import { samePane } from '@/lib/desktop-work-embed';
import { screenResultWords } from '@/lib/screen-result-words';

function doorDestination(runId: string, door: OutputCardDoor, response: unknown): OutputCardDoorDestination | null {
  if (!response || typeof response !== 'object' || Array.isArray(response)) return null;
  const rec = response as Record<string, unknown>;
  const payload = rec.payload;
  if (rec.kind !== door || !payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  return { runId, door, payload: payload as Record<string, unknown> };
}

export function OutputCardView({ card }: { card: OutputCard }) {
  const korean = useKorean();
  const words = (text: string) => screenResultWords(text, korean);
  const daemon = useOptionalDaemon();
  const replayButton = useRef<HTMLButtonElement>(null);
  const replayHost = useReplayTabHost();
  const replayOwner = useRef({});
  const doorButtons = useRef<Partial<Record<OutputCardDoor, HTMLButtonElement | null>>>({});
  // Only the most recently selected destination may open or report an error.
  const destinationSelection = useRef(0);
  const [replayKey, setReplayKey] = useState<string | null>(null);
  const [openDoor, setOpenDoor] = useState<OutputCardDoorDestination | null>(null);
  const replayOpen = { view: 'rtcu-replay' as const, params: { ...card.ref } };
  const currentReplayKey = viewTabKey(replayOpen);
  useEffect(() => {
    setReplayKey(null);
    return () => replayHost?.discard(replayOwner.current, currentReplayKey);
  }, [currentReplayKey, replayHost]);
  const [saved, setSaved] = useState<readonly string[]>([]);
  const [correction, setCorrection] = useState('');
  /** Counts edits to the box: a kept correction clears it only if nothing was typed while it was in flight. */
  const edits = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [undoMessage, setUndoMessage] = useState<string | null>(null);
  const [undoBusy, setUndoBusy] = useState(false);
  /** A correction repairs a finished run; a failed or needs-human card shows its one human action instead. */
  const canCorrect = card.status === 'done' && !!daemon;
  /** True once the daemon kept it; a failure leaves the card (and a typed correction) as it was, to try again. */
  const send = async (event: OutputCardEvent, mark: string): Promise<boolean> => {
    if (!daemon) return false;
    const selection = 'door' in event ? ++destinationSelection.current : null;
    setError(null);
    try {
      const result = await daemon.client.fetchJson<unknown>(OUTPUT_CARD_ACTION_PATH, { method: 'POST', body: outputCardActionBody(card, event) });
      const dest = 'door' in event ? doorDestination(card.ref.run, event.door, result) : null;
      if ('door' in event && !dest) throw new Error('Invalid door response');
      setSaved(prev => prev.includes(mark) ? prev : [...prev, mark]);
      if (dest && selection === destinationSelection.current) {
        if (dest.door === 'weave' && typeof dest.payload.draftId === 'string') {
          window.location.assign(samePane(weaveDraftHref(dest.payload.draftId)));
        } else {
          setReplayKey(null);
          replayHost?.discard(replayOwner.current, currentReplayKey);
          setOpenDoor(dest);
        }
      }
      return true;
    } catch (e) { if (selection === null || selection === destinationSelection.current) setError(e instanceof Error ? e.message : String(e)); return false; }
  };
  // Some producers compose a result from the same two blocked fields; translate each without changing their values in the card.
  let displayResult = words(card.result);
  if (korean && card.blocked && displayResult === card.result) {
    for (const part of [card.blocked.what, card.blocked.humanAction]) {
      if (part) displayResult = displayResult.split(part).join(words(part));
    }
  }
  // A drawing is its own result: the picture and «Attach», without the inner steps.
  if (card.picture && card.status === 'done') return <section data-elanous-output-card data-run-id={card.ref.run} data-status={card.status} className="my-2 max-w-xl rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
    <div data-output-card-result className="font-semibold">{words(card.title)}</div>
    <DrawnPicture picture={card.picture} alt={card.result} />
  </section>;
  const timeline = timelineFromCard(card);
  const plainSentence = crossOsPlainSentence(card, korean, words);
  const resultLink = plainSentence ? crossOsResultLink(card, korean) : null;
  const line = (item: NonNullable<typeof timeline>['lines'][number], index: number) => <li key={index}>
    {item.at === null ? 'Time not looked at' : new Date(item.at).toISOString()} · {item.text}
  </li>;
  const duration = (ms: number | null) => ms === null ? 'not looked at' : `${ms / 1000} seconds`;
  const crossOs = crossOsCardWords(card, korean);
  const content = <>
    <div data-output-card-result className="font-semibold">{plainSentence ?? displayResult}</div>
    <div className="mt-1 text-muted-foreground">{words(card.title)}</div>
    {timeline && <div data-output-card-timeline className="mt-2 text-xs">
      <div>Timeline (Mac clock)</div>
      <ol>{timeline.lines.slice(0, 5).map(line)}</ol>
      {timeline.lines.length > 5 && <details><summary>Show the rest</summary><ol start={6}>{timeline.lines.slice(5).map(line)}</ol></details>}
      <div>Total: {duration(timeline.totalMs)} · Both working: {duration(timeline.overlapMs)}</div>
      <div>Longest wait: {timeline.longestWait ? `${duration(timeline.longestWait.durationMs)} — ${timeline.longestWait.reason}` : timeline.waitsLookedAt ? 'none observed' : 'not looked at'}</div>
    </div>}
    {card.blocked && <div role="alert" className="mt-2 text-destructive">{words(card.blocked.what)} — {words(card.blocked.humanAction)}</div>}
    <div data-output-card-evidence className="mt-2 text-xs text-muted-foreground">
      {korean ? `증거: 프레임 ${card.evidence.frameHashes.length}개` : `Evidence: ${card.evidence.frameHashes.length} frames`} · {words(card.evidence.mode)}
    </div>
    <div data-output-card-layers className="mt-1 text-xs text-muted-foreground">
      {words(outputCardLayerRow(card.evidence.layerCounts))}
      {card.evidence.layerDetails?.map((line, index) => <div key={index}>{words(line)}</div>)}
      {card.evidence.screenWarning && <div role="alert">{words(card.evidence.screenWarning)}</div>}
    </div>
    {card.evidence.surfaces && <div data-output-card-surfaces className="mt-1 text-xs text-muted-foreground">{words(`Took part: ${card.evidence.surfaces}`)}</div>}
  </>;
  return <section data-elanous-output-card data-run-id={card.ref.run} data-status={card.status}
    className="my-2 max-w-xl rounded-lg border border-border bg-card p-3 text-sm text-card-foreground">
    {crossOs && <>
      <div data-cross-os-result className="font-semibold">{crossOs.result}</div>
      {crossOs.places.map((place, index) => <div key={index}>{place}</div>)}
    </>}
    {plainSentence && (resultLink
      ? <a data-output-card-result-link href={resultLink.href} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-xs underline">{resultLink.label}</a>
      : <div data-output-card-no-result className="mt-2 text-xs text-muted-foreground">{korean ? '결과 파일이 없습니다.' : 'No result file was left.'}</div>)}
    <details open={crossOs ? undefined : true}>
    <summary hidden={!crossOs}>{korean ? '자세히' : 'Details'}</summary>
    {content}
    <button ref={replayButton} type="button" data-output-card-replay onClick={() => { destinationSelection.current++; setOpenDoor(null); if (replayHost) replayHost.open(replayOwner.current, card, () => replayButton.current?.focus()); else setReplayKey(currentReplayKey); }}
      className="mt-2 inline-block text-xs underline">{words(card.replay.label)}</button>
    {replayKey === currentReplayKey && <RtcuReplayView key={currentReplayKey} card={card} open={replayOpen} onClose={() => { setReplayKey(null); replayButton.current?.focus(); }} />}
    {openDoor && openDoor.runId === card.ref.run && <OutputCardDoorView destination={openDoor} onClose={() => {
      const closed = openDoor.door;
      setOpenDoor(null);
      doorButtons.current[closed]?.focus();
    }} />}
    {card.status === 'done' && <button type="button" disabled={!daemon || undoBusy} onClick={async () => {
      if (!daemon) return;
      setUndoBusy(true); setError(null); setUndoMessage(null);
      try {
        const result = await daemon.client.fetchJson<{ undone: string[]; leftAlone: { target: string; why: string }[] }>(OUTPUT_CARD_ACTION_PATH, {
          method: 'POST', body: outputCardActionBody(card, { undo: true, runId: card.ref.run }),
        });
        if (!Array.isArray(result.undone) || !Array.isArray(result.leftAlone)) throw new Error('Invalid undo response');
        setUndoMessage(korean
          ? [`복원: ${result.undone.length ? result.undone.join(', ') : '없음'}`, ...result.leftAlone.map(item => `그대로 둠: ${item.target} — ${item.why}`)].join('. ')
          : [`Restored: ${result.undone.length ? result.undone.join(', ') : 'nothing'}`, ...result.leftAlone.map(item => `Left alone: ${item.target} — ${item.why}`)].join('. '));
      } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
      finally { setUndoBusy(false); }
    }} className="ml-2 text-xs underline">{words('Undo')}</button>}
    {undoMessage && <p role="status" className="mt-2">{undoMessage}</p>}
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {card.buttons.map(button => <button key={button.door} ref={el => { doorButtons.current[button.door] = el; }} type="button" data-output-card-door={button.door}
        disabled={button.disabled || !daemon} data-saved={saved.includes(button.door) ? 'true' : 'false'}
        onClick={() => send({ door: button.door, runId: button.runId }, button.door)}
        className="rounded-md border border-border px-2 py-1 text-xs">{saved.includes(button.door) ? '✓ ' : ''}{words(button.label)}</button>)}
    </div>
    <form className="mt-2 flex gap-2" data-output-card-correction onSubmit={event => {
      event.preventDefault();
      const text = correction.trim();
      // Clear only what was sent: any edit made while the request was in flight stays.
      const at = edits.current;
      return text && canCorrect ? send({ correction: text }, 'repair').then(ok => { if (ok && edits.current === at) setCorrection(''); }) : undefined;
    }}>
      <input value={correction} onChange={event => { edits.current++; setCorrection(event.target.value); }} disabled={!canCorrect} aria-label={words('Correction')}
        className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs" />
      <button type="submit" disabled={!canCorrect || !correction.trim()} className="rounded-md border border-border px-2 py-1 text-xs">{words('Correct')}</button>
    </form>
    {error && <p className="mt-2 text-destructive" role="alert">{error}</p>}
    </details>
  </section>;
}
