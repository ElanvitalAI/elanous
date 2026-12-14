// SIM-WORLD supervisors · HOT-FILE-SPLIT-REGISTRY-6EDB87
// C1: registry.ts no longer owns the kind vocabulary or run-spec checks (those modules exist and registry delegates).
// E1: a synthetic plugin registration on the live registerNodeKind still accepts a valid kind and rejects
//     core-kind, duplicate, and bad-name the same way main did.
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { hasNodeKind, listNodeKinds, registerNodeKind } from '../../../graph-kinds/registry.js';
import type { SimWorldScenario } from '../types.js';

const fixture = parse(readFileSync(new URL('../../worlds/packs/supervisors/HOT-FILE-SPLIT-REGISTRY-6EDB87.yaml', import.meta.url), 'utf8')).fixture as {
  harnessCore: number;
  workflowCore: number;
  plugin: string;
  kind: string;
  bash: string;
  badKind: string;
  duplicateReason: string;
  coreReason: string;
  badNameReason: string;
};

const CELL = 'HOT-FILE-SPLIT-REGISTRY-6EDB87';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Split graph-kind registry keeps registration results',
  async run(ctx) {
    const registry = readFileSync(new URL('../../../graph-kinds/registry.ts', import.meta.url), 'utf8');
    const modules = ['core-kinds.ts', 'run-spec.ts', 'node-kind-types.ts'];
    for (const name of modules) {
      if (!registry.includes(`./${name.replace(/\.ts$/, '.js')}`)) {
        return { ok: false, diff: `registry.ts does not import ./${name.replace(/\.ts$/, '.js')}` };
      }
    }
    if (registry.includes('function isNodeKindRun') || registry.includes('export const HARNESS_CORE_KINDS')) {
      return { ok: false, diff: 'vocabulary or run-spec still lives in registry.ts' };
    }
    const harnessCore = listNodeKinds('harness').filter((entry) => entry.core);
    const workflowCore = listNodeKinds('workflow').filter((entry) => entry.core);
    if (harnessCore.length !== fixture.harnessCore || workflowCore.length !== fixture.workflowCore) {
      return { ok: false, diff: `core counts ${harnessCore.length}/${workflowCore.length}` };
    }
    if (!hasNodeKind('harness', 'decision') || !hasNodeKind('workflow', 'knowledge') || hasNodeKind('workflow', 'hitl')) {
      return { ok: false, diff: 'core kind presence drifted' };
    }
    const kind = `${fixture.kind}-${ctx.seed}`;
    const entry = {
      graph: 'workflow' as const,
      kind,
      plugin: fixture.plugin,
      description: CELL,
      core: false,
      run: { bash: fixture.bash },
    };
    const accepted = registerNodeKind(entry);
    if (!accepted.ok) return { ok: false, diff: `expected accept ${JSON.stringify(accepted)}` };
    const duplicate = registerNodeKind(entry);
    if (duplicate.ok || duplicate.reason !== fixture.duplicateReason) return { ok: false, diff: `duplicate ${JSON.stringify(duplicate)}` };
    const core = registerNodeKind({ graph: 'harness', kind: fixture.badKind, description: CELL, core: true, run: { bash: fixture.bash } });
    if (core.ok || core.reason !== fixture.coreReason) return { ok: false, diff: `core ${JSON.stringify(core)}` };
    const badName = registerNodeKind({ ...entry, kind: 'other:x' });
    if (badName.ok || badName.reason !== fixture.badNameReason) return { ok: false, diff: `bad-name ${JSON.stringify(badName)}` };
    const listed = listNodeKinds('workflow').find((row) => row.kind === kind);
    const run = listed?.run;
    if (!run || !('bash' in run) || run.bash !== fixture.bash) return { ok: false, diff: 'registered run body missing' };
    ctx.recorder.event('registry-split', { kind, harnessCore: harnessCore.length, workflowCore: workflowCore.length });
    return { ok: true };
  },
}];
