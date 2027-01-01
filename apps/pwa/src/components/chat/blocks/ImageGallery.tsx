'use client';

// DESKTOP-CHAT-RICH-WIDGETS — every picture the turn produced or captured (a browser screenshot, a generated or edited
// image, a render, a chart) shows in the answer: one picture full width, several as a thumbnail grid. Click = full view
// with zoom (fit ⇄ actual size), Save, and Open in browser (the desktop's built-in browser · a new tab on the web).
// Product text is English.

import { useEffect, useRef, useState } from 'react';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { imageFileName, openInBrowserHref } from '@/lib/rich-widgets';
import { canDraw } from '@/lib/draw-door';
import { readOwn } from '@/lib/own-picture';
import { DRAW_ON_PICTURE } from '@/lib/use-chat-drawing';
import { useWords } from '@/lib/screen-words';
import { ToScreen } from '../ToScreen';

export interface GalleryImage { src: string; mediaType: string; alt?: string; attachment?: true }

export function ImageGallery({ images: given, userMessage = false }: { images: GalleryImage[]; userMessage?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  // An address that ends in .png may be a web page (a file's page on a code site): what does not open as a picture is not shown.
  const [bad, setBad] = useState<ReadonlySet<string>>(new Set());
  // Image elements do not expose HTTP status. Probe only restored attachments after an image error;
  // a network error, authorization failure or invalid image is not evidence that the file is missing.
  const [attachmentErrors, setAttachmentErrors] = useState<Record<string, string>>({});
  // Read with the key where the plain address is refused, as on a phone.
  const [withKey, setWithKey] = useState<Record<string, string>>({}), made = useRef<string[]>([]), here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; made.current.forEach((url) => URL.revokeObjectURL(url)); made.current = []; }; }, []);
  const onImageError = (img: GalleryImage) => {
    if (!img.attachment) { setBad((was) => new Set(was).add(img.src)); return; }
    const failed = (): void => setAttachmentErrors((was) => ({ ...was, [img.src]: 'Unable to load file.' }));
    if (withKey[img.src]) { failed(); return; }
    void readOwn(img.src).then(async (response) => {
      if (response.ok && response.headers.get('content-type')?.startsWith('image/')) {
        const url = URL.createObjectURL(await response.blob());
        if (!here.current) { URL.revokeObjectURL(url); return; }
        made.current.push(url); setWithKey((was) => ({ ...was, [img.src]: url })); return;
      }
      failed();
      if (response.status !== 404) return;
      const body = await response.json().catch(() => null) as { error?: unknown } | null;
      if (body?.error === 'not_found') setAttachmentErrors((was) => ({ ...was, [img.src]: 'File not found.' }));
    }).catch(failed);
  };
  // `at` is the picture's place in the answer: one that drops out must not move the viewer to another picture.
  const images = given.map((img, at) => ({ ...img, at })).filter((img) => !bad.has(img.src));
  const shown = images.findIndex((img) => img.at === open);
  if (images.length === 0) return null;
  const single = images.length === 1;
  return (
    <div data-elanous-image-gallery="" data-elanous-image-count={images.length}
      className={single ? 'my-1' : 'my-1 grid grid-cols-2 gap-1.5 sm:grid-cols-3'}>
      {images.map((img, i) => attachmentErrors[img.src] ? (
        <div key={`${img.src}-${img.at}`} role="status">{img.alt ?? 'File'} — {attachmentErrors[img.src]}</div>
      ) : (
        <button key={`${img.src}-${img.at}`} type="button" onClick={() => setOpen(img.at)}
          className={`group relative block overflow-hidden rounded border border-border bg-muted/30 ${single ? 'max-w-full' : 'aspect-video'}`}
          aria-label={`Open ${img.alt ?? `image ${i + 1}`}`}>
          <img src={withKey[img.src] ?? img.src} alt={img.alt ?? `inline image (${img.mediaType})`} loading="lazy" onError={() => onImageError(img)}
            data-el={userMessage ? 'chat.sent.image' : undefined} data-elanous-block-kind="image" data-elanous-media-type={img.mediaType}
            className={single ? 'max-h-[28rem] max-w-full' : 'h-full w-full object-cover'} />
        </button>
      ))}
      {single && !userMessage && !attachmentErrors[images[0]!.src] && <ToScreen src={images[0]!.src} className="mt-1.5" />}
      {shown >= 0 && (
        <ImageViewer images={images.map((img) => ({ ...img, src: withKey[img.src] ?? img.src, given: img.src }))} index={shown} onIndex={(i) => setOpen(images[i]!.at)} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}

function ImageViewer({ images, index, onIndex, onClose }: { images: (GalleryImage & { given: string })[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const [actual, setActual] = useState(false), t = useWords();
  const img = images[index]!;
  const desktop = typeof navigator !== 'undefined' && isDesktopUserAgent(navigator.userAgent);
  const openHref = openInBrowserHref(img.src, desktop);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight' && index < images.length - 1) onIndex(index + 1);
      else if (e.key === 'ArrowLeft' && index > 0) onIndex(index - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, images.length, onClose, onIndex]);
  return (
    <div role="dialog" aria-modal="true" aria-label="Image" data-elanous-image-viewer=""
      className="fixed inset-0 z-50 flex flex-col bg-black/85 text-white" onClick={onClose}>
      <div className="flex items-center justify-between gap-3 px-4 py-2 text-xs" onClick={(e) => e.stopPropagation()}>
        <span className="truncate">{img.alt ?? ''}{images.length > 1 ? ` · ${index + 1} / ${images.length}` : ''}</span>
        <span className="flex shrink-0 gap-3">
          <button type="button" onClick={() => setActual(!actual)} className="underline underline-offset-2">{t(actual ? 'Fit to window' : 'Actual size')}</button>
          <a href={img.src} download={imageFileName(img.src, img.mediaType, index)} className="underline underline-offset-2">{t('Save')}</a>
          {openHref && <a href={openHref} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Open in browser</a>}
          <button type="button" onClick={onClose} className="underline underline-offset-2">{t('Close')}</button>
        </span>
      </div>
      <div className={`flex flex-1 items-center justify-center ${actual ? 'overflow-auto' : 'overflow-hidden'} p-2`}>
        <img src={img.src} alt={img.alt ?? 'image'} onClick={(e) => { e.stopPropagation(); setActual(!actual); }}
          className={actual ? 'max-w-none cursor-zoom-out' : 'max-h-full max-w-full cursor-zoom-in object-contain'} />
      </div>
      <div className="flex justify-center px-4 pt-2 empty:hidden" onClick={(e) => e.stopPropagation()}><ToScreen key={img.given} src={img.given} className="justify-center" /></div>
      {canDraw() && <div className="flex justify-center px-4 pb-4 pt-2" onClick={(e) => e.stopPropagation()}>
        <button type="button" data-elanous-draw-answer className="min-h-12 rounded-full bg-white px-6 text-base font-semibold text-black"
          onClick={() => { onClose(); window.dispatchEvent(new CustomEvent(DRAW_ON_PICTURE, { detail: { src: img.src, ...(img.alt ? { name: img.alt } : {}) } })); }}>{t('Answer by drawing on it')}</button>
      </div>}
      {images.length > 1 && (
        <div className="flex justify-center gap-4 pb-3 text-xs" onClick={(e) => e.stopPropagation()}>
          <button type="button" disabled={index === 0} onClick={() => onIndex(index - 1)} className="underline disabled:opacity-40">{t('Previous picture')}</button>
          <button type="button" disabled={index === images.length - 1} onClick={() => onIndex(index + 1)} className="underline disabled:opacity-40">{t('Next picture')}</button>
        </div>
      )}
    </div>
  );
}
