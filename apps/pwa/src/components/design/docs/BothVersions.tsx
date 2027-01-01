'use client';

import { useEffect, useState } from 'react';
import { read, type DocsClient } from '@/lib/design/design-docs-client';
import { withProject } from '@/lib/design/design-project';
import { diffLines } from '@/lib/design/doc-repair';
import { useWords } from '@/lib/screen-words';

type Version = { text: string; version: string; kind: string };

function shapes(text: string): Map<string, string> | null {
  try {
    const value = JSON.parse(text) as { elements?: unknown; nodes?: unknown; edges?: unknown };
    const elements = Array.isArray(value.elements) ? value.elements : Array.isArray(value.nodes) ? [...value.nodes, ...(Array.isArray(value.edges) ? value.edges : [])] : null;
    if (!elements) return null;
    const result = new Map<string, string>();
    for (const element of elements) {
      if (!element || typeof element !== 'object' || typeof element.id !== 'string' || result.has(element.id)) return null;
      result.set(element.id, JSON.stringify(element));
    }
    return result;
  } catch { return null; }
}

export function BothVersions({ client, original, other, disabled, done }: { client: DocsClient; original: string; other: string; disabled: boolean; done: () => void }) {
  const t = useWords();
  const [versions, setVersions] = useState<[Version, Version] | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setVersions(null); setError(false);
    void Promise.all([read(client, original), read(client, other)]).then(([a, b]) => {
      if (!live) return;
      if (!a.ok || !b.ok || a.text === undefined || b.text === undefined) { setError(true); return; }
      setVersions([{ text: a.text, version: a.version, kind: a.kind }, { text: b.text, version: b.version, kind: b.kind }]);
    }).catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [client, original, other]);
  const choose = async (choice: 'this' | 'other' | 'both') => {
    if (!versions || busy || disabled) return;
    setBusy(true); setError(false);
    try {
      const response = await client.fetchResponse(withProject(`/v1/design/docs?path=${encodeURIComponent(original)}&action=pair-choose`), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ other, choice, originalVersion: versions[0].version, otherVersion: versions[1].version }),
      });
      const body = await response.json() as { ok?: boolean };
      if (!response.ok || body.ok !== true) throw new Error('resolution failed');
      done();
    } catch { setError(true); } finally { setBusy(false); }
  };
  const lines = versions && diffLines(versions[0].text, versions[1].text);
  const a = versions && shapes(versions[0].text), b = versions && shapes(versions[1].text);
  const changed = a && b ? [...new Set([...a.keys(), ...b.keys()])].filter(id => a.get(id) !== b.get(id)) : null;
  return <section data-el="design.docs.both-versions" className="space-y-3 overflow-auto p-4 text-sm" aria-label={t('Compare both versions')}>
    <h2>{t('Compare both versions')}</h2>
    {error && <p role="alert">{t('Both versions could not be read or resolved. Refresh and try again.')}</p>}
    {disabled && <p>{t('Save open changes before resolving these versions.')}</p>}
    {versions && <>
      <div className="grid grid-cols-2 gap-3">{versions.map((version, index) => <div key={index} className="min-w-0"><strong>{index === 0 ? original : other}</strong><pre className="overflow-auto whitespace-pre-wrap">{version.text}</pre></div>)}</div>
      {changed ? <div><strong>{t('Changed shapes')}</strong><ul>{changed.map(id => <li key={id}>{id}</li>)}</ul></div> : <pre className="overflow-auto whitespace-pre-wrap">{lines?.map((line, index) => <span className="block" key={index}>{line.kind === 'remove' ? '- ' : line.kind === 'add' ? '+ ' : '  '}{line.text}</span>)}</pre>}
      {!client.lookOnly && <div className="flex flex-wrap gap-2"><button disabled={busy || disabled} onClick={() => void choose('this')}>{t('Use this version')}</button><button disabled={busy || disabled} onClick={() => void choose('other')}>{t('Use the other version')}</button><button disabled={busy || disabled} onClick={() => void choose('both')}>{t('Keep both versions')}</button></div>}
    </>}
  </section>;
}
