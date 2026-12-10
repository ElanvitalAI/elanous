// ELS-LINUX-PANE-TOKEN-PROOF-3 — The pane scene exercises Linux token proof
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';
import { exerciseLinuxPaneTokenProof, simSocketDir } from './els-claude-op-pane-proof.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELS-LINUX-PANE-TOKEN-PROOF-3',
    title: 'The pane scene exercises Linux token proof',
    async run(ctx) {
      const socketDir = simSocketDir(ctx.universeRoot, `lxpt3-s${ctx.seed}`);
      try {
        const result = await exerciseLinuxPaneTokenProof({
          universeRoot: ctx.universeRoot,
          socketDir: socketDir.dir,
          seed: ctx.seed,
          paneTitle: `p-sim-lx3-${ctx.seed}`,
        });
        ctx.recorder.event('els.linux-pane-token-proof-3', result.actual);
        ctx.recorder.event(SIMKIT_METRIC_EVENT, {
          tasks: 3,
          completed: 3,
          hints: 0,
          calls: 4,
          timeMs: 60,
        });
        return result.ok
          ? { ok: true }
          : {
              ok: false,
              reason: result.reason ?? 'linux-pane-token-proof-mismatch',
              diff: `expected=${JSON.stringify(result.expected)} actual=${JSON.stringify(result.actual)}`,
            };
      } finally {
        socketDir.close();
      }
    },
  },
];
