'use client';

import { useRef, useState, type FormEvent, type PointerEvent } from 'react';
import { isDesignImageSrc } from '../../../../../src/design/design-model';
import { estimateStyleKitRunCost } from '../../../../../src/design/style-kit-by-use';
import { useWords } from '../../lib/screen-words';
import type { DesignApplyClient } from '../../lib/design/design-boards-client';

type Point = { x: number; y: number };
type LegacyPictureBrushProps = {
  image?: string;
  client?: DesignApplyClient;
  onChange: (before: string | undefined, after: string) => void;
};
type PictureBrushProps = LegacyPictureBrushProps | {
  source: string;
  client?: DesignApplyClient;
  onEdited: (image: string, original: string) => void;
};

/** Paint on an image-sized overlay; both board image contracts use intrinsic coordinates. */
export function DesignPictureBrush(props: PictureBrushProps) {
  const legacy = !('source' in props);
  const source = legacy ? props.image : props.source;
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Point[][]>([]);
  const drawing = useRef(false);
  const busyRef = useRef(false);
  const [painted, setPainted] = useState(false);
  const [busy, setBusy] = useState(false);
  const promptRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  /** A finished picture that could not be joined to this one. It is paid for, so it stays here until it is used. */
  const [kept, setKept] = useState('');
  const t = useWords();
  const width = (c: HTMLCanvasElement) => Math.max(1, Math.round(Math.min(c.width, c.height) / 12));
  const line = (ctx: CanvasRenderingContext2D, points: Point[], size: number) => {
    ctx.lineWidth = size; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(points[0]!.x, points[0]!.y);
    if (points.length === 1) ctx.lineTo(points[0]!.x + 0.01, points[0]!.y);
    else for (const point of points.slice(1)) ctx.lineTo(point.x, point.y);
    ctx.stroke();
  };
  const point = (event: PointerEvent<HTMLCanvasElement>): Point | null => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: Math.max(0, Math.min(event.currentTarget.width, (event.clientX - rect.left) * event.currentTarget.width / rect.width)),
      y: Math.max(0, Math.min(event.currentTarget.height, (event.clientY - rect.top) * event.currentTarget.height / rect.height)),
    };
  };
  const clear = () => {
    const current = canvas.current;
    if (current) current.getContext('2d')?.clearRect(0, 0, current.width, current.height);
    strokes.current = [];
    drawing.current = false;
    setPainted(false);
  };
  const start = (event: PointerEvent<HTMLCanvasElement>) => {
    if (busyRef.current || (event.button !== undefined && event.button !== 0)) return;
    const p = point(event);
    const context = event.currentTarget.getContext('2d');
    if (!p || !context) return;
    event.preventDefault();
    drawing.current = true;
    strokes.current.push([p]);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    context.strokeStyle = 'rgba(255, 60, 60, 0.5)';
    line(context, [p], width(event.currentTarget));
    setPainted(true);
  };
  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const p = point(event);
    const context = event.currentTarget.getContext('2d');
    const stroke = strokes.current.at(-1);
    if (!p || !context || !stroke) return;
    const previous = stroke.at(-1)!;
    stroke.push(p);
    context.strokeStyle = 'rgba(255, 60, 60, 0.5)';
    line(context, [previous, p], width(event.currentTarget));
  };
  const upload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    if (!file || !legacy) return;
    if (file.type !== 'image/png') { setError('Choose a PNG picture.'); return; }
    const reader = new FileReader();
    reader.onerror = () => setError('Could not read the picture.');
    reader.onload = () => {
      if (typeof reader.result !== 'string' || !isDesignImageSrc(reader.result)) { setError('Could not read the picture.'); return; }
      const value = reader.result;
      const preview = new Image();
      preview.onerror = () => setError('Could not read the PNG picture.');
      preview.onload = () => { if (preview.naturalWidth && preview.naturalHeight) props.onChange(source, value); };
      preview.src = value;
    };
    reader.readAsDataURL(file);
    event.currentTarget.value = '';
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busyRef.current) return;
    const current = canvas.current;
    const prompt = promptRef.current?.value ?? '';
    if (!props.client || !current || !source || !painted || !prompt.trim()) {
      setError('Paint an area and describe the change.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const mask = document.createElement('canvas');
      mask.width = current.width;
      mask.height = current.height;
      const context = mask.getContext('2d');
      if (!context) throw new Error('Could not create a mask.');
      context.fillStyle = '#000';
      context.fillRect(0, 0, mask.width, mask.height);
      context.globalCompositeOperation = 'destination-out';
      context.strokeStyle = '#000';
      for (const stroke of strokes.current) line(context, stroke, width(mask));
      const response = await props.client.fetchResponse('/v1/image/edit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: prompt.trim(), sourceBase64: source.slice('data:image/png;base64,'.length), maskBase64: mask.toDataURL('image/png').slice('data:image/png;base64,'.length) }),
      });
      const result = await response.json() as { ok?: boolean; error?: string; imageBase64?: unknown; composited?: boolean };
      const image = `data:image/png;base64,${typeof result.imageBase64 === 'string' ? result.imageBase64 : ''}`;
      // A paid result is usable even when saving failed; never discard an unjoined result.
      const made = ((response.ok && result.ok === true) || result.error === 'vault_write_failed') && isDesignImageSrc(image);
      if (made && result.composited === false) { setKept(image); return; }
      if (!made) throw new Error('Could not edit the picture. Try again.');
      if (legacy) props.onChange(source, image);
      else props.onEdited(image, source);
      clear();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not edit the picture. Try again.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return <section aria-label="Paint picture" className="space-y-2">
    {legacy && <label className="block text-xs">Choose a PNG picture <input type="file" accept="image/png" disabled={busy} onChange={upload} /></label>}
    {source && <>
      <p>Paint the area to change.</p>
      <div style={{ position: 'relative', display: 'inline-block', maxWidth: '100%', lineHeight: 0 }}>
        <img src={source} alt="Picture to edit" style={{ display: 'block', maxWidth: '100%', height: 'auto' }} onLoad={event => {
          const current = canvas.current;
          if (!current) return;
          current.width = event.currentTarget.naturalWidth;
          current.height = event.currentTarget.naturalHeight;
          clear();
        }} />
        <canvas ref={canvas} data-el="design.picture.brush" aria-label="Paint the area to edit" onPointerDown={start} onPointerMove={move}
          onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; }}
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', touchAction: 'none', cursor: 'crosshair' }} />
      </div>
      <button type="button" onClick={clear} disabled={busy || !painted}>Clear paint</button>
      <form onSubmit={submit} className="space-y-2"><label>Describe the picture change
        <input data-el="design.picture.prompt" ref={promptRef} placeholder="Evening light" /></label>
        <button data-el="design.picture.apply" type="submit" disabled={busy || !props.client || !painted}>{busy ? 'Editing…' : kept ? `${t('Make another picture')} · ${estimateStyleKitRunCost({ kind: 'image' })?.label ?? ''}` : 'Edit painted area'}</button>
      </form>
      {kept && <div role="status" className="space-y-1">
        <p>{t('The new picture is made, but it could not be joined to this one. It is kept here. Using it costs nothing more.')}</p>
        <img src={kept} alt={t('The new picture')} style={{ maxWidth: '100%', height: 'auto' }} />
        <button type="button" data-el="design.picture.use-kept" disabled={busy} onClick={() => { if (legacy) props.onChange(source, kept); else props.onEdited(kept, source); setKept(''); clear(); }}>{t('Use the whole new picture')}</button>
      </div>}
      {!props.client && <p role="status">Connect to the service to edit pictures.</p>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
