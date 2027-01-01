'use client';

// CHAT-PICTURE-CHOICES — things to choose from by eye: pages, colors, diagrams, pictures. Pressing a card marks it, the button below says
// it in the chat. A choice is a word in the conversation, never an approval.
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MADE_PAGE_SANDBOX, madePageDoc } from '@/lib/made-page';
import { choicesOf, choicesSoFar, pickedLine, type Choice, type Choices } from '@/lib/choices';
import { withPageFont } from '@/lib/page-font';
import { useKorean, useWords } from '@/lib/screen-words';
import { renderMermaidSvg } from '@/components/vault/MermaidDiagram';
import { readMermaidThemePreference, selectMermaidTheme } from '@/components/vault/mermaid-theme';
import { pageDraftHtml, type PageDraft } from '../../../../../../src/design/page-drafts';
import { readColour } from '../../../../../../src/design/colour-kit';
import { ColourPanel } from '@/components/design/ColourPanel';
import { usePhoneLook } from '@/lib/phone-look';
import { AnswerArriving, AnswerElapsed, asksForOutside, diagramFile, diagramUrl, type DrawnDiagram } from './ChatDiagram';

/** Says a line in this conversation, as if the person had typed it. null: there is nowhere to say it (a shared or saved chat). */
export const SayInChat = createContext<((line: string) => void) | null>(null);

/** Put words in the composer without sending them. */
export const DraftInChat = createContext<((line: string) => void) | null>(null);

/** Takes these choices to the drawing board of Elanous Design as drafts side by side. null: there is no Design here. */
export const TakeToDesign = createContext<((list: Choices, picked: readonly number[]) => Promise<void>) | null>(null);

/** The window a draft is drawn in, so that a small card shows the page of a computer and not the one of a phone. */
const SCREEN = { width: 1280, height: 860 };

/** Drawn at its real size and made smaller; it takes no press and no key of its own. */
function PagePicture({ draft }: { draft: PageDraft }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const [html, setHtml] = useState<string | null>(null);
  useEffect(() => {
    let off = false;
    void withPageFont(pageDraftHtml(draft)).then((page) => { if (!off) setHtml(madePageDoc(page)); });
    return () => { off = true; };
  }, [draft]);
  useEffect(() => {
    const at = box.current;
    if (!at || typeof ResizeObserver === 'undefined') return;
    const seen = new ResizeObserver(() => setScale(at.clientWidth / SCREEN.width));
    seen.observe(at);
    return () => seen.disconnect();
  }, []);
  return <div ref={box} aria-hidden className="relative w-full overflow-hidden bg-white" style={{ aspectRatio: `${SCREEN.width}/${SCREEN.height}` }}>
    {html && scale > 0 && <iframe title={draft.title} srcDoc={html} sandbox={MADE_PAGE_SANDBOX} referrerPolicy="no-referrer" tabIndex={-1} data-elanous-choice-page
      className="pointer-events-none absolute left-0 top-0 border-0" style={{ ...SCREEN, transform: `scale(${scale})`, transformOrigin: '0 0' }} />}
  </div>;
}

function DiagramPicture({ source, large }: { source: string; large: boolean }) {
  const t = useWords();
  const id = `choice-diagram-${useId().replace(/[^\w-]/g, '')}`;
  const [drawn, setDrawn] = useState<DrawnDiagram | 'wrong' | null>(null);
  useEffect(() => {
    if (asksForOutside(source)) { setDrawn('wrong'); return; }
    let off = false;
    const theme = selectMermaidTheme(source, readMermaidThemePreference());
    renderMermaidSvg(id, source, theme, { htmlLabels: false }).then((svg) => { if (!off) setDrawn(diagramFile(svg, theme === 'dark') ?? 'wrong'); }, () => { if (!off) setDrawn('wrong'); });
    return () => { off = true; };
  }, [id, source]);
  if (drawn === 'wrong') return <span className="flex aspect-[4/3] items-center justify-center p-3 text-muted-foreground">{t('This one could not be drawn.')}</span>;
  return <span className={`relative block w-full ${large ? 'min-h-0 flex-1' : 'aspect-[4/3]'}`} style={drawn ? { background: drawn.ground } : undefined}>
    {drawn && <img src={diagramUrl(drawn.svg)} alt="" className="absolute inset-0 h-full w-full object-contain p-2" />}</span>;
}

