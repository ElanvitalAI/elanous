'use client';

// The small picture before a chat that began with a shared picture. Read when the row comes into sight, once per picture.
import { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { useDaemon } from '@/components/providers/DaemonProvider';

const TOO_LARGE = 8 * 1024 * 1024; // not-policy: a row is not worth a larger download on a phone
const read = new Map<string, Promise<string>>();

export function RowPicture({ id, size }: { id?: string; size?: number }) {
  const { client, config } = useDaemon();
  const spot = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState('');
  useEffect(() => {
    const row = spot.current;
    if (!id || !config.baseUrl || (size ?? 0) > TOO_LARGE || !row || typeof IntersectionObserver !== 'function') return;
    let alive = true;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.disconnect();
      const got = read.get(id) ?? client.fetchResponse(`/v1/attachments/${id}`).then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : ''));
      read.set(id, got);
      void got.then((url) => { if (alive) setSrc(url); }).catch(() => { read.delete(id); });
    });
    seen.observe(row);
    return () => { alive = false; seen.disconnect(); };
  }, [client, config.baseUrl, id, size]);
  return <span ref={spot} aria-hidden="true" data-elanous-row-picture className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-muted-foreground">
    {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : <ImageIcon className="h-5 w-5" />}
  </span>;
}
