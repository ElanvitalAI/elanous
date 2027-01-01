'use client';

// The values beside the drawing board (DESIGN-FREE-CANVAS · DESIGN-PICK-SEVERAL): of one layer, of several at once, or of a frame.
// Several layers show the value they share; where they differ the field says so, and what is written there becomes the value of all of them.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalDistributeCenter, AlignStartHorizontal, AlignStartVertical, AlignVerticalDistributeCenter, ArrowDown, ArrowUp, Component, Group, Minus, Plus, Sparkles, Ungroup } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import type { CanvasOp } from '../../../../../src/design/canvas-ops';
import { gapOf, shared, type AlignHow } from '../../../../../src/design/canvas-pick';
import { coloursOf, readColour } from '../../../../../src/design/colour-kit';
import type { DesignFrame, DesignLayer } from '../../../../../src/design/design-model';
import { laidOf } from '../../../../../src/design/embeds/laid';
import { parseFontShorthand } from '../../../../../src/design/layer-style-edit';
import { DESIGN_BLEND_MODES, isDesignBlendMode } from '../../../../../src/design/perspective-quad';
import { ColourPanel, type ColourPanelProps } from './ColourPanel';

const FIELD = 'mt-0.5 w-full rounded-md border border-border bg-background px-2 py-1 text-sm text-foreground';

/** The name stands in the field, before the value: one row for one value. */
const ROW = 'flex h-8 min-w-0 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs text-muted-foreground focus-within:border-foreground/40';
const INSIDE = 'min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none';
/** One value: kept on Enter or on leaving the field, so a half-typed colour is never sent. */
export function Field({ label, short = label, value, onKeep, kind = 'text', mixed = false, list }: { readonly label: string; /** What is written in the field when the name is too long for it; '' for a value that speaks for itself. */ readonly short?: string; readonly value: string | number; readonly onKeep: (value: string) => void; readonly kind?: 'text' | 'number'; /** The chosen layers differ here. */ readonly mixed?: boolean; readonly list?: string }) {
  const t = useWords(), own = mixed ? '' : String(value);
  const [now, setNow] = useState(own);
  useEffect(() => { setNow(own); }, [own]);
  const keep = (): void => { if (now !== own && (kind !== 'number' || (now.trim() !== '' && Number.isFinite(Number(now))))) onKeep(now); };
  return (
    <label className={ROW} title={label}>{short && <span className={kind === 'number' ? 'truncate' : 'shrink-0'}>{short}</span>}
      <input aria-label={label} type={kind} value={now} list={list} placeholder={mixed ? t('Several') : undefined} onChange={(event) => setNow(event.target.value)} onBlur={keep} onKeyDown={(event) => { if (event.key === 'Enter') keep(); }} className={`${INSIDE} ${kind === 'number' ? 'min-w-9 text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none' : ''}`} />
    </label>
  );
}

/** What every colour of the panel needs to know about the board it is on. */
export const OnBoard = createContext<Pick<ColourPanelProps, 'used' | 'onEverywhere'>>({});
export function Colour({ label, value, mixed = false, places, onKeep }: { readonly label: string; /** How often the colour is used: then it stands in one row, the number at its end. */ readonly places?: string; readonly value: string | undefined; readonly mixed?: boolean; readonly onKeep: (value: string | null) => void }) {
  const t = useWords();
  const board = useContext(OnBoard);
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(value?.toUpperCase() ?? '');
  useEffect(() => { setNow(value?.toUpperCase() ?? ''); }, [value]);
  const keep = (): void => {
    if (now === (value?.toUpperCase() ?? '')) return;
    const hex = readColour(now);
    if (now === '') onKeep(null); else if (hex) onKeep(hex); else setNow(value?.toUpperCase() ?? '');
  };
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <button type="button" data-el="design.studio.colour" aria-label={`${label}: ${t('choose a colour')}`} title={t('choose a colour')} aria-expanded={open} onClick={() => setOpen(!open)}
          className={`h-8 w-8 shrink-0 rounded border ${open ? 'border-foreground' : 'border-border'}`} style={{ background: value ?? 'repeating-conic-gradient(#d4d4d4 0 25%, #fff 0 50%) 0 0 / 10px 10px' }} />
        <label className={`${ROW} flex-1`}>{places ? null : <span className="shrink-0">{label}</span>}
          <input value={now} aria-label={places ? label : undefined} placeholder={mixed ? t('Several') : t('None')} onChange={(event) => setNow(event.target.value)} onBlur={keep} onKeyDown={(event) => { if (event.key === 'Enter') keep(); }} className={`${INSIDE} ${places ? '' : 'text-right'}`} />
        </label>
        {places && <span className="w-10 shrink-0 text-right text-xs tabular-nums text-muted-foreground">{places}</span>}
      </div>
      {open && <ColourPanel value={value} onPick={onKeep} {...board} />}
    </div>
  );
}

