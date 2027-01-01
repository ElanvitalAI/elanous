import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compactPolicyPath, compactResourceLedger, parseCompactPolicy } from '../../../resource-ledger/compact.js';
import { readResourceLedger } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49490',
  title: 'Compare the world fold across a beat-only sweep followed by departure',
  async run() {
    // TMPDIR can be under the protected ~/.elanous ops tree; use a separate test-only directory outside it.
    const dir = mkdtempSync('/tmp/corefix-49490-');
    try {
      const path = join(dir, 'resource-ledger', 'events.jsonl');
      mkdirSync(join(dir, 'resource-ledger'));
      const at = (hour: number) => `2026-12-01T0${hour}:00:00.000Z`;
      const actor = (id: string) => ({ event: 'world-actor', at: at(0), by: 'test', actor: { id, kind: 'process', mode: 'owner', registered: true, heartbeatSource: 'seen' } });
      const sweep = (hour: number, appeared: string[], gone: string[], beats: Record<string, string>) => ({ event: 'world-sweep', at: at(hour), by: 'test', scope: 'host:test', ok: true, appeared, gone, beats, counts: {} });
      const rows = [actor('A'), actor('B'), sweep(1, ['A', 'B'], [], {}), sweep(2, [], [], { B: at(2) }), sweep(3, [], ['A'], {}), sweep(4, [], [], { B: at(4) }), sweep(5, [], [], { B: at(5) })];
      writeFileSync(path, rows.map(row => JSON.stringify(row) + '\n').join(''));
      const now = new Date('2026-12-06T06:00:00.000Z');
      const before = foldWorld(readResourceLedger(path), now);
      const policy = parseCompactPolicy(readFileSync(compactPolicyPath(), 'utf8'));
      const report = compactResourceLedger(path, { ...policy, minBytes: 0 }, now);
      const remaining = readResourceLedger(path);
      const after = foldWorld(remaining, now);
      const diffs: string[] = [];
      const sweeps = remaining.flatMap(row => row.event === 'world-sweep' ? [row.at] : []);
      // The sweep right before a departure is the last one that saw the departed actor, so it stays.
      if (!sweeps.includes(at(2))) diffs.push('E1: expected the last sweep that saw A to stay, observed it removed');
      if (sweeps.includes(at(4))) diffs.push('E1: expected the superseded B-only sweep to be removed, observed it retained');
      if (report.outcome !== 'compacted') diffs.push(`U1: expected real compaction, observed ${report.outcome} (${report.why ?? 'no reason'})`);
      if (JSON.stringify(before) !== JSON.stringify(after)) diffs.push(`C1: expected fold ${JSON.stringify(before)}, observed ${JSON.stringify(after)}`);
      const a = after.actors.find(item => item.id === 'A');
      const oldA = before.actors.find(item => item.id === 'A');
      if (!a || !oldA || a.seenAt !== oldA.seenAt || a.heartbeatAt !== oldA.heartbeatAt) diffs.push(`E1: expected A observation ${JSON.stringify(oldA)}, observed ${JSON.stringify(a)}`);
      return diffs.length ? { ok: false, diff: diffs.join('\u2028') } : { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
