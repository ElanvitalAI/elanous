'use client';

// DESIGN-DEVICE-FRAMES — which screen a new frame is for, and a frame or a whole page as a picture.
import { useState, type ReactNode } from 'react';
import { ClipboardCopy, Download, Monitor, Smartphone, Sparkles, Tablet } from 'lucide-react';
import { useWords } from '@/lib/screen-words';
import { fitsPicture, PICTURE_SCALES, pictureOf, savePicture, type PictureScale } from '@/lib/design/picture';
import { DEVICE_SCREENS, deviceOf, drawnSvg, drawSheet, inDevice, type DeviceBody, type DeviceScreen, type Drawn } from '../../../../../src/design/device-frames';
import type { DesignBoard, DesignFrame } from '../../../../../src/design/design-model';

const GROUPS: ReadonlyArray<readonly [DeviceBody, string, ReactNode]> = [
  ['phone', 'Phone', <Smartphone key="p" className="h-4 w-4" />], ['tablet', 'Tablet', <Tablet key="t" className="h-4 w-4" />], ['computer', 'Computer', <Monitor key="c" className="h-4 w-4" />],
];

/** Under the frame button: one press puts the screen on the board. */
export function ScreenMenu({ like, onAdd, onClose }: { readonly like: DesignFrame | null; readonly onAdd: (screen: Pick<DeviceScreen, 'id' | 'label' | 'device' | 'width' | 'height'> | null) => void; readonly onClose: () => void }) {
  const t = useWords();
  const row = (key: string, label: string, size: string, act: () => void): ReactNode => (
    <button key={key} type="button" data-el="design.studio.screen" data-screen-id={key} onClick={act} className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-1 text-left hover:bg-accent"><span>{label}</span><span className="text-xs tabular-nums text-muted-foreground">{size}</span></button>
  );
  return (
    <div data-el="design.studio.screens" role="menu" aria-label={t('Add a frame')} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }} className="absolute left-3 top-12 z-30 max-h-[80%] w-64 overflow-auto rounded-lg border border-border bg-background p-2 text-sm shadow-lg">
      {like && row('same', t('Same size as this one'), `${like.width}×${like.height}`, () => onAdd(null))}
      {GROUPS.map(([body, label, mark]) => <div key={body} className="pt-1"><h3 className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground">{mark}{t(label)}</h3>
        {DEVICE_SCREENS.filter((d) => d.body === body).map((d) => row(d.id, t(d.label), `${d.width}×${d.height}`, () => onAdd(d)))}</div>)}
    </div>
  );
}

/** Another device for a frame that is drawn already: its layers keep their edges. */
export function DeviceChoice({ frame, onFit, busy = false, onLayOut }: { readonly frame: DesignFrame; readonly onFit: (to: DeviceScreen) => void; readonly busy?: boolean; /** Offered on a screen that was stretched to a larger device. */ readonly onLayOut?: () => void }) {
  const t = useWords(), now = deviceOf(frame);
  return (<>
    <label className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs text-muted-foreground"><span className="shrink-0">{t('Device')}</span>
      <select data-el="design.studio.device" value={now?.id ?? ''} onChange={(event) => { const to = DEVICE_SCREENS.find((d) => d.id === event.target.value); if (to) onFit(to); }} className="min-w-0 flex-1 bg-transparent text-right text-sm text-foreground outline-none">
        {!now && <option value="">{t('Own size')}</option>}
        {GROUPS.map(([body, label]) => <optgroup key={body} label={t(label)}>{DEVICE_SCREENS.filter((d) => d.body === body).map((d) => <option key={d.id} value={d.id}>{t(d.label)} · {d.width}×{d.height}</option>)}</optgroup>)}
      </select>
    </label>
    {onLayOut && <button type="button" data-el="design.studio.lay-out" disabled={busy} onClick={onLayOut} className="flex h-8 w-full items-center justify-center gap-1.5 rounded-md border border-border hover:bg-accent disabled:opacity-40"><Sparkles className="h-4 w-4" />{t('Arrange it for this size')}</button>}
  </>);
}

/** One frame, or all frames of the page on one sheet, as a picture: sharper for a presentation, with the device around it when wished. */
export function PictureBox({ board, frame, frames, onNote, children }: { readonly board: DesignBoard; readonly frame: DesignFrame | null; readonly frames: readonly DesignFrame[]; readonly onNote: (text: string) => void; readonly children?: ReactNode }) {
  const t = useWords(), [scale, setScale] = useState<PictureScale>(2), [body, setBody] = useState(false), [busy, setBusy] = useState(false);
  const make = async (drawn: Drawn, name: string, how: 'save' | 'copy'): Promise<void> => {
    if (!fitsPicture(drawn.width, drawn.height, scale)) { onNote(t('This picture would be too large. Choose a smaller size.')); return; }
    setBusy(true);
    try {
      const blob = pictureOf(drawnSvg(drawn), drawn.width, drawn.height, scale);
      // Safari takes a picture for the clipboard only when it is asked for at once, so the promise goes in.
      if (how === 'copy') { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); onNote(t('The picture is on the clipboard.')); }
      else { savePicture(await blob, name); onNote(''); }
    } catch { onNote(t(how === 'copy' ? 'The picture could not be copied.' : 'The picture could not be made.')); } finally { setBusy(false); }
  };
  const act = (el: string, label: string, mark: ReactNode, run: () => void): ReactNode => (
    <button type="button" data-el={`design.studio.${el}`} disabled={busy} onClick={run} className="flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md border border-border px-2 hover:bg-accent disabled:opacity-40">{mark}{label}</button>
  );
  const whole = frames.filter((f) => f.layers.length > 0);
  if (!frame && whole.length === 0) return null;
  const size = frame ? inDevice(board, frame, body) : drawSheet(board, whole, { body });
  return (
    <div data-el="design.studio.picture" role="group" aria-label={t('Picture')} className="space-y-2 border-t border-border pt-3">
      <div className="flex items-center gap-2">
        <div role="group" aria-label={t('Picture size')} className="flex gap-1">{PICTURE_SCALES.map((n) => <button key={n} type="button" data-el="design.studio.picture-scale" aria-pressed={scale === n} onClick={() => setScale(n)} className="h-8 rounded-md border border-border px-2.5 text-xs aria-pressed:bg-accent">{n}x</button>)}</div>
        <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" data-el="design.studio.picture-body" checked={body} onChange={(event) => setBody(event.target.checked)} />{t('With the device')}</label>
        <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">{Math.round(size.width * scale)}×{Math.round(size.height * scale)}</span>
      </div>
      {frame && <div className="flex gap-1.5">{act('picture-save', t('Save picture'), <Download className="h-4 w-4" />, () => void make(inDevice(board, frame, body), frame.title, 'save'))}{act('picture-copy', t('Copy'), <ClipboardCopy className="h-4 w-4" />, () => void make(inDevice(board, frame, body), frame.title, 'copy'))}</div>}
      {(whole.length > 1 || !frame) && <div className="flex gap-1.5">{act('picture-sheet', t('All {n} on one sheet', { n: whole.length }), <Download className="h-4 w-4" />, () => void make(drawSheet(board, whole, { body }), board.title, 'save'))}{!frame && act('picture-sheet-copy', t('Copy'), <ClipboardCopy className="h-4 w-4" />, () => void make(drawSheet(board, whole, { body }), board.title, 'copy'))}</div>}
      {children}
    </div>
  );
}
