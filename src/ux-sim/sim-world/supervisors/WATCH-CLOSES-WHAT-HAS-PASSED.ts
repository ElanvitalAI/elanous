// WATCH-CLOSES-WHAT-HAS-PASSED: two batch requeues of 12-23 10:24 were still «escalated» at 14:25 and got a new repair goal every 25 minutes,
// although their cars had long run on. WATCH had no rule for reading that stop again, so it could never be over. The real watch runs over a
// real train log; made by the scene: the log's rows, the clock and the answers of git.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000, HEAD = 'a'.repeat(40);
type Heal = { episodes: Record<string, { line: string; status: string }> };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WATCH-CLOSES-WHAT-HAS-PASSED',
  title: 'A batch requeue or a receipt spike that is no longer in the train log is closed; one whose log cannot be read stays open',
  async run({ universeRoot, recorder }) {
    const start = Date.UTC(2026, 11, 23, 1, 24), iso = (m: number) => new Date(start + m * MIN).toISOString();
    const house = (name: string) => {
      const root = join(universeRoot, name), log = join(root, 'land-graph/train.jsonl');
      mkdirSync(join(root, 'land-graph/train'), { recursive: true });
      writeFileSync(join(root, 'land-graph/train/hq-lane.queue'), '');
      writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: iso(0), head: HEAD, status: 'green' });
      appendJsonl(log, { at: iso(0), event: 'train.serve-done', cars: [11, 12, 13, 14], requeued: [11, 12, 13, 14] });
      for (const m of [0, 0, 0, 0, 0, 0]) appendJsonl(log, { at: iso(m), event: 'train.receipt-regate', action: 'requested', pr: 21, head: HEAD, from: HEAD });
      const watch = (m: number) => {
        catchTick(root, start + m * MIN, { snapshot: { at: start + m * MIN, count: 4 }, decisions: [], hosts: () => ['host-a', 'host-b'],
          git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? HEAD : '25' }), door: () => ({ rc: 0, out: '' }) });
        const seen = Object.values(readJson<Heal>(join(root, 'loop-agents/fed-auditor/catch/heal.json'))?.episodes ?? {});
        return ['Batch requeue', 'Receipt regate spike'].map(line => seen.filter(e => e.line === line).map(e => e.status === 'closed' ? 'closed' : 'standing').join());
      };
      return { log, watch };
    };
    const read = house('read'), lost = house('lost');
    const got = { seen: read.watch(1), later: read.watch(120), seenLost: lost.watch(1), unread: (renameSync(lost.log, lost.log + '.gone'), lost.watch(120)) };
    const both = (s: string) => [s, s], want = { seen: both('standing'), later: both('closed'), seenLost: both('standing'), unread: both('standing') };
    recorder.event('watch-closes-what-has-passed', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'A stop that is over stands, or an unread one was closed', diff: JSON.stringify({ got, want }) };
  },
}];