export type LayerChange = Omit<Extract<CanvasOp, { op: 'set-layer' }>, 'op' | 'frame' | 'layer'>;
const FACES = ['Pretendard', 'Noto Sans KR', 'Noto Serif KR', 'Inter', 'Georgia', 'JetBrains Mono'];
const WEIGHTS = [['Light', 'Thin letters'], ['Regular', 'Regular'], ['Medium', 'Medium'], ['SemiBold', 'Semi bold'], ['Bold', 'Bold'], ['ExtraBold', 'Extra bold']] as const;
const HEAVY: Readonly<Record<number, string>> = { 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold' }; // 출처: CSS font-weight names
const hasWords = (l: DesignLayer): boolean => l.kind === 'text' || l.kind === 'button' || l.kind === 'input';
/** The three parts of «Pretendard SemiBold 14»; what a layer does not say is what the board draws for it. */
const fontOf = (l: DesignLayer): { face: string; weight: string; size: number } => {
  const f = parseFontShorthand(l.style?.font ?? '');
  return { face: f.family ?? 'Pretendard', weight: HEAVY[f.weight ?? (l.kind === 'button' ? 500 : 400)] ?? 'Regular', size: f.size ?? 16 };
};

export function LayerFields({ frame, layers, surface, onEach, onAlign, onSpread, onOrder, onMain, onGroup, onUngroup, onRecolour }: {
  /** For one picture: how it lies on a photo. */
  readonly surface?: ReactNode;
  readonly frame: DesignFrame; readonly layers: readonly DesignLayer[];
  /** The change of every chosen layer; null leaves that one alone. */
  readonly onEach: (change: (layer: DesignLayer) => LayerChange | null) => void;
  readonly onAlign: (how: AlignHow) => void; readonly onSpread: (axis: 'x' | 'y', gap?: number) => void; readonly onOrder: (to: 'forward' | 'backward') => void;
  /** The layer becomes the original of a component. */
  readonly onMain: () => void;
  readonly onGroup: () => void; readonly onUngroup: () => void; readonly onRecolour: (from: string, to: string) => void;
}) {
  const t = useWords(), first = layers[0]!, many = layers.length > 1, ids = layers.map((l) => l.id);
  const [text, setText] = useState(first.text ?? '');
  useEffect(() => { setText(first.text ?? ''); }, [first.text]);
  const wordy = layers.filter(hasWords), boxes = layers.filter((l) => !l.shape), photos = layers.filter((l) => l.kind === 'image' && !laidOf(l)), stood = layers.every((l) => l.at);
  const style = (make: LayerChange['style'], of: (l: DesignLayer) => boolean = () => true): void => onEach((l) => (of(l) ? { style: make } : null));
  const read = <T,>(of: readonly DesignLayer[], get: (l: DesignLayer) => T) => { const s = shared(of, get); return { value: s.value, mixed: s.mixed }; };
  const num = (label: string, of: readonly DesignLayer[], get: (l: DesignLayer) => number, keep: (n: number) => void, short?: string): ReactNode => { const s = read(of, get); return <Field label={label} short={short} kind="number" value={s.value ?? 0} mixed={s.mixed} onKeep={(v) => keep(Number(v))} />; };
  const colour = (label: string, of: readonly DesignLayer[], get: (l: DesignLayer) => string | undefined, keep: (hex: string | null) => void): ReactNode => { const s = read(of, get); return <Colour label={label} value={s.value} mixed={s.mixed} onKeep={keep} />; };
  const place = (key: 'x' | 'y' | 'w' | 'h', n: number): void => onEach(() => ({ at: { [key]: n } }));
  const font = (part: Partial<{ face: string; weight: string; size: number }>): void => onEach((l) => { if (!hasWords(l)) return null; const f = { ...fontOf(l), ...part }; return { style: { font: `${f.face} ${f.weight} ${f.size}` } }; });
  const shadow = (part: Partial<{ x: number; y: number; blur: number; colour: string }>): void => onEach((l) => ({ style: { shadow: { x: l.style?.shadow?.x ?? 0, y: l.style?.shadow?.y ?? 8, blur: l.style?.shadow?.blur ?? 16, colour: l.style?.shadow?.colour ?? '#0f172a33', ...part } } })); // not-policy: a soft shadow a person then changes
  const gradient = read(layers, (l) => l.style?.gradient).value, anyShadow = layers.some((l) => l.style?.shadow);
  const icon = (el: string, label: string, mark: ReactNode, act: () => void, off = false): ReactNode => (
    <button type="button" data-el={`design.studio.${el}`} title={t(label)} aria-label={t(label)} disabled={off} onClick={act} className="rounded-md p-1 hover:bg-accent disabled:opacity-40">{mark}</button>
  );
  const small = 'h-4 w-4', inside = coloursOf(layers), weight = read(wordy, (l) => fontOf(l).weight), align = read(wordy, (l) => l.style?.align).value;
  const wide = many ? gapOf(frame, ids, 'x') : null, tall = many ? gapOf(frame, ids, 'y') : null;
  const lies = !many && laidOf(first) !== null; // on a photo only what belongs to the surface is offered: a fill, a line and a shadow would stand upright round it
  return (
    <>
      {many && <p data-el="design.studio.several" className="font-medium">{t('{count} selected', { count: layers.length })}</p>}
      {stood && <div data-el="design.studio.line-up" className="flex flex-wrap items-center">
        {icon('align-left', 'Align left', <AlignStartVertical className={small} />, () => onAlign('left'))}{icon('align-center', 'Align centre', <AlignCenterVertical className={small} />, () => onAlign('center'))}{icon('align-right', 'Align right', <AlignEndVertical className={small} />, () => onAlign('right'))}
        {icon('align-top', 'Align top', <AlignStartHorizontal className={small} />, () => onAlign('top'))}{icon('align-middle', 'Align middle', <AlignCenterHorizontal className={small} />, () => onAlign('middle'))}{icon('align-bottom', 'Align bottom', <AlignEndHorizontal className={small} />, () => onAlign('bottom'))}
        {many && <>{icon('space-h', 'Space horizontally', <AlignHorizontalDistributeCenter className={small} />, () => onSpread('x'), layers.length < 3)}{icon('space-v', 'Space vertically', <AlignVerticalDistributeCenter className={small} />, () => onSpread('y'), layers.length < 3)}{icon('group', 'Group', <Group className={small} />, onGroup)}</>}
        {!many && first.children?.length ? icon('ungroup', 'Take the group apart', <Ungroup className={small} />, onUngroup) : null}
        {!many && !first.main && first.of === undefined ? icon('make-main', 'Make it a component', <Component className={small} />, onMain) : null}
        <span className="ml-auto" />{icon('forward', 'Bring forward', <ArrowUp className={small} />, () => onOrder('forward'))}{icon('backward', 'Send backward', <ArrowDown className={small} />, () => onOrder('backward'))}
      </div>}
      {!many && <Field label={t('Name')} value={first.name} onKeep={(v) => { if (v.trim()) onEach(() => ({ name: v.trim() })); }} />}
      {!many && wordy.length > 0 && <label className="block"><textarea aria-label={t('Text')} title={t('Text')} rows={2} value={text} onChange={(event) => setText(event.target.value)} onBlur={() => { if (text !== (first.text ?? '')) onEach(() => ({ text })); }} className={FIELD} /></label>}
      {stood && <div className="grid grid-cols-2 gap-2">
        {num('X', layers, (l) => Math.round(l.at!.x), (n) => place('x', n))}{num('Y', layers, (l) => Math.round(l.at!.y), (n) => place('y', n))}
        {num(t('Width'), layers, (l) => Math.round(l.at!.w), (n) => place('w', Math.max(1, n)))}{num(t('Height'), layers, (l) => Math.round(l.at!.h), (n) => place('h', Math.max(1, n)))}
        {many && <><Field label={t('Room between, across')} kind="number" value={wide ?? 0} mixed={wide === null} onKeep={(v) => onSpread('x', Number(v))} /><Field label={t('Room between, down')} kind="number" value={tall ?? 0} mixed={tall === null} onKeep={(v) => onSpread('y', Number(v))} /></>}
        {num(t('Turn (degrees)'), layers, (l) => l.at!.rotate ?? 0, (n) => onEach(() => ({ at: { rotate: n } })))}{!lies && num(t('Opacity (%)'), layers, (l) => Math.round((l.style?.opacity ?? 1) * 100), (n) => style({ opacity: Math.min(100, Math.max(0, n)) / 100 }))}
      </div>}
      {lies ? surface : <>
      {inside.length > 1 && (many || first.children?.length) ? <div role="group" aria-label={t('Colours in the selection')} data-el="design.studio.colours-inside" className="space-y-1.5"><p className="text-xs text-muted-foreground">{t('Colours in the selection')}</p>
        {inside.map((one, i) => <Colour key={i} label={t('Colours in the selection')} places={t('{n} places', { n: one.times })} value={one.hex} onKeep={(hex) => { if (hex) onRecolour(one.hex, hex); }} />)}</div> : null}
      {colour(t('Fill'), layers, (l) => l.style?.fill, (fill) => style({ fill, gradient: null }))}
      {gradient && <><Colour label={t('Fill from')} value={gradient.from} onKeep={(from) => { if (from) style({ gradient: { ...gradient, from } }); }} /><Colour label={t('Fill to')} value={gradient.to} onKeep={(to) => { if (to) style({ gradient: { ...gradient, to } }); }} /></>}
      {!many && !gradient && wordy.length === 0 && <button type="button" onClick={() => style({ gradient: { from: first.style?.fill?.slice(0, 7) ?? '#3d5bd0', to: '#141c42', angle: 180 } })} className="w-full rounded-md border border-border py-1 text-xs hover:bg-accent">{t('Make it a gradient')}</button>}
      {wordy.length > 0 && <>
        {colour(t('Text colour'), wordy, (l) => l.style?.color, (color) => style({ color }, hasWords))}
        <div className="grid grid-cols-[1fr_6rem_4rem] gap-2">
          <Field label={t('Font')} short="" list="design-faces" value={read(wordy, (l) => fontOf(l).face).value ?? ''} mixed={read(wordy, (l) => fontOf(l).face).mixed} onKeep={(v) => { if (v.trim()) font({ face: v.trim() }); }} />
          <datalist id="design-faces">{FACES.map((f) => <option key={f} value={f} />)}</datalist>
          <label className={ROW} title={t('Weight')}>
            <select aria-label={t('Weight')} data-el="design.studio.weight" value={weight.mixed ? '' : weight.value} onChange={(event) => { if (event.target.value) font({ weight: event.target.value }); }} className={INSIDE}>
              {weight.mixed && <option value="">{t('Several')}</option>}{WEIGHTS.map(([id, label]) => <option key={id} value={id}>{t(label)}</option>)}</select></label>
          {num(t('Size'), wordy, (l) => fontOf(l).size, (n) => { if (n > 0) font({ size: n }); }, '')}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {num(t('Line height'), wordy, (l) => l.style?.lineHeight ?? Math.round(fontOf(l).size * 1.5), (n) => style({ lineHeight: n > 0 ? n : null }, hasWords)) /* not-policy: the line the board draws when none is set */}
          {num(t('Letter spacing'), wordy, (l) => l.style?.letterSpacing ?? 0, (n) => style({ letterSpacing: n }, hasWords))}
        </div>
        <div className="flex items-center gap-1">
          <div role="group" aria-label={t('Alignment')} className="flex flex-1 gap-1">{(['left', 'center', 'right'] as const).map((one) => <button key={one} type="button" aria-pressed={align === one} onClick={() => style({ align: one }, hasWords)} className="flex-1 rounded-md border border-border py-1 text-xs aria-pressed:bg-accent">{t(one === 'left' ? 'Left' : one === 'center' ? 'Centre' : 'Right')}</button>)}</div>
          <button type="button" aria-pressed={wordy.every((l) => l.style?.italic)} onClick={() => style({ italic: !wordy.every((l) => l.style?.italic) }, hasWords)} className="rounded-md border border-border px-2.5 py-1 text-xs italic aria-pressed:bg-accent">{t('Italic')}</button>
        </div></>}
      {surface}
      {photos.length === 1 && !many && <label className={ROW} title={t('Blend')}><span>{t('Blend')}</span><select data-el="design.studio.blend" aria-label={t('Blend')} className={INSIDE} value={first.style?.blend ?? 'normal'} onChange={(event) => { if (isDesignBlendMode(event.target.value)) style({ blend: event.target.value }); }}>{DESIGN_BLEND_MODES.map((mode) => <option key={mode} value={mode}>{mode}</option>)}</select></label>}
      {photos.length > 0 && <div role="group" aria-label={t('Image fit')} className="flex gap-1">
        {(['cover', 'contain'] as const).map((fit) => <button key={fit} type="button" aria-pressed={photos.every((l) => (l.style?.fit ?? 'cover') === fit)} onClick={() => style({ fit }, (l) => l.kind === 'image')} className="flex-1 rounded-md border border-border py-1 text-xs aria-pressed:bg-accent">{t(fit === 'cover' ? 'Fill box' : 'Fit inside')}</button>)}
      </div>}
      {colour(t('Line'), layers, (l) => l.style?.stroke, (stroke) => onEach((l) => ({ style: { stroke, ...(stroke && l.style?.strokeWidth === undefined ? { strokeWidth: 2 } : {}) } })))}
      <div className="grid grid-cols-3 gap-2">{num(t('Line width'), layers, (l) => l.style?.strokeWidth ?? 0, (n) => style({ strokeWidth: Math.max(0, n) }), t('Weight'))}
        {boxes.length > 0 && num(t('Corner'), boxes, (l) => l.style?.radius ?? 0, (n) => style({ radius: Math.max(0, n) }, (l) => !l.shape))}
        {num(t('Ground blur'), layers, (l) => l.style?.blur ?? 0, (n) => style({ blur: Math.max(0, n) }), t('Blur'))}
      </div>
      <div className="flex items-center justify-between"><span className="text-xs text-muted-foreground">{t('Shadow')}</span>
        {anyShadow ? icon('shadow-off', 'Take the shadow away', <Minus className={small} />, () => style({ shadow: null })) : icon('shadow-on', 'Add a shadow', <Plus className={small} />, () => shadow({}))}</div>
      {anyShadow && colour(t('Shadow colour'), layers, (l) => l.style?.shadow?.colour, (hex) => { if (hex) shadow({ colour: hex }); else style({ shadow: null }); })}
      {anyShadow && <div className="grid grid-cols-3 gap-2">
        {num(t('Shadow X'), layers, (l) => l.style?.shadow?.x ?? 0, (n) => shadow({ x: n }), 'X')}{num(t('Shadow Y'), layers, (l) => l.style?.shadow?.y ?? 8, (n) => shadow({ y: n }), 'Y')}{num(t('Shadow blur'), layers, (l) => l.style?.shadow?.blur ?? 16, (n) => shadow({ blur: Math.max(0, n) }), t('Blur'))}
      </div>}</>}
    </>
  );
}

export function FrameFields({ frame, busy, onSet, onPick, onMakeReal, device }: { readonly frame: DesignFrame; readonly busy: boolean; readonly onSet: (set: Omit<Extract<CanvasOp, { op: 'set-frame' }>, 'op' | 'frame'>) => void; readonly onPick: () => void; readonly onMakeReal: () => void; readonly device?: ReactNode }) {
  const t = useWords();
  return (
    <>
      <Field label={t('Name')} value={frame.title} onKeep={(v) => { if (v.trim()) onSet({ title: v.trim() }); }} />
      <Field label={t('The idea in one line')} value={frame.note ?? ''} onKeep={(v) => onSet({ note: v.trim() || null })} />
      {device}
      <div className="grid grid-cols-2 gap-2"><Field label={t('Width')} kind="number" value={frame.width} onKeep={(v) => { if (Number(v) > 0) onSet({ width: Number(v) }); }} /><Field label={t('Height')} kind="number" value={frame.height} onKeep={(v) => { if (Number(v) > 0) onSet({ height: Number(v) }); }} /></div>
      <Colour label={t('Background')} value={frame.gradient ? undefined : frame.fill} onKeep={(fill) => onSet({ fill, gradient: null })} />
      {!frame.gradient && <button type="button" onClick={() => onSet({ gradient: { from: frame.fill?.slice(0, 7) ?? '#ffffff', to: '#141c42', angle: 180 } })} className="w-full rounded-md border border-border py-1 text-xs hover:bg-accent">{t('Make it a gradient')}</button>}
      {frame.gradient && <><Colour label={t('Background from')} value={frame.gradient.from} onKeep={(from) => { if (from) onSet({ gradient: { ...frame.gradient!, from } }); }} /><Colour label={t('Background to')} value={frame.gradient.to} onKeep={(to) => { if (to) onSet({ gradient: { ...frame.gradient!, to } }); }} /></>}
      <button type="button" data-el="design.studio.make-real" onClick={onMakeReal} disabled={busy} className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-border px-3 py-2 font-medium hover:bg-accent disabled:opacity-40"><Sparkles className="h-4 w-4" />{t('Make it real')}</button>
      <button type="button" data-el="design.studio.pick" onClick={onPick} disabled={frame.picked === true} className="w-full rounded-lg bg-primary px-3 py-2 text-primary-foreground disabled:bg-emerald-600 disabled:opacity-100">{frame.picked ? t('✓ This one is decided') : t('Decide on this draft')}</button>
    </>
  );
}
