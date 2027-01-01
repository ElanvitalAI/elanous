'use client';

import { useState, type FormEvent } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import { saveOwnCall } from '@/lib/quick-client';
import { useWords } from '@/lib/screen-words';

type ValueRow = { name: string; value: string; blank: boolean };

export function OwnCall({ client, onSaved, onCancel }: { client: DaemonClient; onSaved: () => void; onCancel: () => void }) {
  const w = useWords();
  const [title, setTitle] = useState('');
  const [address, setAddress] = useState('');
  const [method, setMethod] = useState<'POST' | 'PUT' | 'PATCH'>('POST');
  const [rows, setRows] = useState<ValueRow[]>([{ name: '', value: '', blank: false }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const change = (i: number, patch: Partial<ValueRow>) => setRows((all) => all.map((row, at) => at === i ? { ...row, ...patch } : row));
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError(false);
    try {
      const names = rows.map((row) => row.name.trim());
      if (names.some((name) => !name) || new Set(names).size !== names.length) throw new Error('invalid');
      await saveOwnCall(client, { title, address, method, values: Object.fromEntries(rows.filter((row) => !row.blank).map((row) => [row.name.trim(), row.value])), blanks: rows.filter((row) => row.blank).map((row) => row.name.trim()) });
      setAddress(''); onSaved();
    } catch { setError(true); } finally { setBusy(false); }
  };
  return <form onSubmit={(event) => void submit(event)} className="space-y-4 rounded-lg border border-app-border bg-app-bg p-4">
    <h3 className="text-base font-semibold">{w('New service call')}</h3>
    <label className="block space-y-1"><span>{w('Action name')}</span><input className="block w-full" required value={title} onChange={(e) => setTitle(e.target.value)} /></label>
    <label className="block space-y-1"><span>{w('HTTPS address')}</span><input className="block w-full" type="password" autoComplete="off" required value={address} onChange={(e) => setAddress(e.target.value)} /></label>
    <p className="text-app-secondary">{w('The address is kept in your vault and hidden here.')}</p>
    <label className="block space-y-1"><span>{w('Method')}</span><select className="block w-full" value={method} onChange={(e) => setMethod(e.target.value as typeof method)}><option>POST</option><option>PUT</option><option>PATCH</option></select></label>
    <fieldset className="space-y-3"><legend>{w('Values to send')}</legend>{rows.map((row, i) => <div key={i} className="space-y-2 border-t border-app-border pt-3">
      <label className="block space-y-1"><span>{w('Value name')}</span><input className="block w-full" required value={row.name} onChange={(e) => change(i, { name: e.target.value })} /></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={row.blank} onChange={(e) => change(i, { blank: e.target.checked })} />{w('Ask for this value each time')}</label>
      {!row.blank && <label className="block space-y-1"><span>{w('Fixed value')}</span><input className="block w-full" value={row.value} onChange={(e) => change(i, { value: e.target.value })} /></label>}
      <button type="button" className="text-app-secondary" onClick={() => setRows((all) => all.filter((_, at) => at !== i))}>{w('Remove value')}</button>
    </div>)}</fieldset>
    <button type="button" onClick={() => setRows((all) => [...all, { name: '', value: '', blank: false }])}>{w('Add a value')}</button>
    {error && <p role="alert" className="text-app-danger">{w('Could not save. Check the address and values, then try again.')}</p>}
    <div className="flex gap-2"><button type="submit" disabled={busy} className="bg-primary px-3 text-on-primary">{w('Save service call')}</button><button type="button" onClick={onCancel}>{w('Cancel service call')}</button></div>
  </form>;
}
