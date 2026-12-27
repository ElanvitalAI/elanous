'use client';

import { useRef, useState, type PointerEvent, type FormEvent } from 'react';
import { isDesignImageSrc } from '../../../../../src/design/design-model';
import type { DesignApplyClient } from '../../lib/design/design-boards-client';

type Point = { x: number; y: number };

/** The visible paint and the opaque/transparent API mask share the image's intrinsic coordinates. */
export function DesignPictureBrush({ source, client, onEdited }: {
  source: string; client?: DesignApplyClient; onEdited: (image: string, original: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Point[][]>([]);
  const drawing = useRef(false);
  const busyRef = useRef(false);
  const [painted, setPainted] = useState(false);
  const [busy, setBusy] = useState(false);
  const promptRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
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
    return { x: Math.max(0, Math.min(event.currentTarget.width, (event.clientX - rect.left) * event.currentTarget.width / rect.width)),
      y: Math.max(0, Math.min(event.currentTarget.height, (event.clientY - rect.top) * event.currentTarget.height / rect.height)) };
  };
  const start = (event: PointerEvent<HTMLCanvasElement>) => {
    if (busyRef.current) return;
    const p = point(event), ctx = event.currentTarget.getContext('2d');
    if (!p || !ctx) return;
    event.preventDefault(); drawing.current = true; strokes.current.push([p]);
    event.currentTarget.setPointerCapture?.(event.pointerId);
    ctx.strokeStyle = 'rgba(255, 60, 60, 0.5)'; line(ctx, [p], width(event.currentTarget)); setPainted(true);
  };
  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const p = point(event), ctx = event.currentTarget.getContext('2d'), stroke = strokes.current.at(-1);
    if (!p || !ctx || !stroke) return;
    const previous = stroke.at(-1)!; stroke.push(p);
    ctx.strokeStyle = 'rgba(255, 60, 60, 0.5)'; line(ctx, [previous, p], width(event.currentTarget));
  };
  const clear = () => {
    const c = canvas.current; if (c) c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
    strokes.current = []; drawing.current = false; setPainted(false);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busyRef.current) return;
    const c = canvas.current;
    const prompt = promptRef.current?.value ?? '';
    if (!client || !c || !painted || !prompt.trim()) { setError('Paint an area and describe the change.'); return; }
    busyRef.current = true; setBusy(true); setError('');
    try {
      const mask = document.createElement('canvas'); mask.width = c.width; mask.height = c.height;
      const ctx = mask.getContext('2d'); if (!ctx) throw new Error('Could not create a mask.');
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, mask.width, mask.height);
      ctx.globalCompositeOperation = 'destination-out'; ctx.strokeStyle = '#000';
      for (const stroke of strokes.current) line(ctx, stroke, width(mask));
      const response = await client.fetchResponse('/v1/image/edit', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: prompt.trim(), sourceBase64: source.slice('data:image/png;base64,'.length), maskBase64: mask.toDataURL('image/png').slice('data:image/png;base64,'.length) }) });
      const result = await response.json() as { ok?: boolean; imageBase64?: unknown; composited?: boolean };
      const image = `data:image/png;base64,${typeof result.imageBase64 === 'string' ? result.imageBase64 : ''}`;
      if (!response.ok || result.ok !== true || result.composited === false || !isDesignImageSrc(image)) throw new Error('Could not edit the picture. Try again.');
      onEdited(image, source); clear();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not edit the picture. Try again.'); }
    finally { busyRef.current = false; setBusy(false); }
  };
  return <section aria-label="Paint picture" className="space-y-2">
    <p>Paint the area to change.</p>
    <div style={{ position: 'relative', display: 'inline-block', maxWidth: '100%' }}>
      <img src={source} alt="Picture to edit" style={{ display: 'block', maxWidth: '100%', height: 'auto' }} onLoad={event => {
        const c = canvas.current; if (!c) return; c.width = event.currentTarget.naturalWidth; c.height = event.currentTarget.naturalHeight; clear();
      }} />
      <canvas ref={canvas} data-el="design.picture.brush" aria-label="Paint area to edit" onPointerDown={start} onPointerMove={move}
        onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; }}
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', touchAction: 'none', cursor: 'crosshair' }} />
    </div>
    <button type="button" onClick={clear} disabled={busy || !painted}>Clear paint</button>
    <form onSubmit={submit} className="space-y-2"><label>Describe the picture change
      <input data-el="design.picture.prompt" ref={promptRef} /></label>
      <button data-el="design.picture.apply" type="submit" disabled={busy || !client || !painted}>{busy ? 'Editing…' : 'Edit painted area'}</button>
    </form>
    {!client && <p role="status">Connect to the service to edit pictures.</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
