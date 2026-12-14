// ELAN-SIM-TRACE-REPLAY — synthetic operational facts, real replay and federation detectors.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { replayElanTraceFile } from '../../elan-sim/trace-replay.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-TRACE-REPLAY',
  title: 'Redacted 24-hour mail and ledger replay finds ping-pong and silence',
  async run(ctx) {
    mkdirSync(ctx.universeRoot, { recursive: true });
    const file = join(ctx.universeRoot, 'redacted-trace.json');
    const end = '2026-12-12T12:00:00.000Z';
    const at = (minute: number) => new Date(Date.parse(end) - (60 - minute) * 60_000).toISOString();
    const mail = Array.from({ length: 6 }, (_, i) => ({ at: at(i + 1), from: i % 2 ? 'B' : 'A', to: i % 2 ? 'A' : 'B', verb: 'hold', subject: 'CELL-7' }));
    const ledger = [10, 11, 12].map(minute => ({ at: at(minute), owner: 'C', breached: true, actions: 0 }));
    const doc = { schema: 'elan-sim-trace@1', windowEnd: end, mail, ledger };
    writeFileSync(file, JSON.stringify(doc));
    const before = readFileSync(file, 'utf8');
    const first = replayElanTraceFile(file);
    const second = replayElanTraceFile(file);
    const actual = first.map(a => ({ alarm: a.alarm, actors: a.actors, subject: a.subject }));
    ctx.recorder.event('trace.replay', { alerts: actual, deterministic: JSON.stringify(first) === JSON.stringify(second) });
    const expected = [
      { alarm: 'pingpong', actors: ['A', 'B'], subject: 'CELL-7' },
      { alarm: 'silence', actors: ['C'], subject: 'kpi:C' },
    ];
    if (JSON.stringify(actual) !== JSON.stringify(expected) || JSON.stringify(first) !== JSON.stringify(second) || readFileSync(file, 'utf8') !== before) {
      return { ok: false, diff: JSON.stringify({ actual, unchanged: readFileSync(file, 'utf8') === before }), reason: 'Replay alerts, determinism, or read-only contract failed' };
    }
    writeFileSync(file, JSON.stringify({ ...doc, mail: [...mail, { ...mail[0], subject: 'api_key_private' }] }));
    let refused = false;
    try { replayElanTraceFile(file); } catch (error) { refused = String(error).includes('redacted identifier required'); }
    ctx.recorder.event('trace.secret-refused', { refused });
    if (!refused) return { ok: false, diff: 'secret-bearing trace accepted', reason: 'Unredacted trace must be refused' };
    return { ok: true };
  },
}];