function Picture({ choice, large = false }: { choice: Choice; large?: boolean }) {
  const { picture } = choice;
  if (picture.kind === 'page') return <PagePicture draft={picture.draft} />;
  if (picture.kind === 'diagram') return <DiagramPicture source={picture.source} large={large} />;
  if (picture.kind === 'image') return <img src={picture.src} alt="" className={large ? 'mx-auto max-h-[70vh] object-contain' : 'aspect-[4/3] w-full object-cover'} />;
  if (picture.kind === 'colors') return <span className={`flex w-full ${large ? 'h-[50vh]' : 'aspect-[4/3]'}`}>{picture.colors.map((color, i) => <span key={i} className="flex-1" style={{ background: color }} />)}</span>;
  return null;
}

const button = 'shrink-0 rounded border border-border px-2 py-0.5 font-medium hover:bg-muted disabled:opacity-50';

/** What is happening this second, so a card that is waiting never sits still. After 10 seconds of nothing new, the brain is named as slow. */
const WAITING = ['Reading the next words.', 'Still on this one.', 'The next part is on its way.', 'Putting the words in place.'] as const;
function waitingLine(elapsed: number, quiet: boolean): string {
  if (quiet && elapsed >= 10_000) return 'This is taking a while. A faster one is ready: type :model budget';
  return WAITING[Math.floor(elapsed / 1000) % WAITING.length]!;
}

