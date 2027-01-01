'use client';

import { useEffect, useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { Button } from '@/components/ui/button';
import { useKorean, useWords } from '@/lib/screen-words';

type Action = { id: string; title: string };
const CAPACITY = 8; // not-policy: wide widget capacity
const SMALL = 4; // not-policy: small widget capacity

export function Chosen() {
  const { client } = useDaemon(), words = useWords(), korean = useKorean();
  const [available, setAvailable] = useState<Action[]>([]), [chosen, setChosen] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [dragged, setDragged] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [catalog, glance] = await Promise.all([client.fetchResponse('/v1/actions'), client.fetchResponse('/v1/glance')]);
        if (!catalog.ok || !glance.ok) throw new Error();
        const list = await catalog.json() as { actions: Array<{ id: string; icon?: string; title: { ko: string; en: string } }> };
        const selection = await glance.json() as { actions: Action[] };
        if (live) { setAvailable(list.actions.filter(a => a.icon).map(a => ({ id: a.id, title: (korean ? a.title.ko : a.title.en) }))); setChosen(selection.actions.map(a => a.id)); setLoaded(true); }
      } catch { if (live) setMessage('Could not load or save button choices. Try again.'); }
    })();
    return () => { live = false; };
  }, [client, korean]);
  const move = (id: string, target: number) => setChosen(old => {
    const from = old.indexOf(id); if (from < 0 || target < 0 || target >= old.length) return old;
    const next = [...old]; next.splice(from, 1); next.splice(target, 0, id); return next;
  });
  const save = async () => {
    setBusy(true); setMessage('');
    try {
      const response = await client.fetchResponse('/v1/actions/chosen', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ actions: chosen }) });
      if (!response.ok) throw new Error();
      setMessage('Button choices saved');
    } catch { setMessage('Could not load or save button choices. Try again.'); } finally { setBusy(false); }
  };
  const name = (id: string) => available.find(a => a.id === id)?.title ?? id;
  return <section data-el="quick.chosen" className="space-y-3 rounded-lg border border-border bg-card p-4">
    <h2 className="font-semibold">{words('What goes on the buttons')}</h2>
    <p className="text-sm text-muted-foreground">{words('Choose up to eight actions. The small widget shows the first four.')}</p>
    {loaded && <>
      <ul>{chosen.map((id, at) => <li key={id} draggable onDragStart={() => setDragged(id)} onDragEnd={() => setDragged(null)} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (dragged) move(dragged, at); setDragged(null); }} className="flex items-center gap-1 py-1">
        <span className="min-w-0 flex-1">{name(id)}</span>
        <Button variant="outline" className="min-h-11" disabled={busy || at === 0} aria-label={words('Move {name} up', { name: name(id) })} onClick={() => move(id, at - 1)}>{words('Up')}</Button>
        <Button variant="outline" className="min-h-11" disabled={busy || at === chosen.length - 1} aria-label={words('Move {name} down', { name: name(id) })} onClick={() => move(id, at + 1)}>{words('Down')}</Button>
        <Button variant="ghost" className="min-h-11" disabled={busy} aria-label={words('Remove {name}', { name: name(id) })} onClick={() => setChosen(old => old.filter(one => one !== id))}>×</Button>
      </li>)}</ul>
      <div className="flex flex-wrap gap-2">{available.filter(a => !chosen.includes(a.id)).map(a => <Button key={a.id} variant="outline" className="min-h-11" disabled={busy || chosen.length >= CAPACITY} aria-label={words('Choose {name}', { name: a.title })} onClick={() => setChosen(old => [...old, a.id])}>+ {a.title}</Button>)}</div>
      {[['Small widget preview', chosen.slice(0, SMALL)], ['Wide widget preview', chosen]] .map(([label, ids]) => <div key={label as string} className="rounded-lg border border-border p-3"><h3 className="text-sm font-medium">{words(label as string)}</h3><p>{(ids as string[]).map(name).join(' · ') || words('No actions chosen')}</p></div>)}
      <Button className="min-h-11" disabled={busy} onClick={() => void save()}>{words('Save button choices')}</Button>
    </>}
    {message && <p role="status">{words(message)}</p>}
  </section>;
}
