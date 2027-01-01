'use client';

// INSTANT-APP-LINK — /apps/run?app=<name>: what `eln app link` opens on a phone. One app and nothing else: no menus, no chat, no sign-in of
// this device; the link's own cookie opens this app only.
import { useEffect, useState } from 'react';
import { InstantAppView, type AppClient } from '@/components/apps/InstantAppView';
import { INSTANT_APPS } from '@/lib/instant-app';
import { useWords } from '@/lib/screen-words';

const fetchResponse = (path: string, init?: RequestInit): Promise<Response> => fetch(path, { ...init, credentials: 'same-origin' });
const client: AppClient = {
  fetchResponse,
  async fetchJson<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetchResponse(path, init);
    if (!res.ok) {
      const body: unknown = await res.json().catch(() => null);
      const error = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : String(res.status);
      throw new Error(error);
    }
    return await res.json() as T;
  },
};

export default function InstantAppRunPage() {
  const t = useWords();
  const [slug, setSlug] = useState<string | null>(null);
  const [version, setVersion] = useState<number | undefined>();
  useEffect(() => {
    const app = new URLSearchParams(window.location.search).get('app') ?? '';
    const requestedVersion = new URLSearchParams(window.location.search).get('version');
    if (requestedVersion && /^[1-9]\d*$/.test(requestedVersion) && Number.isSafeInteger(Number(requestedVersion))) setVersion(Number(requestedVersion));
    setSlug(app);
    if (!app) return;
    // «Add to Home Screen» then makes an icon of this app, not of Elanous.
    const manifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]') ?? document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'manifest' }));
    manifest.crossOrigin = 'use-credentials';
    manifest.href = `${INSTANT_APPS}/${encodeURIComponent(app)}/manifest`;
  }, []);
  if (slug === null) return null;
  if (!slug) return <p className="p-6 text-base">{t('This link has ended. Please ask for a new one.')}</p>;
  return <div className="fixed inset-0 bg-background pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]"><InstantAppView client={client} slug={slug} version={version} linked onTitle={(title) => { document.title = title; document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', title); }} /></div>;
}
