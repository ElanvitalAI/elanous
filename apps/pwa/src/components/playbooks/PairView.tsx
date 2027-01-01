'use client';

import { useEffect, useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import { createPlaybookPair, listPlaybookPairs, playbookShotPath, readPlaybookPair, readPlaybookRun, type PlaybookPair, type RunDetail, type RunRow, type StepRow } from '@/lib/playbooks-api';

type Client = Pick<DaemonClient, 'fetchResponse'>;

function Picture({ client, run, name, onOpen }: { client: Client; run: string; name: string | null; onOpen: () => void }) {
  const [state, setState] = useState<{ src?: string; error?: boolean }>({});
  useEffect(() => {
    let live = true, url: string | undefined;
    setState({});
    if (name) void client.fetchResponse(playbookShotPath(run, name)).then(async response => {
      if (!response.ok) throw new Error('picture unavailable');
      const blob = await response.blob();
      if (live) { url = URL.createObjectURL(blob); setState({ src: url }); }
    }).catch(() => { if (live) setState({ error: true }); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [client, run, name]);
  if (!name) return <p>Picture not recorded.</p>;
  if (state.error) return <p>Picture unavailable or cleaned up.</p>;
  if (!state.src) return <p>Loading picture…</p>;
  return <button type="button" onClick={onOpen} aria-label="Enlarge both pictures"><img src={state.src} alt={`Picture ${name}`} className="max-h-40 max-w-full object-contain" /></button>;
}

function Side({ client, label, detail, step, enlarge, onOpen }: { client: Client; label: string; detail: RunDetail; step?: StepRow; enlarge: boolean; onOpen: () => void }) {
  return <section className="min-w-0 break-words [overflow-wrap:anywhere]" aria-label={label}><h5 className="font-semibold">{label}</h5>
    {!step ? <p>Not measured: no step result recorded.</p> : step.state === 'not-measured' ? <p>Not measured: {step.says || 'Reason not recorded.'}</p> : <><p>{step.state} · {Number.isFinite(step.seconds) ? `${step.seconds.toFixed(1)}s` : 'Time not recorded'}</p><div className={enlarge ? '[&_img]:max-h-[70vh]' : ''}><Picture client={client} run={detail.run.id} name={step.shot} onOpen={onOpen} /></div></>}
  </section>;
}

export function PairView({ client, runs, playbook }: { client: Client; runs: RunRow[]; playbook: string }) {
  const [pairs, setPairs] = useState<PlaybookPair[]>([]), [selected, setSelected] = useState('');
  const [windows, setWindows] = useState(''), [mac, setMac] = useState('');
  const [detail, setDetail] = useState<{ windows: RunDetail; mac: RunDetail } | null>(null);
  const [only, setOnly] = useState(false), [large, setLarge] = useState<string | null>(null), [error, setError] = useState('');
  useEffect(() => { let live = true; setSelected(''); setDetail(null); void listPlaybookPairs(client).then(rows => { if (live) setPairs(rows.filter(row => row.playbook === playbook)); }).catch(() => { if (live) setError('Pairs could not be read.'); }); return () => { live = false; }; }, [client, playbook]);
  useEffect(() => { let live = true; setDetail(null); setLarge(null); if (selected) void readPlaybookPair(client, selected).then(async pair => { if (pair.playbook !== playbook) throw new Error('wrong playbook'); const [win, other] = await Promise.all([readPlaybookRun(client, pair.windows), readPlaybookRun(client, pair.mac)]); if (live) setDetail({ windows: win, mac: other }); }).catch(() => { if (live) setError('Pair could not be read.'); }); return () => { live = false; }; }, [client, selected, playbook]);
  const createPair = async () => { setError(''); try { const pair = await createPlaybookPair(client, windows, mac); setPairs(rows => rows.some(row => row.id === pair.id) ? rows : [...rows, pair]); setSelected(pair.id); } catch { setError('Choose Windows and Mac runs of this playbook.'); } };
  const ids = detail ? [...new Set([...detail.windows.steps.map(s => s.id), ...detail.mac.steps.map(s => s.id)])] : [];
  const rows = ids.map(id => { const win = detail!.windows.steps.find(s => s.id === id), other = detail!.mac.steps.find(s => s.id === id); return { id, win, mac: other, different: !win || !other || win.state !== other.state }; }).sort((a, b) => Number(b.different) - Number(a.different));
  return <section aria-label="Paired runs" className="mt-4 border-t pt-4"><h3 className="font-semibold">Windows and Mac</h3>
    <div className="flex flex-wrap gap-2"><label className="min-w-0 max-w-full">Windows run <select className="max-w-full" value={windows} onChange={e => setWindows(e.target.value)}><option value="">Choose run</option>{runs.map(run => <option key={run.id} value={run.id}>{run.machine} · {run.started_at}</option>)}</select></label><label className="min-w-0 max-w-full">Mac run <select className="max-w-full" value={mac} onChange={e => setMac(e.target.value)}><option value="">Choose run</option>{runs.map(run => <option key={run.id} value={run.id}>{run.machine} · {run.started_at}</option>)}</select></label><button type="button" onClick={() => void createPair()} disabled={!windows || !mac}>Save pair</button></div>
    <label className="block min-w-0 max-w-full">Pair <select className="max-w-full" aria-label="Pair" value={selected} onChange={e => { setError(''); setSelected(e.target.value); }}><option value="">Choose pair</option>{pairs.map(pair => <option key={pair.id} value={pair.id}>{pair.windows} / {pair.mac}</option>)}</select></label>
    {error && <p role="alert">{error}</p>}
    {detail && <><label className="block"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} /> Only differences</label><ol>{rows.filter(row => !only || row.different).map(row => <li key={row.id} data-pair-step={row.id} className="mt-3 min-w-0 border p-2"><h4 className="[overflow-wrap:anywhere]">{row.id}</h4><div className="grid grid-cols-2 gap-2"><Side client={client} label="Windows" detail={detail.windows} step={row.win} enlarge={large === row.id} onOpen={() => setLarge(large === row.id ? null : row.id)} /><Side client={client} label="Mac" detail={detail.mac} step={row.mac} enlarge={large === row.id} onOpen={() => setLarge(large === row.id ? null : row.id)} /></div></li>)}</ol></>}
  </section>;
}
