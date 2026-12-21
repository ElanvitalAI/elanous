'use client';

import { useState } from 'react';
import { useDaemon } from '@/components/providers/DaemonProvider';
import { ReleaseRunsView } from './ReleaseRunsView';

/** Keep the static-exported route blank until /v1/me confirms operator access. */
export function OperatorReleaseRoute({ operator }: { operator: boolean }): React.ReactNode {
  return operator ? <><OperatingValues /><ReleaseRunsView /></> : null;
}

function OperatingValues() {
  const { client } = useDaemon();
  const [rows, setRows] = useState<Array<{ key: string; effective: unknown; source: string }>>([]);
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [why, setWhy] = useState('');
  const [message, setMessage] = useState('');
  async function send(method = 'GET') {
    const path = '/v1/ops/values';
    try {
      if (method !== 'GET') {
        const response = await client.fetchResponse(path, { method, headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key, value, by: 'DIRECTOR', why }) });
        const result = await response.json();
        if (!response.ok) { setMessage(result.error); return; }
        setMessage(result.warning ?? `Saved revision ${result.rev}`);
        setValue(''); setWhy('');
      }
      const data = await client.fetchJson<{ rows: typeof rows }>(path);
      setRows(data.rows.filter(r => r.source !== 'deferred'));
    } catch { setMessage('Nexus unavailable. Refresh before retrying.'); }
  }
  const row = rows.find(r => r.key === key);
  return <details onToggle={e => { if (e.currentTarget.open) void send(); }}>
    <summary>Operating values</summary>
    <button onClick={() => void send()}>Refresh</button>
    <input aria-label="Operating key" list="ops-keys" placeholder="Choose or enter a key" value={key}
      onChange={e => { setKey(e.target.value); setValue(''); setWhy(''); setMessage(''); }} />
    <datalist id="ops-keys">{rows.map(r => <option key={r.key} value={r.key} />)}</datalist>
    {row && <p>{JSON.stringify(row.effective)} · {row.source}</p>}
    <input aria-label="New value" placeholder="New value" value={value} onChange={e => setValue(e.target.value)} />
    <input aria-label="Reason" placeholder="Reason or CEO «quote»" value={why} onChange={e => setWhy(e.target.value)} />
    <button disabled={!key || !value || !why} onClick={() => void send('PUT')}>Set</button>
    <button disabled={!key || !why} onClick={() => void send('DELETE')}>Restore default</button>
    <p role="status">{message}</p>
  </details>;
}
