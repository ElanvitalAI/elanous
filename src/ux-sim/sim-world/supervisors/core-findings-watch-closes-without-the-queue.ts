// CORE-FINDINGS-WATCH-CLOSES-WITHOUT-THE-QUEUE — regression scene for WATCH-CLOSES-WHAT-HAS-PASSED core findings.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLOSURE_RULES, catchTick } from '../../../kit/director-catch/live.js';
import { collectDetectableWatchLines, findUncoveredWatchLines } from '../../../kit/director-catch/watch-coverage.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const MIN = 60_000;
const HEAD = 'a'.repeat(40);
type Heal = { episodes: Record<string, { line: string; status: string }> };

function watchPorts(start: number, m: number): Parameters<typeof catchTick>[2] {
  return {
    snapshot: { at: start + m * MIN, count: 4 },
    decisions: [],
    hosts: () => ['host-a', 'host-b'],
    git: args => ({ status: 0, stderr: '', stdout: args[0] === 'rev-parse' ? HEAD : '25' }),
    door: () => ({ rc: 0, out: '' }),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-WATCH-CLOSES-WITHOUT-THE-QUEUE',
    title: 'WATCH closes log-only incidents without queue file and checks closure rule coverage with shared data',
    async run({ universeRoot, recorder }) {
      const start = Date.UTC(2026, 11, 23, 1, 24);
      const iso = (m: number) => new Date(start + m * MIN).toISOString();

      // Case 1 (Finding 1): Create Batch requeue + Receipt regate spike with queue present, remove ONLY queue, remeasure later.
      const setupHouse = (name: string) => {
        const root = join(universeRoot, name);
        const log = join(root, 'land-graph/train.jsonl');
        const queue = join(root, 'land-graph/train/hq-lane.queue');
        mkdirSync(join(root, 'land-graph/train'), { recursive: true });
        writeFileSync(queue, '');
        writeJsonAtomic(join(root, 'land-rail/main-status.json'), { checkedAt: iso(0), head: HEAD, status: 'green' });
        appendJsonl(log, { at: iso(0), event: 'train.serve-done', cars: [11, 12, 13, 14], requeued: [11, 12, 13, 14] });
        for (let i = 0; i < 6; i++) {
          appendJsonl(log, { at: iso(0), event: 'train.receipt-regate', action: 'requested', pr: 21, head: HEAD, from: HEAD });
        }
        const statusOf = (m: number) => {
          catchTick(root, start + m * MIN, watchPorts(start, m));
          const seen = Object.values(readJson<Heal>(join(root, 'loop-agents/fed-auditor/catch/heal.json'))?.episodes ?? {});
          return ['Batch requeue', 'Receipt regate spike'].map(line =>
            seen.filter(e => e.line === line).map(e => e.status === 'closed' ? 'closed' : 'standing').join(),
          );
        };
        return { log, queue, statusOf };
      };

      const noQueue = setupHouse('no-queue');
      const opened = noQueue.statusOf(1);
      rmSync(noQueue.queue); // remove ONLY the queue file; train.jsonl remains readable
      const closedWithoutQueue = noQueue.statusOf(120);

      const noLog = setupHouse('no-log');
      const openedNoLog = noLog.statusOf(1);
      renameSync(noLog.log, noLog.log + '.gone');
      const stillOpenWithoutLog = noLog.statusOf(120);

      const c1Got = { opened, closedWithoutQueue, openedNoLog, stillOpenWithoutLog };
      const c1Want = {
        opened: ['standing', 'standing'],
        closedWithoutQueue: ['closed', 'closed'],
        openedNoLog: ['standing', 'standing'],
        stillOpenWithoutLog: ['standing', 'standing'],
      };
      recorder.event('c1-queue-missing-closure', c1Got);
      if (JSON.stringify(c1Got) !== JSON.stringify(c1Want)) {
        return simWorldFailure(
          'C1: log-only incidents must close when train.jsonl is readable even if queue file is missing',
          JSON.stringify({ got: c1Got, want: c1Want }),
        );
      }

      // Case 2 (Finding 2): Coverage check uses shared structured CLOSURE_RULES, includes nonliteral names,
      // and rejects unruled names despite unrelated h.line === '...' strings or dispatch hits.
      const catchDir = join(import.meta.dir, '../../../kit/director-catch');
      const liveSrc = readFileSync(join(catchDir, 'live.ts'), 'utf8');
      const axesSrc = readFileSync(join(catchDir, 'axes.ts'), 'utf8');
      const testSrc = readFileSync(join(catchDir, 'surgery.test.ts'), 'utf8');

      if (!testSrc.includes('CLOSURE_RULES') || testSrc.includes("src.includes(`h.line === '${line}'`)") || testSrc.includes("src.includes(`hit('${line}', 'dispatch'")) {
        return simWorldFailure(
          'C2: surgery.test.ts must use shared CLOSURE_RULES instead of string-include/dispatch heuristics',
          'surgery.test.ts still uses heuristic string matching or omits CLOSURE_RULES',
        );
      }

      const realSources = [{ name: 'live.ts', text: liveSrc }, { name: 'axes.ts', text: axesSrc }];
      const detectable = collectDetectableWatchLines(realSources);
      const realUncovered = findUncoveredWatchLines(realSources, CLOSURE_RULES);
      const syntheticUncovered = findUncoveredWatchLines([
        { name: 'live.ts', text: liveSrc + "\nif (false) { const f = (h: { line: string }) => h.line === 'Unruled dispatch fault'; hit('Unruled dispatch fault', 'dispatch', 'e'); }\n" },
        { name: 'axes.ts', text: axesSrc + "\nif (false) active.push('Unruled axis fault:ref');\n" },
      ], CLOSURE_RULES);

      const testRun = spawnSync(
        process.execPath,
        ['test', join(catchDir, 'surgery.test.ts'), '--test-name-pattern', 'every stop WATCH can name has a rule for when it is over'],
        { encoding: 'utf8' },
      );

      const c2Got = {
        hasNonliteralDispatch: detectable.includes('Stale cells awaiting dispatch'),
        hasNonliteralInventory: detectable.includes('PR inventory below target'),
        realUncovered,
        syntheticUncovered,
        testExit: testRun.status,
      };
      const c2Want = {
        hasNonliteralDispatch: true,
        hasNonliteralInventory: true,
        realUncovered: [],
        syntheticUncovered: ['Unruled dispatch fault', 'Unruled axis fault'],
        testExit: 0,
      };
      recorder.event('c2-coverage-shared-rules', c2Got);
      if (JSON.stringify(c2Got) !== JSON.stringify(c2Want)) {
        return simWorldFailure(
          'C2: coverage check must include nonliteral stops and reject unruled names despite string/dispatch hits',
          JSON.stringify({ got: c2Got, want: c2Want, stderr: testRun.stderr?.slice(0, 300) }),
        );
      }

      recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 4, costUsd: 0, timeMs: 0 });
      return { ok: true };
    },
  },
];
