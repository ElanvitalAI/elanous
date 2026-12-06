'use client';

import { useCallback, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { isDesktopUserAgent } from '@/lib/desktop-menu-tree';
import { openInBrowserHref } from '@/lib/rich-widgets';
import { CREATIVE_WIDGET_ROUTE, type CreativeAsset, type CreativeWidget } from '../../../../../../src/creative/widget-contract';
import { ImageGallery } from './ImageGallery';

const statusLabel: Record<CreativeWidget['status'], string> = {
  approval: 'Generate?', insufficient: 'Insufficient credits', queued: 'In queue',
  running: 'Generating', done: 'Generation complete', failed: 'Generation failed',
  timeout: 'Generation timed out', cancelled: 'Generation cancelled',
};

const actionLabel = {
  variant: 'Create variant',
  upscale: 'Upscale',
  regenerate: 'Regenerate',
  rerun: 'Run this prompt again',
};

function useCreativeAsset(asset: CreativeAsset): string {
  const { client } = useDaemon();
  const [local, setLocal] = useState<{ path: string; url: string }>();
  useEffect(() => {
    if (!client || !asset.localUrl) return;
    const path = asset.localUrl;
    const controller = new AbortController();
    let url: string | undefined;
    void client.fetchResponse(path, { signal: controller.signal }).then(async (response) => {
      if (!response.ok) return;
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setLocal({ path, url });
    }).catch(() => {});
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [client, asset.localUrl]);
  return local && local.path === asset.localUrl ? local.url : asset.url;
}

function AssetPreview({ asset, caption }: { asset: CreativeAsset; caption?: string }) {
  const url = useCreativeAsset(asset);
  return asset.type.startsWith('video/')
    ? <video src={url} controls preload="metadata" className="max-w-full rounded" />
    : <div className="relative w-fit max-w-full">
      <ImageGallery images={[{ src: url, mediaType: asset.type }]} />
      {caption && <span className="pointer-events-none absolute inset-x-0 bottom-2 text-center font-bold text-white drop-shadow-md">
        {caption}
      </span>}
    </div>;
}

export function CreativeWidgetCard({ id }: { id: string }) {
  const { client, config } = useDaemon();
  const [job, setJob] = useState<CreativeWidget>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [choice, setChoice] = useState<string>();
  const [caption, setCaption] = useState('');
  const [reason, setReason] = useState('');
  const [refresh, setRefresh] = useState(0);

  const request = useCallback((operation: string, signal?: AbortSignal, assetId?: string, selectionReason?: string, estimated?: number) =>
    client.fetchJson<CreativeWidget>(CREATIVE_WIDGET_ROUTE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, operation, assetId, reason: selectionReason, estimated }),
      signal,
    }), [client, id]);

  useEffect(() => {
    if (!config.baseUrl || busy) return;
    // A finished job whose files are still being kept keeps polling until they are local.
    if (job && job.status !== 'queued' && job.status !== 'running' && !job.archiving) return;
    const controller = new AbortController();
    const poll = () => {
      void request('poll', controller.signal).then((fresh) => {
        if (!controller.signal.aborted) {
          setJob(fresh);
          setError(false);
        }
      }).catch(() => {
        if (controller.signal.aborted) return;
        setError(true);
        // A dropped connection keeps an active job polling on its interval, so the card resumes once the daemon answers.
        if (job) setRefresh((value) => value + 1);
      });
    };
    const timer = job ? window.setTimeout(poll, job.pollMs) : undefined;
    if (!job) poll();
    return () => {
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [config.baseUrl, config.token, job, busy, refresh, request]);

  async function act(operation: string, assetId?: string) {
    if (!config.baseUrl || busy) return;
    setBusy(true);
    try {
      const fresh = await request(operation, undefined, assetId, operation === 'select' ? reason : undefined,
        operation === 'approve' ? job?.estimated : undefined);
      setJob(fresh);
      setError(operation === 'save' && !fresh.saved);
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  if (!job) return error
    ? <button type="button" onClick={() => setRefresh((value) => value + 1)}>Retry loading creative job</button>
    : <p role="status">Loading creative job…</p>;

  const selected = choice ?? job.selected ?? job.assets[0]?.id;
  const active = job.status === 'queued' || job.status === 'running';
  const topUpHref = job.topUpUrl && openInBrowserHref(job.topUpUrl, typeof navigator !== 'undefined' && isDesktopUserAgent(navigator.userAgent));

  return (
    <section data-elanous-creative-widget={job.status} aria-label="Creative job" className="my-2 rounded-lg border border-border p-3">
      <p role="status" className="font-medium">{statusLabel[job.status]}
        {job.status === 'queued' && job.queue !== undefined ? ` · Position ${job.queue}` : ''}
      </p>
      {job.estimated !== undefined && <p className="text-sm">≈ {job.estimated} credits
        {job.actual !== undefined && <> → {job.actual} credits used</>}
      </p>}
      {active && <progress className="w-full" aria-label="Generation progress" max={1} value={job.progress} />}
      <div className="flex flex-wrap gap-3 text-sm">
        {job.status === 'approval' && <button type="button" disabled={busy} onClick={() => void act('approve')}>Generate</button>}
        {(job.status === 'approval' || (active && job.canCancel)) &&
          <button type="button" disabled={busy} onClick={() => void act('cancel')}>Cancel</button>}
        {job.status === 'insufficient' && topUpHref &&
          <a href={topUpHref} target="_blank" rel="noopener noreferrer">Top up in browser</a>}
      </div>
      {job.status === 'done' && <>
        {job.thumbnail && <label className="block text-sm">Thumbnail text
          <input value={caption} onChange={(event) => setCaption(event.target.value)} />
        </label>}
        <div className="grid gap-2 sm:grid-cols-2">
          {job.assets.map((asset, index) => <div key={asset.id}>
            <AssetPreview asset={asset} caption={job.thumbnail ? caption : undefined} />
            {(job.thumbnail || job.assets.length > 1) &&
              <label className="text-sm"><input type="radio" name={id} checked={selected === asset.id}
                onChange={() => setChoice(asset.id)} /> Candidate {index + 1}</label>}
          </div>)}
        </div>
        {job.thumbnail && selected && <>
          <label className="block text-sm">Selection note <input value={reason} onChange={(event) => setReason(event.target.value)} /></label>
          <button type="button" disabled={busy} onClick={() => void act('select', selected)}>
            {job.selected === selected ? 'Thumbnail selected' : 'Choose thumbnail'}
          </button>
        </>}
        <div className="flex flex-wrap gap-3 text-sm">
          {job.actions.map((action) => <button type="button" key={action} disabled={busy}
            onClick={() => void act(action, selected)}>{actionLabel[action]}</button>)}
          {job.project && (job.saved ? <span>Saved to project</span>
            : <button type="button" disabled={busy} onClick={() => void act('save')}>Save to project</button>)}
        </div>
      </>}
      {error && <p role="alert">Creative job could not be updated. <button type="button"
        onClick={() => void act('poll')}>Retry</button></p>}
      {job.children?.map((child) => <CreativeWidgetCard key={child} id={child} />)}
    </section>
  );
}
