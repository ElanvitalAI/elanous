import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runLandTrain, type RunLandTrainOptions } from '../../../land-graph/train/body.js';
import { livePaths, livePorts } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LEDGER-SLIM-REPLAY-EDGE',
  title: 'Repeated train state writes one row with seen count',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'ledger-slim-'));
    try {
      const paths = { ...livePaths(), stateRoot: root, ledgerFile: join(root, 'land-graph', 'train.jsonl') };
      const policy = parseLandTrainPolicy(readFileSync(resolve('graphs/policies/land-train.yaml'), 'utf8'));
      const ports = livePorts(policy, paths, () => {});
      const runGraph = (async (_path: unknown, options: any) => {
        const intake = options!.deps!.inProcessHandlers!['land-train-intake']!;
        for (let i = 0; i < 100; i++) await intake({} as never);
        return { status: 'done', path: [], runId: 'sim' };
      }) as unknown as RunLandTrainOptions['runGraph'];
      await runLandTrain([], ports, policy, { root, runGraph });
      const rows = readFileSync(join(root, 'land-graph', 'train.slim.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const legacy = readFileSync(paths.ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const headers = rows.filter(row => row.event === 'train.run-header');
      const states = rows.filter(row => row.event === 'train.intake');
      const ok = headers.length === 1 && headers[0].rev === ports.codeRevision!() && typeof headers[0].ledgerRun === 'string' &&
        states.length === 1 && states[0].seen === 100 && states[0].ledgerRun === headers[0].ledgerRun && legacy.length === 100 && legacy.every(row => row.event === 'train.intake');
      ctx.recorder.event('ledger.slim', { headers: headers.length, states: states.length, seen: states[0]?.seen, legacy: legacy.length });
      if (!ok) return { ok: false, reason: 'compact ledger mismatch', diff: JSON.stringify({ headers, states, legacy: legacy.length }) };
      const transitions = (async (_path: unknown, options: any) => {
        const handlers = options.deps.inProcessHandlers;
        await handlers['land-train-intake']();
        await handlers['land-train-intake']();
        await handlers['land-train-verify']();
        await handlers['land-train-intake']();
        return { status: 'done', path: [], runId: 'sim-2' };
      }) as unknown as RunLandTrainOptions['runGraph'];
      await runLandTrain([], ports, policy, { root, runGraph: transitions });
      const all = readFileSync(join(root, 'land-graph', 'train.slim.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const next = all.filter(row => row.event === 'train.run-header');
      const second = all.filter(row => row.ledgerRun === next[1]?.ledgerRun && row.event !== 'train.run-header');
      const separated = next.length === 2 && next[1].ledgerRun !== next[0].ledgerRun &&
        JSON.stringify(second.map(row => [row.event, row.seen])) === JSON.stringify([['train.intake', 2], ['train.done', 1], ['train.intake', 1]]);
      ctx.recorder.event('ledger.transitions', { headers: next.length, states: second.map(row => [row.event, row.seen]) });
      return separated ? { ok: true } : { ok: false, reason: 'run or state separation mismatch', diff: JSON.stringify({ next, second }) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
