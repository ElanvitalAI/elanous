'use client';

// DESKTOP-CHAT-RICH-WIDGETS — every picture the turn produced or captured (a browser screenshot, a generated or edited
// image, a render, a chart) shows in the answer: one picture full width, several as a thumbnail grid. Click = full view
// with zoom (fit ⇄ actual size), Save, and Open in browser (the desktop's built-in browser · a new tab on the web).
// Product text is English.

import { useEffect, useState } from 'react';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { imageFileName, openInBrowserHref } from '@/lib/rich-widgets';

export interface GalleryImage { src: string; mediaType: string; alt?: string }

export function ImageGallery({ images }: { images: GalleryImage[] }) {
  const [open, setOpen] = useState<number | null>(null);
  if (images.length === 0) return null;
  const single = images.length === 1;
  return (
    <div data-elanous-image-gallery="" data-elanous-image-count={images.length}
      className={single ? 'my-1' : 'my-1 grid grid-cols-2 gap-1.5 sm:grid-cols-3'}>
      {images.map((img, i) => (
        <button key={`${img.src}-${i}`} type="button" onClick={() => setOpen(i)}
          className={`group relative block overflow-hidden rounded border border-border bg-muted/30 ${single ? 'max-w-full' : 'aspect-video'}`}
          aria-label={`Open ${img.alt ?? `image ${i + 1}`}`}>
          <img src={img.src} alt={img.alt ?? `inline image (${img.mediaType})`} loading="lazy"
            data-elanous-block-kind="image" data-elanous-media-type={img.mediaType}
            className={single ? 'max-h-[28rem] max-w-full' : 'h-full w-full object-cover'} />
        </button>
      ))}
      {open !== null && images[open] && (
        <ImageViewer images={images} index={open} onIndex={setOpen} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}

function ImageViewer({ images, index, onIndex, onClose }: { images: GalleryImage[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const [actual, setActual] = useState(false);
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
        <span className="truncate">{img.alt ?? ''}{images.length > 1 ? ` · ${index + 1} of ${images.length}` : ''}</span>
        <span className="flex shrink-0 gap-3">
          <button type="button" onClick={() => setActual(!actual)} className="underline underline-offset-2">{actual ? 'Fit to window' : 'Actual size'}</button>
          <a href={img.src} download={imageFileName(img.src, img.mediaType, index)} className="underline underline-offset-2">Save</a>
          {openHref && <a href={openHref} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">Open in browser</a>}
          <button type="button" onClick={onClose} className="underline underline-offset-2">Close</button>
        </span>
      </div>
      <div className={`flex flex-1 items-center justify-center ${actual ? 'overflow-auto' : 'overflow-hidden'} p-2`}>
        <img src={img.src} alt={img.alt ?? 'image'} onClick={(e) => { e.stopPropagation(); setActual(!actual); }}
          className={actual ? 'max-w-none cursor-zoom-out' : 'max-h-full max-w-full cursor-zoom-in object-contain'} />
      </div>
      {images.length > 1 && (
        <div className="flex justify-center gap-4 pb-3 text-xs" onClick={(e) => e.stopPropagation()}>
          <button type="button" disabled={index === 0} onClick={() => onIndex(index - 1)} className="underline disabled:opacity-40">Previous</button>
          <button type="button" disabled={index === images.length - 1} onClick={() => onIndex(index + 1)} className="underline disabled:opacity-40">Next</button>
        </div>
      )}
    </div>
  );
}
