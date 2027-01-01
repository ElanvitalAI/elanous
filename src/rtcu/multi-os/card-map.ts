import type { OutputCardStatus } from '../output-card-types.js';

export interface PlaceRow {
  place: 'mac' | 'guest';
  name: string;
  did: string;
  status: 'done' | 'failed' | 'needs-human' | 'stopped' | 'no-answer' | 'running' | 'left-out';
  source?: string;
  detail?: string;
}

/** Preserve caller order so a redraw tells the same story. */
export function cardMap(run: string, rows: readonly PlaceRow[]): { run: string; status: OutputCardStatus; result: string; lines: string[] } {
  const lines = rows.map(row => `${row.place === 'mac' ? 'This Mac' : row.name}: ${row.did} — ${row.status.replaceAll('-', ' ')}${row.detail ? ` (${row.detail})` : ''}${row.source ? ` (source: ${row.source})` : ''}`);
  const status: OutputCardStatus = rows.length > 0 && rows.every(row => row.status === 'done')
    ? 'done' : rows.some(row => row.status === 'failed') ? 'failed' : 'needs-human';
  return { run, status, result: lines.join('\n'), lines };
}

/** Send all requests concurrently; silence and rejection are not acknowledgements. */
export async function stopAll(_run: string, stops: readonly (() => Promise<void>)[]): Promise<{ stopped: number; unsure: number }> {
  const results = await Promise.all(stops.map(stop => new Promise<boolean>(resolve => {
    // One second for a stop to be acknowledged; after it the card says «unsure».
    const timer = setTimeout(() => resolve(false), 1000);
    Promise.resolve().then(stop).then(() => { clearTimeout(timer); resolve(true); }, () => { clearTimeout(timer); resolve(false); });
  })));
  const stopped = results.filter(Boolean).length;
  return { stopped, unsure: results.length - stopped };
}
