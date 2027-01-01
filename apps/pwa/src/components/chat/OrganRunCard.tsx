'use client';

import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import type { ChatBlock } from '@/lib/chat-runtime';
import { artifactFileUrl, workApi, type ArtifactView } from '@/lib/work-canvas';

import { HtmlArtifactCard } from './blocks/HtmlArtifactCard';
import { ImageGallery } from './blocks/ImageGallery';
import { SheetWidget } from './blocks/SheetWidget';
import { WorkbookWidget } from './blocks/WorkbookWidget';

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

/** What a run of an organ left in the chat: its files, and why it ended when it did not finish. While it works, the line of the team speaks. */
export function OrganRunCard({ block }: { block: Extract<ChatBlock, { kind: 'organ_run' }> }) {
  const { receipt, result } = block;
  const { client } = useDaemon();
  const [files, setFiles] = useState<ArtifactView[]>([]);
  useEffect(() => {
    if (!result) return;
    let current = true;
    void workApi.artifacts(client, { organ: receipt.stageRef }).then(value => {
      if (current) setFiles(value.artifacts.filter(file => file.hasFile));
    }).catch(() => {});
    return () => { current = false; };
  }, [client, receipt.stageRef, result]);
  const why = typeof result?.error === 'string' && result.status !== 'stopped' ? result.error : null;
  if (!files.length && !why) return null;

  return <section aria-label={receipt.title} data-organ-run={receipt.runId} className="text-sm">
    {why && <p>{why}</p>}
    {files.length > 0 && <ul className="space-y-1">
      {files.map(file => <RunArtifact key={file.id} file={file} />)}
    </ul>}
  </section>;
}
