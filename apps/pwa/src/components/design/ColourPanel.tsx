'use client';

// One colour chosen in many ways (CEO 12-28: «palettes too, and picking a colour from anywhere on the screen»): the pipette, a code in any form,
// the colours of this board, lighter and darker, colours that go with it, ready palettes, and the person's own. The drawing board and the chat share it.
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Pipette, Plus } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import { canPickFromScreen, COLOUR_PICKED_EVENT, dropColour, keepColour, myColours, pickFromScreen } from '@/lib/design/my-colours';
import { COLOUR_PALETTES, goTogether, readColour, shades, writeColour, type ColourForm } from '../../../../../src/design/colour-kit';

const FORMS: readonly ColourForm[] = ['HEX', 'RGB', 'HSL'];

export interface ColourPanelProps {
  readonly value: string | undefined;
  readonly onPick: (hex: string) => void;
  /** Colours already in use here, most used first. */
  readonly used?: readonly { readonly hex: string; readonly times: number }[];
  /** Changes this colour in every place that has it. */
  readonly onEverywhere?: (from: string, to: string) => void;
}

export function ColourPanel({ value, onPick, used = [], onEverywhere }: ColourPanelProps) {
  const t = useWords();
  const now = value ? readColour(value) : null;
  const [form, setForm] = useState<ColourForm>('HEX');
  const [text, setText] = useState('');
  const [mine, setMine] = useState<readonly string[]>([]);
  const [set, setSet] = useState(0);
  const [all, setAll] = useState(false);
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView?.({ block: 'nearest' }); }, []); // in a phone's sheet it opens below the edge
  useEffect(() => { setText(now ? writeColour(now, form) : ''); setCopied(false); }, [now, form]);
  useEffect(() => {
    setMine(myColours());
    const again = (): void => setMine(myColours());
    window.addEventListener(COLOUR_PICKED_EVENT, again);
    return () => window.removeEventListener(COLOUR_PICKED_EVENT, again);
  }, []);
  const times = used.find((one) => one.hex === now)?.times ?? 0;
  const take = (hex: string): void => { setNote(''); if (hex === now) return; if (all && now && times > 1 && onEverywhere) onEverywhere(now, hex); else onPick(hex); };
  const typed = (): void => {
    if (!text.trim() || (now && text === writeColour(now, form))) return;
    const hex = readColour(text);
    if (hex) take(hex); else setNote(t('This is not a colour code: {text}', { text }));
  };
  const screen = async (): Promise<void> => {
    setNote('');
    try { const hex = await pickFromScreen(); if (hex) take(hex); } catch { setNote(t('The colour could not be read from the screen.')); }
  };
  const copy = async (): Promise<void> => { if (!now) return; try { await navigator.clipboard.writeText(writeColour(now, form)); setCopied(true); } catch { setNote(t('It could not be copied.')); } };
  const dots = (label: string, colours: readonly string[], drop = false) => colours.length > 0 && (
    <div role="group" aria-label={t(label)}>
      <p className="mb-1 text-xs text-muted-foreground">{t(label)}</p>
      <div className="grid grid-cols-11 gap-1">{colours.map((hex, i) => (
        <button key={`${hex}-${i}`} type="button" data-colour={hex} aria-label={hex.toUpperCase()} aria-pressed={hex === now} title={drop ? `${hex.toUpperCase()} · ${t('Right-click to take it out')}` : hex.toUpperCase()} onClick={() => take(hex)}
          onContextMenu={drop ? (event) => { event.preventDefault(); setMine(dropColour(hex)); } : undefined}
          className={`aspect-square w-full rounded border ${hex === now ? 'border-foreground ring-2 ring-foreground/40' : 'border-black/10'}`} style={{ background: hex }} />))}
      </div>
    </div>
  );
  const button = 'inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border hover:bg-accent disabled:opacity-40';
  return (
    <div ref={box} data-el="design.colour" className="space-y-2.5 rounded-lg border border-border bg-background p-2.5 text-sm">
      <div className="flex items-center gap-1">
        <input type="color" aria-label={t('Any colour')} title={t('Any colour')} value={now?.slice(0, 7) ?? '#ffffff'} onChange={(event) => { const hex = readColour(event.target.value); if (hex) onPick(hex); }} className="h-8 w-8 shrink-0 cursor-pointer rounded border border-border bg-transparent" />
        {canPickFromScreen() && <button type="button" data-el="design.colour.screen" aria-label={t('Pick from anywhere on the screen')} title={t('Pick from anywhere on the screen')} onClick={() => void screen()} className={button}><Pipette className="h-4 w-4" /></button>}
        <input data-el="design.colour.code" aria-label={t('Colour code')} value={text} placeholder="#3D5BD0" onChange={(event) => setText(event.target.value)} onBlur={typed} onKeyDown={(event) => { if (event.key === 'Enter') typed(); }}
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-xs" />
        <button type="button" data-el="design.colour.form" title={t('Another way to write it')} aria-label={t('Another way to write it')} onClick={() => setForm(FORMS[(FORMS.indexOf(form) + 1) % FORMS.length]!)} className="h-8 shrink-0 rounded-md border border-border px-1.5 text-[11px] hover:bg-accent">{form}</button>
        <button type="button" disabled={!now} aria-label={t('Copy the code')} title={t('Copy the code')} onClick={() => void copy()} className={button}>{copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}</button>
        <button type="button" disabled={!now} aria-label={t('Keep this colour')} title={t('Keep this colour')} onClick={() => { if (now) setMine(keepColour(now)); }} className={button}><Plus className="h-4 w-4" /></button>
      </div>
      {note && <p role="status" className="text-xs text-destructive">{note}</p>}
      {onEverywhere && times > 1 && <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />{t('Change it in all {n} places', { n: times })}</label>}
      {dots('My colours', mine, true)}
      {dots('On this board', used.map((one) => one.hex))}
      {now && dots('Lighter and darker', shades(now))}
      {now && dots('Goes well with it', goTogether(now))}
      <div>
        <div role="group" aria-label={t('Palettes')} className="mb-1 flex flex-wrap gap-1">{COLOUR_PALETTES.map((one, i) => (
          <button key={one.name} type="button" aria-pressed={i === set} onClick={() => setSet(i)} className={`rounded px-1.5 py-0.5 text-xs ${i === set ? 'bg-accent font-medium' : 'text-muted-foreground hover:bg-accent'}`}>{t(one.name)}</button>))}</div>
        <div data-el="design.colour.palette" className="space-y-1">{COLOUR_PALETTES[set]!.rows.map((row, r) => <div key={r} className="grid grid-cols-11 gap-1">{row.map((hex, i) => (
          <button key={i} type="button" data-colour={hex} aria-label={hex.toUpperCase()} aria-pressed={hex === now} title={hex.toUpperCase()} onClick={() => take(hex)} className={`aspect-square w-full rounded border ${hex === now ? 'border-foreground ring-2 ring-foreground/40' : 'border-black/10'}`} style={{ background: hex }} />))}</div>)}</div>
      </div>
    </div>
  );
}
