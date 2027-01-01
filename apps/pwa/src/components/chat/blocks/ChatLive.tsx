'use client';

// CHAT-LIVE-WIDGET — a small calculator inside an answer: move a value and the numbers and bars under it follow. All sums are done here.
import { useContext, useId, useMemo, useState, type ReactNode } from 'react';
import { liveNumber, liveOf, nextLines, stepDigits, type LiveBlock, type LiveInput } from '@/lib/live-block';
import { useWords } from '@/lib/screen-words';
import { SayInChat } from './ChatChoices';
import { AnswerArriving } from './ChatDiagram';

function Input({ input, value, onChange }: { input: LiveInput; value: number; onChange: (value: number) => void }) {
  const id = useId();
  if (input.kind === 'switch') return <label className="flex items-center justify-between gap-3">
    <span className="text-muted-foreground">{input.label}</span>
    <input type="checkbox" role="switch" data-elanous-live-input={input.id} checked={value === 1} onChange={(event) => onChange(event.target.checked ? 1 : 0)} className="h-5 w-5 accent-primary" />
  </label>;
  if (input.kind === 'pick') return <fieldset className="min-w-0">
    <legend className="mb-1.5 text-muted-foreground">{input.label}</legend>
    <div className="flex flex-wrap gap-1.5">{input.options.map((one) => <button key={one.label} type="button" data-elanous-live-input={input.id} aria-pressed={one.value === value} onClick={() => onChange(one.value)}
      className={`rounded-full border px-3 py-1 ${one.value === value ? 'border-foreground bg-foreground text-background' : 'border-border hover:bg-muted'}`}>{one.label}</button>)}</div>
  </fieldset>;
  const digits = stepDigits(input.step), said = liveNumber(value, input.unit, digits);
  const place = (at: number): number => ((at - input.min) / (input.max - input.min)) * 100;
  return <div>
    <div className="flex items-baseline justify-between gap-3">
      <label htmlFor={id} className="min-w-0 text-muted-foreground">{input.label}</label>
      <output htmlFor={id} data-elanous-live-value={input.id} className="shrink-0 text-lg font-semibold tabular-nums">{said}</output>
    </div>
    <input id={id} type="range" data-elanous-live-input={input.id} min={input.min} max={input.max} step={input.step} value={value} aria-valuetext={said}
      onChange={(event) => onChange(Number(event.target.value))} className="mt-2 block h-6 w-full cursor-pointer accent-primary" />
    {input.marks.length > 0 && <div className="relative h-4 text-[11px] text-muted-foreground">{input.marks.map((mark) => {
      const at = place(mark);
      return <button key={mark} type="button" tabIndex={-1} onClick={() => onChange(mark)} className="absolute whitespace-nowrap hover:text-foreground"
        style={{ left: `${at}%`, transform: `translateX(${at < 5 ? '0' : at > 95 ? '-100%' : '-50%'})` }}>{liveNumber(mark, input.unit.split(' ')[0] ?? '', stepDigits(mark))}</button>;
    })}</div>}
  </div>;
}

