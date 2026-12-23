import { mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { buildLiveTick, runCeoTick, verifyTick } from '../../../kit/op-mandate/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const nowMs = Date.parse('2026-12-18T06:00:00Z');
const graphPath = resolve(import.meta.dir, '../../../../graphs/triggers/op-ceo-tick.yaml');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-47944-2',
  title: 'op-ceo-tick executes run -> verify -> done/failed through the real graph recipe runner',
  async run(ctx) {
    for (const mode of ['ok', 'spent'] as const) {
      const root = mkdtempSync(join(ctx.universeRoot, `${mode}-`));
      mkdirSync(join(root, 'loop-agents'), { recursive: true });
      let elapsed = 0;
      const live = await buildLiveTick({
        root, hqRoot: root, nowMs, clock: () => elapsed, loadPerCpu: () => 0.1, readbackMs: 100,
        spawn() { return { status: null, stdout: '', stderr: '' }; },
        ps() { return null; },
        start() { return { pid: 42, exited: Promise.resolve(0), unref() {}, tail: () => '' }; },
      });
      if (mode === 'spent') elapsed = 148_001;
      const state = await runGraph(graphPath, {
        quiet: true,
        deps: {
          root,
          runBash: async (command) => {
            if (command.includes(' verify')) {
              const judge = verifyTick(root, live.mandate, nowMs + elapsed, 15);
              return { stdout: JSON.stringify(judge), stderr: '', exitCode: 0 };
            }
            const row = await runCeoTick({ ...live, root, nowMs, version: '0.4.19' });
            return { stdout: JSON.stringify({ outcome: 'ok', result: row }), stderr: '', exitCode: 0 };
          },
        },
      });
      const wantStatus = mode === 'ok' ? 'done' : 'failed';
      const wantPath = ['run', 'verify', wantStatus];
      const ranNodes = state.nodes.filter(n => n.executed).map(n => n.nodeId);
      ctx.recorder.event('corefix-47944-2', { mode, status: state.status, path: state.path, ranNodes });
      if (state.status !== wantStatus) {
        return simWorldFailure(`${mode}: expected graph status ${wantStatus}, got ${state.status}`);
      }
      if (JSON.stringify(state.path) !== JSON.stringify(wantPath)) {
        return simWorldFailure(`${mode}: expected trace ${JSON.stringify(wantPath)}, got ${JSON.stringify(state.path)}`);
      }
      if (ranNodes[0] !== 'run' || ranNodes[1] !== 'verify') {
        return simWorldFailure(`${mode}: expected executed nodes [run, verify], got ${JSON.stringify(ranNodes)}`);
      }
    }
    return { ok: true };
  },
}];
