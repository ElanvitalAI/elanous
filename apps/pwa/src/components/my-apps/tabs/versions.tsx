'use client';

import { useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { useWords } from '@/lib/screen-words';
import { VersionPicture } from '../VersionPicture';
import { useMyAppWords } from '../MyAppCard';
import type { App, Version } from '../AppPage';

export function Versions({ app, versions, selectedVersion, setSelectedVersion, previewBusy, previewError, openVersion }: { app: App; versions: Version[] | null; selectedVersion: string | null; setSelectedVersion: (version: string) => void; previewBusy: string | null; previewError: { key: string; unavailable: boolean } | null; openVersion: (version: Version) => Promise<void> }) {
  const t = useWords(), cardWords = useMyAppWords();
  const { client } = useDaemon();
  const [image, setImage] = useState<{ version: string; data: string } | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const open = async (version: Version) => {
    setError(false);
    setImage(null);
    setLoading(true);
    try {
      const params = new URLSearchParams({ version: version.versionId, environment: version.environment });
      const result = await client.fetchJson<{ image: string }>(`/v1/apps/${encodeURIComponent(app.slug)}/version-preview?${params}`);
      if (!result.image || !/^[A-Za-z0-9+/]+={0,2}$/.test(result.image)) throw new Error('invalid preview');
      setImage({ version: version.versionId, data: result.image });
    } catch { setError(true); } finally { setLoading(false); }
  };
  if (versions === null) return <p role="alert">{t('Could not load versions.')}</p>;
  if (versions.length === 0) return <p>{t('No versions yet.')}</p>;
  return <>
    {image && <div role="dialog" aria-label={t('Version preview')} className="my-3 space-y-2"><p>{t('Version preview')}: {image.version}</p><img alt={t('Version preview')} src={`data:image/png;base64,${image.data}`} /><button type="button" onClick={() => setImage(null)}>{t('Close preview')}</button></div>}
    {error && <p role="alert">{t('Could not load preview.')}</p>}
    <ol className="mt-3 space-y-3">
    {versions.map((version, index) => {
      const live = app.lifecycle?.status === 'live' && app.lifecycle.currentVersion === version.versionId;
      return <li key={`${version.environment}-${version.versionId}-${index}`} className="rounded border border-border p-4"><div data-version={version.versionId}>
        <VersionPicture id={`hosted:${app.slug}`} version={version.versionId} environment={version.environment} />
        <p className="font-semibold">{version.versionId} · {live ? cardWords('Live') : t(version.environment === 'simulation' ? 'Preview' : 'Not live')}</p>
        {version.environment === 'simulation' && version.fingerprint && version.receiptId && <label><input type="radio" name="promotion-version" checked={selectedVersion === version.versionId} onChange={() => setSelectedVersion(version.versionId)} /> {t('Choose this version to publish')}</label>}
        <time className="block" dateTime={version.occurredAt}>{new Date(version.occurredAt).toLocaleString()}</time><p>{t('Trigger')}: {t(version.trigger)}</p>
        {version.previewAvailability === 'unavailable' ? <p role="status">{t('Preview unavailable')}</p> : <>
          {version.previewAvailability !== 'available' && <p>{t('Preview availability unknown')}</p>}
          <button type="button" disabled={previewBusy !== null} onClick={() => void openVersion(version)} className="inline-flex min-h-11 items-center underline disabled:opacity-50">{t(previewBusy === `${version.environment}:${version.versionId}` ? 'Opening preview…' : 'Open hosted preview')}</button>
          {previewError?.key === `${version.environment}:${version.versionId}` && <p role="alert">{t(previewError.unavailable ? 'Preview unavailable' : 'Could not open preview. Try again.')}</p>}
        </>}
        {version.note ? <div className="mt-2 border-t border-border pt-2 text-sm"><p>{version.note.sentence}</p><p>{t('{added} added · {changed} changed · {removed} removed', version.note.counts)}</p>
          <details><summary>{t('File list')}</summary><ul>{version.note.files.map(file => <li key={file.path}>{t(file.kind)}: {file.path}</li>)}</ul></details></div> : version.summary ? <p className="mt-2 border-t border-border pt-2 text-sm">{version.summary}</p> : null}
        </div>
        <button type="button" disabled={loading} onClick={() => void open(version)} className="mr-4 min-h-11 text-link underline disabled:opacity-50">{t('Open preview')}</button>
      </li>;
    })}
  </ol></>;
}
