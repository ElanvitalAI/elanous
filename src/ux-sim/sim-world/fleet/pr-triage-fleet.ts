// One real count → run fire. The oracle names both the doors and the exact PRs they may touch.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { triageFleetStep, triageInputs } from '../../../cli/land-graph-cli.js';
import { livePrTriagePolicy, triageKpi } from '../../../kit/pr-aging/index.js';
import { parseFleetFacts } from '../../../kit/pr-aging/fleet-triage.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const expected = {
  queue: [1, 2, 3, 31, 32, 33], pregate: [4, 5, 6], 'hand-back': [7, 8, 9, 19, 22],
  'dup-close': [10, 11, 12], 'absorbed-close': [13, 14, 15], 'stale-close': [16, 17, 18],
  keep: [20, 21, 23, 24, 25, 26, 27, 28, 29, 30, 34, 35, 36, 37, 38, 39, 40],
};
const graph = resolve(import.meta.dir, '../../../../graphs/triggers/pr-triage.yaml');
const now = new Date('2026-12-15T00:00:00Z');
const head = (n: number) => n.toString(16).padStart(8, '0').padEnd(40, 'a');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-TRIAGE-FLEET', title: 'Two shards triage 40 open PRs and protect held heads',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = join(root, 'land-graph');
    mkdirSync(home, { recursive: true });
    const queue = join(home, 'hq-lane.queue');
    for (const suffix of ['.lk', '.lock']) writeFileSync(queue + suffix, '');
    writeFileSync(queue, '20|p0 queued\n21|queued\n23|queued\n');
    const prs: PrInfo[] = [];
    const times = new Map<string, number>();
    const git: string[] = [];
    const ledger: string[] = [];
    for (let n = 1; n <= 40; n++) {
      const file = n >= 31 && n <= 33 ? n - 21 : n === 34 ? 19 : n === 35 ? 22 : n;
      const cell = [4, 5, 6].includes(n) ? 'DISJOINT-FANOUT' : [19, 22, 34, 35].includes(n) ? 'OVERLAP-WORK' : '';
      prs.push({ number: n, head: head(n), base: 'main', state: 'OPEN', draft: n % 2 === 1,
        title: `Change ${n}`, body: cell ? `cell: ${cell}` : '', files: [n === 36 ? 'src/secret/store.ts' : `src/file-${file}.ts`],
        headRef: `fleet/change-${n}`, author: 'joosung80', labels: [27, 28, 29].includes(n) ? ['elanous:keep'] : [] });
      times.set(head(n), now.getTime() - (n >= 16 && n <= 30 && ![19, 22].includes(n) ? 240 : n >= 34 ? 60 : 2) * 3_600_000);
      if ([1, 2, 3, 31, 32, 33].includes(n)) {
        const dir = join(root, 'RES', 'evidence', 'PREGATE-GREEN', `${n}-${head(n).slice(0, 12)}-host-a`);
        mkdirSync(dir, { recursive: true });
        const receipt = JSON.stringify({ pr: n, head: head(n), host: 'host-a', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [] });
        for (const name of ['receipt.json', 'SUMMARY.json']) writeFileSync(join(dir, name), receipt);
      }
      if ([7, 8, 9, 24, 25, 26].includes(n)) ledger.push(JSON.stringify({ pr: n, head: head(n), mode: 'live',
        at: now.toISOString(), event: 'refused', cls: n < 10 ? 'merge-conflict' : 'security-finding', why: 'fixture' }));
      const absorbed = [1, 2, 3, 13, 14, 15, 20, 21, 23, 24, 25, 26, 27, 28, 29, 30, 36].includes(n);
      git.push(['F', n, head(n), head(0), 1, head(n >= 31 && n <= 33 ? n - 21 : n), 0, Number(absorbed), 0].join('\t'));
    }
    writeFileSync(join(home, 'ledger.jsonl'), ledger.join('\n') + '\n');
    const policy = livePrTriagePolicy()!;
    const calls: number[] = [], closed: number[] = [], readied: number[] = [], cards: number[] = [];
    const started = performance.now();
    const run = await runGraph(graph, { quiet: true, deps: { root, runBash: async (_, opts) => {
      const node = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8')).nodeId;
      const { inputs } = await triageInputs({ stateRoot: root, listPrs: async () => prs, headTimes: () => times },
        { seatRoot: root, cellOf: () => null, reviewMust: p => p.number === 30 ? 'security-4 held' : null });
      if (node === 'count') return { stdout: JSON.stringify({ outcome: triageKpi(inputs, policy, now.getTime()).breaches.length ? 'due' : 'idle' }), stderr: '', exitCode: 0 };
      await triageFleetStep({ stateRoot: root }, prs, inputs, policy, now, { force: true, enabled: true, started: Date.now() }, {
        ready(n) { readied.push(n); return { ok: true }; },
        alive: () => false,
        incidents(rows) { cards.push(...rows.map(r => r.pr)); return { opened: [], open: rows.length }; },
        notifySuperseded: () => ({ ok: true }),
        close(n, comment) { closed.push(n); return { ok: comment.includes('Reopen') }; },
      }, { queue, facts: parseFleetFacts(git.join('\n')), board: [], decide: req => {
        calls.push(Number(req.input.pr)); return { choice: 'hand-back', rationale: 'Overlap needs owner review', confidence: 1 };
      } });
      return { stdout: '{"outcome":"ok"}', stderr: '', exitCode: 0 };
    } } });
    const timeMs = performance.now() - started;
    if (run.path.join('/') !== 'count/run/done') return simWorldFailure(`Unexpected path ${run.path}: ${run.reason}`);
    const rows = readFileSync(join(home, 'pr-triage.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    ctx.recorder.event('pr-triage.actions', { rows, calls, closed });
    ctx.recorder.event('simkit.metric', { tasks: 40, completed: rows.length, calls: calls.length, timeMs });
    if (rows.length !== 40 || new Set(rows.map(r => r.pr)).size !== 40 || rows.some((r, i) => r.shard !== (i < 20 ? 0 : 1)))
      return simWorldFailure('Expected two 20-PR shards with unique ledger rows');
    for (const [cls, ids] of Object.entries(expected)) {
      const actual = rows.filter(r => r.cls === cls).map(r => r.pr);
      if (actual.join() !== ids.join()) return simWorldFailure(`${cls}: got ${actual}, expected ${ids}`);
    }
    const queued = readFileSync(queue, 'utf8').trim().split('\n').slice(3).map(line => Number(line.split('|')[0]));
    const submitted = liveDeskStore(root).list().filter(j => j.kind === 'pregate-light').map(j => Number(j.params.pr)).sort();
    if (readied.join() !== '1,3,31,33' || queued.join() !== '1,2,3,31,32,33' || submitted.join() !== '4,5,6' || cards.join() !== '7,8,9,19,22' ||
        closed.join() !== '10,11,12,13,14,15,16,17,18') return simWorldFailure(`Unexpected actions ${JSON.stringify({ queued, submitted, cards, closed })}`);
    if (rows.some(r => r.state !== ({ queue: 'queued', pregate: 'launched', 'hand-back': 'case', keep: 'kept' } as Record<string, string>)[r.cls] && !(r.cls.endsWith('-close') && r.state === 'closed')))
      return simWorldFailure('Ledger action mismatch');
    if (calls.sort((a,b) => a-b).join() !== '19,22' || timeMs >= 120_000) return simWorldFailure(`Calls ${calls}, elapsed ${timeMs}ms`);
    return { ok: true };
  },
}];
