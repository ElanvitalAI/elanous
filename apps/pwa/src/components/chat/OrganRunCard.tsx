'use client';

import { createContext, useContext, useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import type { ChatBlock } from '@/lib/chat-runtime';
import { stageApi } from '@/lib/elan-stage-client';
import { postStageLink, stageWorkUrl } from '@/lib/stage-link';
import { artifactFileUrl, workApi, type ArtifactView } from '@/lib/work-canvas';
import { useIsDesktopApp } from './use-stage-link';

import { HtmlArtifactCard } from './blocks/HtmlArtifactCard';
import { ImageGallery } from './blocks/ImageGallery';
import { SheetWidget } from './blocks/SheetWidget';
import { WorkbookWidget } from './blocks/WorkbookWidget';

export const OrganStageSelection = createContext<(stageRef: string) => void>(() => {});

function useRunFeed(stageRef: string, settled: boolean) {
  const { client } = useDaemon();
  const [phase, setPhase] = useState('Preparing');
  useEffect(() => {
    if (settled) return;
    const abort = new AbortController();
    void (async () => {
      let version: number | null = null;
      while (!abort.signal.aborted) {
        const list = await stageApi.organs(client, version, abort.signal);
        if (list.organs.some(organ => organ.organ === stageRef)) break;
        version = list.version;
      }
      let after = 0;
      while (!abort.signal.aborted) {
        const page = await stageApi.events(client, stageRef, after, abort.signal);
        after = page.lastSeq;
        if (page.done) { setPhase('Packaging'); return; }
        for (const event of page.events) {
          if (event.type === 'organ.formed' || event.type === 'human.replied') setPhase('Working');
          if (event.type === 'human.needed') setPhase('Needs you');
        }
      }
    })().catch(() => { if (!abort.signal.aborted) setPhase('Status unavailable'); });
    return () => abort.abort();
  }, [client, stageRef, settled]);
  return phase;
}

function RunArtifact({ file }: { file: ArtifactView }) {
  const url = artifactFileUrl(file.id);
  const name = file.path?.split('/').pop() ?? file.title;
  const ext = name.split('.').pop()?.toLowerCase();
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const image = file.preview === 'image';
  const sheet = ext === 'csv' || ext === 'tsv' ? ext : null;
  const workbook = ext === 'xls' || ext === 'xlsx';
  const open = async () => {
    if (preview !== null) { setPreview(null); return; }
    setError(false);
    if (image) { setPreview(url); return; }
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error('File unavailable');
      if (sheet) setPreview(await response.text());
      else {
        const blob = await response.blob();
        const reader = new FileReader();
        reader.onload = () => setPreview(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => setError(true);
        reader.readAsDataURL(blob);
      }
    } catch { setError(true); }
  };
  // DESKTOP-HTML-ARTIFACT-WIDGET — the team's HTML report shows right away as the chat's HTML card (no click to preview).
  if (file.preview === 'html' || ext === 'html' || ext === 'htm') return <li><HtmlArtifactCard href={url} title={name} /></li>;
  return <li>
    <a className="underline" href={url} target="_blank" rel="noreferrer" onClick={event => {
      if ((!image && !sheet && !workbook) || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void open();
    }}>{file.title}</a>
    {error && <span role="status"> Preview unavailable</span>}
    {preview !== null && (image ? <ImageGallery images={[{ src: preview, mediaType: 'image/*', alt: file.title }]} />
      : sheet ? <SheetWidget name={name} source={sheet} text={preview} />
      : <WorkbookWidget name={name} data={preview} />)}
  </li>;
}

export function OrganRunCard({ block }: { block: Extract<ChatBlock, { kind: 'organ_run' }> }) {
  const { receipt, result } = block;
  const { client } = useDaemon();
  const desktop = useIsDesktopApp();
  const select = useContext(OrganStageSelection);
  const phase = useRunFeed(receipt.stageRef, !!result);
  const [files, setFiles] = useState<ArtifactView[]>([]);
  const packaged = phase === 'Packaging';
  useEffect(() => {
    if (!packaged && !result) return;
    let current = true;
    void workApi.artifacts(client, { organ: receipt.stageRef }).then(value => {
      if (current) setFiles(value.artifacts.filter(file => file.hasFile));
    }).catch(() => {});
    return () => { current = false; };
  }, [client, receipt.stageRef, result, packaged]);

  return <section aria-label="Organ run" data-organ-run={receipt.runId} className="rounded-lg border border-border px-3 py-2 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{receipt.title}</strong>
      <span role="status">{result ? result.status === 'done' ? 'Done' : 'Failed' : phase}</span>
    </div>
    <div className="text-muted-foreground">{receipt.members.join(' · ')}</div>
    {receipt.project === null && <p className="text-muted-foreground">No project context. Files are saved in the default outputs folder.</p>}
    {typeof result?.error === 'string' && <p>{result.error}</p>}
    <a className="underline" href={stageWorkUrl(receipt.stageRef, {})} onClick={event => {
      if (result && !desktop) return;
      event.preventDefault();
      if (!result) select(receipt.stageRef);
      if (desktop) postStageLink({ kind: 'live', organ: receipt.stageRef }, { desktop });
    }}>Open stage</a>
    {files.length > 0 && <ul className="mt-2 space-y-1">
      {files.map(file => <RunArtifact key={file.id} file={file} />)}
    </ul>}
  </section>;
}
