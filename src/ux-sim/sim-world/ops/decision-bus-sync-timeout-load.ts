import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt, type GitRun } from '../../../git-fs/smart-run.js';
import { decisionBusSync } from '../../../loops/trigger-nodes.js';
import { readBus } from '../../../op-context-bus/bus.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DECISION-BUS-SYNC-TIMEOUT-LOAD',
  title: 'Two loaded DSP refill windows sync within 90 seconds',
  async run(ctx) {
    const stateRoot = ctx.universeRoot;
    const repo = join(stateRoot, 'mshq');
    mkdirSync(repo);
    const git = gitAt(repo);
    if (git(['init', '-q', '-b', 'main']).status !== 0) throw new Error('Cannot initialize mirror');
    const graph = readGraphFile(new URL('../../../../graphs/triggers/decision-bus.yaml', import.meta.url).pathname);
    const nodeInput = { ...graph.nodes.find((n: { node_id: string }) => n.node_id === graph.entry_node).input, ref: 'main' };
    const windows = [];
    for (const window of [1, 2]) {
      const now = new Date(window === 1 ? '2026-12-18T01:00:00Z' : '2026-12-18T01:10:00Z');
      // Prose churn must not repost unchanged rows. Add one refill decision at each tip.
      let input = '';
      for (let i = 1; i <= 100; i++) {
        const doc = `# Revision ${window}.${i}\n## 변경 이력\n`
          + (window === 2 || i === 100 ? '- DSP supply-refill A\n' : '')
          + (window === 2 && i === 100 ? '- DSP supply-refill B\n' : '');
        input += `commit refs/heads/main\ncommitter Sim <sim@example.invalid> ${now.getTime() / 1000 - 100 + i} +0000\ndata 4\nedit\n`
          + (window === 2 && i === 1 ? 'from refs/heads/main^0\n' : '')
          + `M 100644 inline docs/conductor/DSP.md\ndata ${Buffer.byteLength(doc)}\n${doc}\n\n`;
      }
      const imported = git(['fast-import', '--quiet'], { input });
      if (imported.status !== 0) throw new Error(imported.stderr);
      // Model overloaded mshq with 250 ms scheduling delay per synchronous Git launch.
      let launches = 0;
      const loaded: GitRun = (args, opts) => { launches++; return git(args, opts); };
      const start = performance.now();
      const report = await decisionBusSync({
        input: { stage: 'live', window: now.toISOString(), vars: { stateRoot, seatState: join(stateRoot, 'seat-state') } },
        nodeInput,
      }, { now, git: loaded });
      const elapsedMs = Math.ceil(performance.now() - start) + launches * 250;
      ctx.recorder.event('simkit.metric', { window, launches, elapsedMs });
      const bus = readBus(stateRoot, 'HQ');
      windows.push([report.outcome, elapsedMs < 90_000, report.docs, report.deferred,
        bus.map(item => item.body.match(/DSP supply-refill [AB]/u)?.[0])]);
    }
    const expected = [
      ['ok', true, { commits: 100, rows: 1, posted: 1, duplicate: 0, failed: 0, skipped: 0 }, 0, ['DSP supply-refill A']],
      ['ok', true, { commits: 200, rows: 2, posted: 1, duplicate: 1, failed: 0, skipped: 0 }, 0, ['DSP supply-refill A', 'DSP supply-refill B']],
    ];
    return JSON.stringify(windows) === JSON.stringify(expected) ? { ok: true }
      : { ok: false, diff: `Expected ${JSON.stringify(expected)}, received ${JSON.stringify(windows)}` };
  },
}];
