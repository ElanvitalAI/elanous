'use client';

// Beside the chosen words: give them to the AI, see its change in the chat's own card, and only then take it.
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, showTooltip, type Tooltip } from '@codemirror/view';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { DiffBlock } from '@/components/chat/blocks/DiffBlock';
import { answered, askText, changeOf } from './ask-part';

/** One question to the person's AI, apart from every chat. */
export type AskAi = (text: string, signal: AbortSignal) => Promise<string>;
export interface AskPartOptions { readonly ask: () => AskAi | undefined; readonly words: (text: string) => string; readonly name: string }
interface Part { readonly from: number; readonly to: number; readonly held: boolean; readonly pressed: boolean; readonly focus: boolean; readonly tip: Tooltip | null }

const hold = StateEffect.define<boolean>(), press = StateEffect.define<boolean>(), focusing = StateEffect.define<boolean>();
type Stage = { readonly at: 'button' | 'wish' | 'working' } | { readonly at: 'answer'; readonly before: string; readonly after: string };

export function AskPart({ view, part, options }: { view: EditorView; part: () => { from: number; to: number }; options: AskPartOptions }) {
  const { words: t } = options;
  const [stage, setStage] = useState<Stage>({ at: 'button' });
  const [wish, setWish] = useState(''), [told, setTold] = useState('');
  const box = useRef<HTMLTextAreaElement>(null), running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => { if (stage.at === 'wish') box.current?.focus(); }, [stage.at]);
  const close = () => { running.current?.abort(); view.dispatch({ effects: hold.of(false) }); view.focus(); };
  const send = async () => {
    const ask = options.ask(), { from, to } = part(), before = view.state.sliceDoc(from, to);
    if (!ask || !wish.trim() || !before.trim()) return;
    const own = running.current = new AbortController();
    setTold(''); setStage({ at: 'working' });
    try {
      const after = answered(await ask(askText(view.state.doc.toString(), from, to, wish), own.signal), before);
      if (own.signal.aborted) return;
      if (!after.trim() || after === before) { setTold('The AI changed nothing. Say it in other words.'); setStage({ at: 'wish' }); return; }
      setStage({ at: 'answer', before, after });
    } catch { if (!own.signal.aborted) { setTold('The AI could not be reached. Try again in a moment, or check the AI connection in Settings.'); setStage({ at: 'wish' }); } }
  };
  const take = () => {
    if (stage.at !== 'answer') return;
    const { from, to } = part();
    if (view.state.sliceDoc(from, to) !== stage.before) { setTold('This part was changed in the meantime. Ask once more.'); setStage({ at: 'wish' }); return; }
    view.dispatch({ changes: { from, to, insert: stage.after }, selection: { anchor: from + stage.after.length }, effects: hold.of(false), userEvent: 'input.complete' });
    view.focus();
  };
  const small = 'inline-flex h-8 items-center rounded-md px-3 text-[13px] max-sm:h-12 max-sm:text-base', quiet = `${small} text-muted-foreground hover:bg-muted hover:text-foreground`, main = `${small} bg-primary font-medium text-primary-foreground disabled:opacity-50`;
  if (stage.at === 'button') return <button type="button" data-el="md-ask" className={`${small} hover:bg-muted`} onMouseDown={(event) => event.preventDefault()}
    onClick={() => { view.dispatch({ effects: hold.of(true) }); setStage({ at: 'wish' }); }}>{t('Let the assistant do it')}</button>;
  return <div data-el="md-ask-box" className="w-[min(420px,calc(100vw-32px))] space-y-2 p-2 text-[13px]" onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { event.stopPropagation(); close(); } }}>
    {told && <p role="alert">{t(told)}</p>}
    {stage.at === 'wish' && <>
      <textarea ref={box} rows={2} value={wish} data-el="md-ask-wish" aria-label={t('What should change in this part?')} placeholder={t('What should change in this part?')} onChange={(event) => setWish(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void send(); } }}
        className="block w-full resize-none rounded-md border border-border bg-background px-2 py-1 text-[13px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:text-base" />
      <div className="flex justify-end gap-1"><button type="button" className={quiet} onClick={close}>{t('Cancel')}</button><button type="button" data-el="md-ask-send" className={main} disabled={!wish.trim()} onClick={() => void send()}>{t('Send')}</button></div>
    </>}
    {stage.at === 'working' && <div className="flex items-center gap-2"><span className="flex-1 text-muted-foreground" aria-live="polite">{t('Working…')}</span><button type="button" className={quiet} onClick={() => { running.current?.abort(); setStage({ at: 'wish' }); }}>{t('Stop')}</button></div>}
    {stage.at === 'answer' && <>
      <div className="max-h-[40vh] overflow-auto"><DiffBlock preview block={changeOf(options.name, view.state.doc.lineAt(part().from).number, stage.before, stage.after)} /></div>
      <div className="flex justify-end gap-1"><button type="button" className={quiet} onClick={close}>{t('Leave as it was')}</button><button type="button" className={quiet} onClick={() => setStage({ at: 'wish' })}>{t('Ask again')}</button><button type="button" data-el="md-ask-take" className={main} onClick={take}>{t('Change it')}</button></div>
    </>}
  </div>;
}

export function askPart(options: AskPartOptions): Extension {
  const create: Tooltip['create'] = (view) => {
    const dom = document.createElement('div'), root = createRoot(dom);
    dom.className = 'md-ask';
    root.render(<AskPart view={view} options={options} part={() => { const own = view.state.field(field); return { from: own.from, to: own.to }; }} />);
    return { dom, destroy: () => { setTimeout(() => root.unmount(), 0); } }; // wait-reason: a root cannot go while it is drawing
  };
  const field = StateField.define<Part>({
    create: () => ({ from: 0, to: 0, held: false, pressed: false, focus: false, tip: null }),
    update(old, tr) {
      let { held, pressed, focus } = old;
      for (const effect of tr.effects) { if (effect.is(hold)) held = effect.value; else if (effect.is(press)) pressed = effect.value; else if (effect.is(focusing)) focus = effect.value; }
      const { main } = tr.state.selection, kept = held && old.held;
      const from = kept ? tr.changes.mapPos(old.from, 1) : held ? old.from : main.from, to = Math.max(from, kept ? tr.changes.mapPos(old.to, -1) : held ? old.to : main.to);
      // After an answer was taken the cursor stands behind it: nothing is chosen.
      const shown = !!options.ask() && !tr.state.readOnly && (held || (focus && !pressed && !main.empty && tr.state.sliceDoc(from, Math.min(to, from + 400)).trim() !== ''));
      const tip = !shown ? null : old.tip?.pos === to ? old.tip : { pos: to, above: false, create };
      return { from, to, held, pressed, focus, tip };
    },
    provide: (own) => showTooltip.from(own, (part) => part.tip),
  });
  return [
    field, EditorView.focusChangeEffect.of((_state, now) => focusing.of(now)),
    // While the mouse still draws the choice nothing stands in its way.
    EditorView.domEventHandlers({ mousedown(_event, view) {
      view.dispatch({ effects: press.of(true) });
      window.addEventListener('mouseup', () => { if (view.dom.isConnected) view.dispatch({ effects: press.of(false) }); }, { once: true });
      return false;
    } }),
  ];
}
