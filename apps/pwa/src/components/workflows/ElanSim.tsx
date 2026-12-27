'use client';
import { useEffect, useState } from 'react';

/** What this tab shows of a simulation receipt. The full type lives in src/ux-sim/elan-sim/run.ts; importing it here made the web build
 *  check the whole server with the web screen's rules, and the build of main failed (12-26). */
interface ElanSimReceipt {
  verdict: string;
  ticks: { tick: number; kpi: { name: string; value: number | null }; judgement: string; actions: { row: string; line: string }[] }[];
  expect: { expect: { kind: string }; pass: boolean; why: string }[];
}

type Client = { fetchJson<T>(path: string, init?: RequestInit): Promise<T> };
export function ElanSim({ agent, client }: { agent: string; client: Client }) {
  const [scenes, setScenes] = useState<string[]>([]);
  const [selected, setSelected] = useState('');
  const [receipt, setReceipt] = useState<ElanSimReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const path = `/v1/desktop/elan-sim?agent=${encodeURIComponent(agent)}`;
  useEffect(() => {
    let active = true;
    setReceipt(null); setError(''); setScenes([]); setSelected('');
    void client.fetchJson<{ scenes: string[] }>(path).then(result => {
      if (active) { setScenes(result.scenes); setSelected(result.scenes[0] ?? ''); }
    }, () => { if (active) setError('Could not load scenes.'); });
    return () => { active = false; };
  }, [client, path]);
  async function run() {
    setBusy(true); setError(''); setReceipt(null);
    try {
      const result = await client.fetchJson<{ receipt: ElanSimReceipt }>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scene: selected }) });
      setReceipt(result.receipt);
    } catch { setError('Simulation failed.'); } finally { setBusy(false); }
  }
  return <div data-el="elan.sim.panel">
    <label>Scene <select data-el="elan.sim.scene" value={selected} onChange={e => { setSelected(e.target.value); setReceipt(null); }}>{scenes.map(scene => <option key={scene}>{scene}</option>)}</select></label>
    <button data-el="elan.sim.run" type="button" disabled={!selected || busy} onClick={() => void run()}>{busy ? 'Running…' : 'Try it'}</button>
    {error && <p role="alert">{error}</p>}
    {!receipt && !error && <p data-el="elan.sim.empty">Try it to see a simulation receipt.</p>}
    {receipt && <div data-el="elan.sim.receipt"><p>{receipt.verdict}</p>
      <ol>{receipt.ticks.map(tick => <li data-el="elan.sim.tick" key={tick.tick}>Tick {tick.tick} · {tick.kpi.name}: {tick.kpi.value ?? 'unknown'} · {tick.judgement}<ul>{tick.actions.map((action, i) => <li key={i}>{action.row}: {action.line}</li>)}</ul></li>)}</ol>
      <table data-el="elan.sim.expect"><tbody>{receipt.expect.map((row, i) => <tr key={i}><td>{row.expect.kind}</td><td>{row.pass ? 'Pass' : 'Fail'}</td><td>{row.why}</td></tr>)}</tbody></table>
    </div>}
  </div>;
}