function Cards({ list: given }: { list: Choices }) {
  const t = useWords();
  const phone = usePhoneLook();
  const design = useContext(TakeToDesign);
  // Colours the person changed on the card: they go into the next line and to the drawing board.
  const [changed, setChanged] = useState<Readonly<Record<number, readonly string[]>>>({});
  const [tuning, setTuning] = useState<number | null>(null);
  const [trouble, setTrouble] = useState('');
  const [going, setGoing] = useState(false);
  const list = useMemo<Choices>(() => ({ ...given, choices: given.choices.map((one, at) => (changed[at] && one.picture.kind === 'colors' ? { ...one, picture: { kind: 'colors', colors: changed[at]! } } : one)) }), [given, changed]);
  const elapsed = useContext(AnswerElapsed);
  const korean = useKorean();
  const say = useContext(SayInChat);
  const id = useId();
  const [picked, setPicked] = useState<readonly number[]>([]);
  const [said, setSaid] = useState<readonly number[] | null>(null);
  const [large, setLarge] = useState<number | null>(null);
  const { choices, many } = list;
  const last = choices.length - 1;
  const pick = (at: number): void => setPicked((was) => (many ? (was.includes(at) ? was.filter((one) => one !== at) : [...was, at].sort((a, b) => a - b)) : was[0] === at ? [] : [at]));
  const step = (by: number): void => setLarge((at) => (at === null ? null : Math.min(last, Math.max(0, at + by))));
  const open = large !== null;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setLarge(null);
      if (event.key === 'ArrowLeft') setLarge((at) => (at === null ? null : Math.max(0, at - 1)));
      if (event.key === 'ArrowRight') setLarge((at) => (at === null ? null : Math.min(last, at + 1)));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, last]);
  const only = picked.length === 1 ? choices[picked[0]!]!.picture : null;
  const drawable = design !== null && choices.some((one) => one.picture.kind === 'colors' || one.picture.kind === 'page');
  const go = async (): Promise<void> => { setGoing(true); setTrouble(''); try { await design!(list, picked); } catch (error) { setTrouble(error instanceof Error ? error.message : String(error)); } finally { setGoing(false); } };
  const names = (rows: readonly number[]): string => rows.map((at) => choices[at]!.name).join(', ');
  const shown = large === null ? null : choices[large]!;
  // On the phone, answers without a picture are buttons one under the other: a press says it.
  if (phone && say && !many && !list.making && choices.length > 0 && choices.every((one) => one.picture.kind === 'none')) {
    const main = said ? said[0] : 0;
    return <section data-elanous-choices data-elanous-choices-buttons aria-labelledby={list.question ? id : undefined} className="not-prose my-3 w-full">
      {list.question && <p id={id} className="mb-2.5">{list.question}</p>}
      <div className="space-y-2">{choices.map((choice, at) => <button key={choice.name} type="button" data-elanous-choice={at + 1} disabled={said !== null} aria-pressed={said !== null && at === main}
        onClick={() => { say(pickedLine(list, [at], korean, changed)); setSaid([at]); }}
        className={`block min-h-12 w-full rounded-xl px-4 py-2 text-center text-base font-semibold ${at === main ? 'bg-primary text-primary-foreground' : 'border border-border bg-card text-foreground'} ${said && at !== main ? 'opacity-50' : ''}`}>
        {choice.name}{choice.why && <span className="block font-normal opacity-80">{choice.why}</span>}</button>)}</div>
    </section>;
  }
  return (
    <section data-elanous-choices aria-labelledby={id} className="not-prose my-2 w-full rounded-lg border border-border bg-card text-xs">
      <p id={id} className="border-b border-border px-3 py-2 text-[13px] font-semibold">{list.question || t('Which one?')}{many && <span className="ml-2 text-xs font-normal text-muted-foreground">{t('You can pick several.')}</span>}</p>
      {list.making && <p role="status" data-elanous-choices-making className="border-b border-border px-3 py-1.5 text-muted-foreground">{t(list.making)} <span data-elanous-choices-waiting>{t(waitingLine(elapsed, list.choices.length === 0))}</span></p>}
      <ul className={`grid list-none grid-cols-2 gap-2.5 p-3 ${choices.length === 2 || choices.length === 4 ? '' : 'sm:grid-cols-3'}`}>
        {choices.map((choice, at) => (
          <li key={choice.name} className={`relative flex min-w-0 flex-col overflow-hidden rounded-md border bg-background ${picked.includes(at) ? 'border-foreground ring-1 ring-foreground' : 'border-border'}`}>
            <button type="button" data-elanous-choice={at + 1} aria-pressed={picked.includes(at)} onClick={() => pick(at)} className="flex flex-1 flex-col text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
              <Picture choice={choice} />
              <span className="block w-full border-t border-border px-2.5 pt-2 text-[13px] font-semibold">{at + 1}. {choice.name}</span>
              {choice.why && <span className="block px-2.5 pt-0.5 text-muted-foreground">{choice.why}</span>}
            </button>
            <span className="flex px-2.5 pb-2 pt-1.5">{choice.picture.kind !== 'none' && <button type="button" data-elanous-choice-large={at + 1} aria-label={`${t('See it large')}: ${choice.name}`} onClick={() => setLarge(at)} className={button}>{t('See it large')}</button>}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
        <span role="status" data-elanous-choices-said className="min-w-0 flex-1 text-muted-foreground">{said ? `${t('Said in the chat:')} ${names(said)}` : picked.length ? `${t('Picked:')} ${names(picked)}` : t('Press a card to pick it.')}</span>
        {only?.kind === 'colors' && <button type="button" data-elanous-choices-tune aria-expanded={tuning !== null} onClick={() => setTuning(tuning === null ? 0 : null)} className={button}>{t('Change the colours')}</button>}
        {drawable && !list.making && <button type="button" data-elanous-choices-design disabled={going} onClick={() => void go()} className={button}>{going ? t('Opening Design…') : t('In detail, in Design')}</button>}
        {say && <button type="button" data-elanous-choices-say disabled={!picked.length} onClick={() => { say(pickedLine(list, picked, korean, changed)); setTuning(null); setSaid(picked); setPicked([]); }}
          className="shrink-0 rounded bg-primary px-3 py-1 font-medium text-primary-foreground disabled:opacity-50">{t('Go with this')}</button>}
      </div>
      {trouble && <p role="alert" className="border-t border-border px-3 py-2 text-destructive">{t('Design could not be opened: {why}', { why: trouble })}</p>}
      {tuning !== null && only?.kind === 'colors' && <div data-elanous-choices-tuning className="space-y-2 border-t border-border p-3">
        <div className="flex flex-wrap gap-1.5">{only.colors.map((color, i) => <button key={i} type="button" aria-label={`${i + 1}. ${color}`} aria-pressed={i === tuning} onClick={() => setTuning(i)} className={`h-8 w-12 rounded border ${i === tuning ? 'border-foreground ring-2 ring-foreground/40' : 'border-border'}`} style={{ background: color }} />)}</div>
        <div className="max-w-sm"><ColourPanel value={only.colors[Math.min(tuning, only.colors.length - 1)]} used={only.colors.map((hex) => ({ hex: readColour(hex) ?? hex, times: 1 }))}
          onPick={(hex) => { const at = picked[0]!; setChanged((was) => ({ ...was, [at]: only.colors.map((old, i) => (i === tuning ? hex : old)) })); }} /></div>
      </div>}
      {shown && typeof document !== 'undefined' && createPortal(
        <div role="dialog" aria-modal="true" aria-label={shown.name} data-elanous-choice-full className="fixed inset-0 z-50 flex flex-col bg-background text-xs">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            <strong className="min-w-0 flex-1 truncate text-sm">{large! + 1}. {shown.name}</strong>
            <button type="button" data-elanous-choice-before disabled={large === 0} onClick={() => step(-1)} className={button}>{t('The one before')}</button>
            <button type="button" data-elanous-choice-next disabled={large === last} onClick={() => step(1)} className={button}>{t('The next one')}</button>
            <button type="button" data-elanous-choice-take aria-pressed={picked.includes(large!)} onClick={() => { if (!picked.includes(large!)) pick(large!); setLarge(null); }} className={button}>{t('Pick this one')}</button>
            <button type="button" autoFocus data-elanous-choice-close onClick={() => setLarge(null)} className={button}>{t('Close')}</button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-auto p-4"><div className="mx-auto flex w-full max-w-[min(80rem,calc((100vh-7rem)*1.488))] flex-1 flex-col"><Picture key={large} choice={shown} large /></div></div>
        </div>, document.body)}
    </section>
  );
}

/** What the card says while drafts are still arriving, from how many whole ones are already on it. */
function makingOf(ready: number, page: boolean): string {
  if (page && ready === 1) return 'Making the first page draft.';
  if (page && ready === 2) return 'Making the second page draft.';
  if (page) return 'Making the next page draft.';
  return ready === 1 ? 'Making the first choice.' : 'Making the next choice.';
}

/** `code`: the block as code — what shows when it is not a list to choose from. */
export function ChatChoices({ text, code }: { text: string; code: ReactNode }) {
  const t = useWords();
  const arriving = useContext(AnswerArriving);
  const elapsed = useContext(AnswerElapsed);
  const whole = choicesOf(text);
  // Each choice shows the moment its own object has closed. One that never closes is left out; the ones that did stay and can be chosen.
  let complete = false;
  try { JSON.parse(text); complete = true; } catch { /* Still arriving or truncated. */ }
  const growing = !whole && !complete ? choicesSoFar(text) : null;
  const shown = whole ?? (growing ? { ...growing, ...(arriving ? { making: makingOf(growing.choices.length, growing.choices.some((one) => one.picture.kind === 'page')) } : {}) } : null);
  const [read, setRead] = useState(() => ({ text, list: shown }));
  // The same words give the same list, so a card being pressed is not drawn anew with every render of the answer.
  if (read.text !== text || read.list?.making !== shown?.making || read.list?.choices.length !== shown?.choices.length) {
    const next = { text, list: shown }; setRead(next); return null;
  }
  if (read.list) return <Cards list={read.list} />;
  return arriving && !complete ? <p data-elanous-choices-writing className="not-prose my-2 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">{t('The choices are being written.')} <span data-elanous-choices-waiting>{t(waitingLine(elapsed, true))}</span></p> : <>{code}</>;
}
