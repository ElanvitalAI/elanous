'use client';

import { useMemo, useState } from 'react';
import { openPack, PACK_LIMITS, type OpenPack } from '../../../../../../src/design/docs/pack/pack-open';
import { readCanvas } from '../../../lib/design/json-canvas';
import { packAsProject } from '../../../lib/design/pack-as-project';
import { DocTabs } from './DocTabs';
import { MapAsLanes } from './MapAsLanes';
import { useWords } from '../../../lib/screen-words';

/** Reads a selected archive in memory; project data is rendered as text, never as HTML. */
export function PackOnPhone() {
  const t = useWords();
  const [pack, setPack] = useState<OpenPack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generation] = useState(() => ({ current: 0 }));
  async function choose(file: File | undefined) {
    const current = ++generation.current;
    setPack(null); setError(null);
    if (!file) return;
    if (file.size > PACK_LIMITS.archiveBytes) {
      setError(t('File is too large: {size} bytes (limit {limit} bytes).', { size: file.size, limit: PACK_LIMITS.archiveBytes }));
      return;
    }
    try {
      const opened = await openPack(file, file.name);
      if (current !== generation.current) return;
      setPack(opened);
    } catch (reason) {
      if (current === generation.current) setError(reason instanceof Error ? reason.message : t('Could not open this project file.'));
    }
  }
  const project = useMemo(() => {
    if (!pack) return null;
    const canvas = readCanvas(JSON.stringify(pack.map));
    const client = packAsProject(pack);
    // A synthetic entry exists only inside the in-memory client.
    let mapPath = '__project_map__.canvas';
    while (pack.files.some((file) => file.path === mapPath)) mapPath = `_${mapPath}`;
    return {
      canvas, mapPath,
      client: { ...client, async fetchResponse(url: string, init?: RequestInit) {
        const response = await client.fetchResponse(url, init);
        const address = new URL(url, 'https://elanous.invalid');
        if (address.searchParams.has('path') || (init?.method && init.method !== 'GET')) return response;
        const data = await response.json();
        data.ok = true;
        const word = address.searchParams.get('find')?.toLowerCase() ?? '';
        if (mapPath.toLowerCase().includes(word)) data.files.push({ path: mapPath, kind: 'canvas', bytes: 0, changedAt: pack.manifest.project.madeAt, editable: false });
        return Response.json(data);
      } },
    };
  }, [pack]);
  return <main className="mx-auto flex max-w-3xl flex-col gap-4 p-4" data-el="design.phone-pack">
    <h1 className="text-xl font-semibold">{t('Open a project file')}</h1>
    <label className="rounded-lg border border-input bg-card p-3">
      {t('Open from files')}
      <input data-el="design.phone-pack.file" type="file" accept=".elanous,application/vnd.elanous.project+zip" onChange={(event) => { void choose(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
    </label>
    {error && <p role="alert">{error}</p>}
    {pack && project && <section data-el="design.phone-pack.read" className="flex h-[32rem] flex-col gap-2">
      <h2 className="font-semibold">{pack.name} · {t('Read only')}</h2>
      <div className="min-h-0 flex-1">
        <DocTabs key={pack.name} client={project.client} initialPath={pack.files.find((file) => file.text !== undefined)?.path ?? project.mapPath} renderViewer={(path, open) => path === project.mapPath ?
          <div data-el="design.phone-pack.map" className="flex min-h-0 flex-1 flex-col">{project.canvas ?
            <MapAsLanes nodes={project.canvas.nodes} onOpen={(target) => { if (pack.files.some((file) => file.path === target && file.text !== undefined)) open(target); }} activeLane={null} highlighted={new Set()} /> :
            <p className="p-3">{t('No readable map in this project.')}</p>}</div> :
          <pre data-el="design.phone-pack.document" className="overflow-auto whitespace-pre-wrap p-3">{pack.files.find((file) => file.path === path)?.text ?? ''}</pre>} />
      </div>
    </section>}
  </main>;
}
