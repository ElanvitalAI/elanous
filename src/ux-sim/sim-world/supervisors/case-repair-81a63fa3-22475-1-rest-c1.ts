import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { measureWindows, runnerJournal, runnerPolicy } from '../../../land-graph/win-receipt-runner.js';
import { seedRunnerRepo } from '../land/win-receipt-auto-runner-repo.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CASE-REPAIR-81A63FA3-22475-1-REST-C1',
  title: 'Batch Windows plans share Git preparation',
  async run(ctx) {
    ctx.readProduct('src/land-graph/win-receipt-runner.ts');
    ctx.readProduct('src/land-graph/win-plan-file.ts');
    const root = ctx.universeRoot;
    const { repo, head } = seedRunnerRepo(root);
    const trace = join(root, 'git-trace.json');
    const original = process.env.GIT_TRACE2_EVENT;
    let clock = Date.parse('2026-12-23T00:00:00Z');
    const options = { root, repo, now: () => clock, store: { inspect: () => 'missing' }, hosts: () => [] } as unknown as Parameters<typeof measureWindows>[0];
    const item = (number: number, file: string) => ({ key: `pr:${number}`, topic: 'windows', number, head, title: '', labels: [], files: [file], state: 'MERGED', draft: false, base: '', author: '' });
    const items = [item(1, 'README.md'), item(2, 'LICENSE'), item(3, 'NOTICE')];
    const starts = () => readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(row => row.event === 'start').map(row => row.argv.slice(1));
    try {
      process.env.GIT_TRACE2_EVENT = trace;
      const first = await measureWindows(options, items);
      const initial = starts();
      clock += runnerPolicy().backoff_sec * 1000;
      const second = await measureWindows(options, items);
      const after = starts();
      const rows = readFileSync(runnerJournal(root), 'utf8').trim().split('\n').map(line => JSON.parse(line)).map(row => [row.pr, row.attempt, row.reason]);
      ctx.recorder.event('batch', { first, second, initial, after, rows });
      if (initial.some(args => args[0] === 'ls-tree') || !initial.some(args => args[0] === 'cat-file') || after.length !== initial.length) return simWorldFailure(JSON.stringify({ initial, after }), 'batch-git');
      if (JSON.stringify([first, second, rows]) !== JSON.stringify([{}, {}, [[1, 1, 'no-tests'], [2, 1, 'no-tests'], [3, 1, 'no-tests'], [1, 2, 'no-tests'], [2, 2, 'no-tests'], [3, 2, 'no-tests']]])) return simWorldFailure(JSON.stringify({ first, second, rows }), 'receipts');
      return { ok: true };
    } finally {
      if (original === undefined) delete process.env.GIT_TRACE2_EVENT; else process.env.GIT_TRACE2_EVENT = original;
    }
  },
}];
