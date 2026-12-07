import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createGraphRunEventReader, graphRunEventLedgerPath } from '../../../graph-runner/graph-run-event-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'KIT-INCREMENTAL-TAIL-READER',
    title: 'Follow a JSONL ledger across interrupted writes, replacement, and truncation',
    async run(ctx) {
      const root = ctx.universeRoot;
      const path = graphRunEventLedgerPath(root, 'sample-graph', 'sample-run');
      const row = (sequence: number) => Buffer.from(JSON.stringify({
        sequence, eventId: `sample-${sequence}`, runId: 'sample-run', type: 'node-end', label: '한',
      }) + '\n');
      const second = row(2);
      const split = second.indexOf(Buffer.from('한')) + 1;
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, Buffer.concat([row(1), second.subarray(0, split)]));
      const drain = createGraphRunEventReader(path);
      const first = drain().events;
      const unchanged = drain();
      appendFileSync(path, second.subarray(split));
      const next = drain().events;
      writeFileSync(path + '.replacement', Buffer.concat([row(2), row(3)]));
      renameSync(path + '.replacement', path);
      const replacement = drain().events;
      writeFileSync(path, row(4));
      const truncated = drain().events;
      const sequences = [...first, ...next, ...replacement, ...truncated].map(event => event.sequence);
      const splitUtf8 = (next[0] as { label?: string } | undefined)?.label;
      ctx.recorder.event('incremental-tail.follow', { sequences, splitUtf8, unchangedBytes: unchanged.bytesRead });
      const ok = sequences.join(',') === '1,2,3,4' && unchanged.events.length === 0 && splitUtf8 === '한';
      return ok ? { ok: true } : { ok: false, diff: 'Expected each of sequences 1–4 once and an intact split UTF-8 label' };
    },
  },
];