function Live({ block }: { block: LiveBlock }) {
  const t = useWords();
  const [values, setValues] = useState<Readonly<Record<string, number>>>(() => Object.fromEntries(block.inputs.map((one) => [one.id, one.value])));
  const main = block.results.filter((one) => one.main), rest = block.results.filter((one) => !one.main);
  const bars = block.bars.map((one) => ({ ...one, value: one.of(values) }));
  const longest = Math.max(0, ...bars.map((one) => (Number.isFinite(one.value) ? Math.abs(one.value) : 0)));
  const moved = block.inputs.some((one) => values[one.id] !== one.value);
  const quiet = !block.inputs.length;
  return <section data-elanous-live className={`not-prose my-3 w-full text-sm ${quiet ? '' : 'rounded-xl border border-border bg-card p-4'}`}>
    {(block.title || moved) && <div className="mb-3 flex items-baseline justify-between gap-3">
      <p className="min-w-0 font-semibold">{block.title}</p>
      {moved && <button type="button" data-elanous-live-back onClick={() => setValues(Object.fromEntries(block.inputs.map((one) => [one.id, one.value])))} className="shrink-0 text-xs text-muted-foreground hover:text-foreground">{t('Back to the start')}</button>}
    </div>}
    {block.inputs.length > 0 && <div className="space-y-4">{block.inputs.map((one) => <Input key={one.id} input={one} value={values[one.id]!} onChange={(value) => setValues((was) => ({ ...was, [one.id]: value }))} />)}</div>}
    {block.results.length > 0 && <div aria-live="polite" className={quiet ? '' : 'mt-4 border-t border-border pt-4'}>
      {main.map((one) => <div key={one.label} className="mb-3 last:mb-0">
        <p className="text-muted-foreground">{one.label}</p>
        <p data-elanous-live-result={one.label} className={`text-2xl font-semibold tabular-nums ${quiet ? '' : 'text-emerald-600 dark:text-emerald-400'}`}>{liveNumber(one.of(values), one.unit, one.digits, one.sign)}</p>
        {one.note && <p className="text-xs text-muted-foreground">{one.note}</p>}
      </div>)}
      {rest.length > 0 && <div className="grid grid-cols-2 gap-3">{rest.map((one) => <div key={one.label} className="min-w-0">
        <p className="text-xs text-muted-foreground">{one.label}</p>
        <p data-elanous-live-result={one.label} className="text-base font-semibold tabular-nums">{liveNumber(one.of(values), one.unit, one.digits, one.sign)}</p>
        {one.note && <p className="text-xs text-muted-foreground">{one.note}</p>}
      </div>)}</div>}
    </div>}
    {bars.length > 0 && <ul className={`list-none space-y-2.5 p-0 ${quiet && !block.results.length ? '' : 'mt-4'}`}>{bars.map((one, at) => <li key={at} data-elanous-live-bar={one.label}>
      <div className="mb-1 flex items-baseline justify-between gap-3"><span className="min-w-0 truncate">{one.label}</span><span className="shrink-0 font-semibold tabular-nums">{liveNumber(one.value, block.barsUnit, block.barsDigits)}</span></div>
      <div className="h-3.5 overflow-hidden rounded bg-muted"><div className={`h-full rounded ${one.highlight ? 'bg-[#f47230] dark:bg-[#e76624]' : 'bg-[#257de0] dark:bg-[#338ced]'}`} style={{ width: `${longest && Number.isFinite(one.value) ? (Math.abs(one.value) / longest) * 100 : 0}%` }} /></div>
    </li>)}</ul>}
    {block.note && <p className="mt-3 text-xs text-muted-foreground">{block.note}</p>}
  </section>;
}

/** `code`: the block as code — what shows when it can't be read. */
export function ChatLive({ text, code }: { text: string; code: ReactNode }) {
  const t = useWords();
  const arriving = useContext(AnswerArriving);
  const block = useMemo(() => liveOf(text), [text]);
  if (block) return <Live key={text} block={block} />;
  return arriving ? <p data-elanous-live-writing className="not-prose my-2 rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">{t('The calculator is being written.')}</p> : <details data-elanous-live-wrong className="not-prose my-2 rounded-lg border border-border px-3 py-2 text-xs">
    <summary className="cursor-pointer text-muted-foreground">{t('This calculator could not be drawn. The answer around it still holds.')}</summary>{code}</details>;
}

/** Lines to go on with. Pressing one says it in the chat; in a saved or shared chat they are plain lines. */
export function ChatNext({ text }: { text: string }) {
  const say = useContext(SayInChat);
  const arriving = useContext(AnswerArriving);
  const lines = nextLines(text);
  if (arriving || !lines.length) return null;
  return <ul data-elanous-next className="not-prose my-3 flex list-none flex-col items-start gap-1.5 p-0 text-sm">{lines.map((line) => <li key={line}>
    {say ? <button type="button" data-elanous-next-line onClick={() => say(line)} className="rounded-full border border-border px-3 py-1.5 text-left hover:bg-muted">{line}</button> : line}
  </li>)}</ul>;
}
