'use client';

import { useEffect, useState } from 'react';
import { useOptionalDaemon } from '@/components/providers/DaemonProvider';
import { useKorean } from '@/lib/screen-words';

type Picture = { key: string; url: string; loading: boolean; objectUrl: boolean };

/** Fetch with the daemon's credentials, never putting a bearer token in an image URL. */
export function VersionPicture({ id, version, environment }: { id: string; version: string | null; environment?: 'live' | 'simulation' }) {
  const daemon = useOptionalDaemon();
  const korean = useKorean();
  const [phone, setPhone] = useState(false);
  const [picture, setPicture] = useState<Picture | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(max-width: 639px)');
    const update = () => setPhone(query.matches);
    update(); query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const key = `${id}:${version}:${environment ?? ''}:${phone}`;
  useEffect(() => {
    if (!daemon || !version || (!id.startsWith('page:') && !id.startsWith('hosted:'))) return;
    let alive = true, objectUrl: string | undefined;
    setPending(true); setFailed(false); setPicture(null);
    const load = async () => {
      if (id.startsWith('page:')) {
        const params = new URLSearchParams({ v: version, size: phone ? 'phone' : 'wide' });
        const response = await daemon.client.fetchResponse(`/v1/my-apps/${encodeURIComponent(id)}/picture?${params}`);
        if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw new Error('picture unavailable');
        const blob = await response.blob();
        if (!blob.size) throw new Error('empty picture');
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setPicture({ key, url: objectUrl, loading: response.headers.get('x-picture-loading') === 'true', objectUrl: true });
      } else {
        if (!environment) throw new Error('missing environment');
        const params = new URLSearchParams({ version, environment });
        const result = await daemon.client.fetchJson<{ image: string; takenWhileLoading?: boolean }>(`/v1/apps/${encodeURIComponent(id.slice(7))}/version-preview?${params}`);
        if (!result.image || !/^[A-Za-z0-9+/]+={0,2}$/.test(result.image)) throw new Error('invalid picture');
        if (alive) setPicture({ key, url: `data:image/png;base64,${result.image}`, loading: result.takenWhileLoading === true, objectUrl: false });
      }
    };
    void load().catch(() => { if (alive) setFailed(true); }).finally(() => { if (alive) setPending(false); });
    return () => { alive = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [daemon?.client, id, version, environment, phone, key]);
  if (!daemon || !version || (!id.startsWith('page:') && !id.startsWith('hosted:'))) return null;
  const current = picture?.key === key ? picture : null;
  return <div data-version-picture={version} className="space-y-1">
    {current && <><img src={current.url} alt={korean ? `${version}판의 화면` : `Version ${version} picture`} className="h-auto max-h-48 w-full rounded-md object-contain" />{current.loading && <p role="status">{korean ? '불러오는 중에 찍은 화면이에요.' : 'Picture taken while loading.'}</p>}</>}
    {!current && (pending ? <p role="status">{korean ? '화면을 불러오는 중…' : 'Loading picture…'}</p> : failed ? <p>{korean ? '화면을 불러오지 못했어요.' : 'Picture unavailable.'}</p> : null)}
  </div>;
}
