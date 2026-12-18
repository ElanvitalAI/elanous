import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { landGraph } from '../../../../scripts/land/tsc-radius.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const world = 'src/ux-sim/world.ts';
const eligible = ['src/ux-sim/rla-event-response-scorecard.ts', 'src/ux-sim/sim-world/kernel.ts'];
const absent = [
  'src/ux-sim/real-target-sandbox.ts', 'src/github/remote-call.ts', 'src/github/gh-governor.ts',
  'src/self-implement/app-api-budget.ts', 'src/loop-agent/v3/graph-body.ts', 'src/git-fs/git-cli.ts',
  'src/ux-sim/git-push-timeout-partial-outcome-remote-verify.ts',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAIN-CUT-UX-SIM-WORLD-1',
  title: 'Verify the DSP world radius baseline and incoming cut candidates',
  async run(ctx) {
    const report = readFileSync(join(root, 'scripts/land/chain-cut-ux-sim-world.md'), 'utf8')
      .split('## DSP supply-refill investigation (CHAIN-CUT-UX-SIM-WORLD-1')[1] ?? '';
    // Pin the historical observations separately from the live import check.
    for (const line of [
      '$ bun scripts/land/tsc-radius.ts graph\nTSC_GRAPH files=12257 edges=49786 buildMs=2138 closureMs=64 sccs=10156 largestScc=1882',
      '$ bun scripts/land/tsc-radius.ts graph --why src/ux-sim/world.ts\nTSC_GRAPH files=12257 edges=49786 buildMs=2803 closureMs=60 sccs=10156 largestScc=1882',
      'TSC_WHY src/ux-sim/world.ts closure=4549 inLargestScc=true fanIn=28 fanOut=50',
      'SimWorld type', 'sandboxedRunnerCommand and sandboxIsolationEvents',
    ]) {
      if (!report.includes(line)) return simWorldFailure('Missing baseline evidence', line);
    }

    // Use a disposable Git index with real sources. Keep an unrelated dynamic import as a control.
    const cwd = mkdtempSync(join(ctx.universeRoot, 'radius-'));
    const control = 'src/ux-sim/world-regression-suite.ts';
    for (const file of [world, ...eligible, ...absent, control, 'src/ux-sim/world-contract.ts']) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      copyFileSync(join(root, file), join(cwd, file));
    }
    execFileSync('git', ['init', '-q'], { cwd });
    execFileSync('git', ['add', 'src'], { cwd });
    const graph = landGraph(cwd, loadTscRadiusPolicy());
    const incoming = Array.from(graph.inn[graph.index.get(world)!]!, i => graph.files[i]);
    ctx.recorder.event('radius.incoming', { world, incoming });
    for (const file of [...eligible, ...absent, control]) {
      const status = file === control ? 'outside SCC' : eligible.includes(file) ? 'eligible' : 'absent — out of scope';
      if (!graph.index.has(file) || incoming.includes(file) !== !absent.includes(file)
        || !report.includes(`| ${file} | ${status} |`)) {
        return simWorldFailure('Incoming edge mismatch', `${file} → ${world} expected ${status}`);
      }
    }
    return { ok: true };
  },
}];
