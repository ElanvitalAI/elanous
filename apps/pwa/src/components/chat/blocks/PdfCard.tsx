'use client';

import { useEffect, useState } from 'react';
import { pdfHref } from '@/lib/rich-widgets';

export function PdfCard({ href, pages }: { href: string; pages?: number }) {
  const safe = pdfHref(href);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    if (!safe) return;
    // Probe only our own origin: a cross-origin PDF without CORS headers, or a server that answers HEAD with 405, can still
    // show in the iframe — the probe must never hide a preview that would work. Only a definite «not there» hides it.
    let sameOrigin = false;
    try {
      sameOrigin = typeof window !== 'undefined' && window.location?.href
        ? new URL(safe, window.location.href).origin === window.location.origin
        : !/^[a-z][a-z0-9+.-]*:\/\//i.test(safe);
    } catch { sameOrigin = false; }
    if (!sameOrigin) return;
    const controller = new AbortController();
    void fetch(safe, { method: 'HEAD', signal: controller.signal }).then(response => {
      if (response.status === 404 || response.status === 410) setFailed(true);
    }).catch(() => { /* network trouble is not proof the file is missing — keep the preview */ });
    return () => controller.abort();
  }, [safe]);
  if (!safe) return null;
  let name = 'document.pdf';
  try { name = decodeURIComponent(safe.split(/[/?#]/).filter(Boolean).at(-1) ?? name); } catch { /* keep a safe label */ }
  return <article data-elanous-pdf-card="" className="my-2 rounded border border-border bg-card p-3 not-prose">
    <div className="flex items-center justify-between gap-2 text-sm"><strong>{name}</strong><span>{pages ? `${pages} ${pages === 1 ? 'page' : 'pages'}` : 'Pages in viewer'}</span></div>
    {failed ? <p role="status" className="text-xs text-muted-foreground">Preview unavailable. Open or download the PDF.</p>
      : <iframe title={`Preview of ${name}`} src={`${safe}#page=1&view=FitH`} onError={() => setFailed(true)}
        className="mt-2 h-52 w-full rounded border border-border" />}
    <div className="mt-2 flex gap-3 text-sm"><a href={safe} target="_blank" rel="noopener noreferrer">Open</a>
      <a href={safe} download={name}>Download</a></div>
  </article>;
}
