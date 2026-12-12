import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { readMemory, recordReResolve, suggestReResolveEdges } from '../../../kit/immune/memory-ledger.js';
import { checkCoreEdgeProof } from '../../../kit/principles-lint/core-edge-proof.js';
import { lintStage } from '../../../kit/principles-lint/index.js';
import { loadFleetDecomposePolicy, parseCellText, sizeGoal } from '../../../worker/fleet-decompose.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RE-RESOLVE-MEMORY',
  title: 'Re-resolution findings inform the next authoring on the same path',
  async run(ctx) {
    const root = join(ctx.universeRoot, 're-resolve-memory');
    const old = getElanousConfigDirOverride();
    try {
      setElanousConfigDir(root, 'programmatic');
      const path = 'src/kit/elan-progenitor/browser-progenitor.ts';
      const findings = [
        { reason: 'hidden prerequisite', suggestion: 'prerequisite prepare needed' },
        { reason: 'new edge', suggestion: 'edge discovered' },
        { reason: 'core misjudged', suggestion: 'core needs revision' },
      ] as const;
      for (const finding of findings) recordReResolve({ ...finding, path, at: '2026-12-07T00:00:00Z' }, root);
      const expected = ['prerequisite prepare needed', 'edge discovered', 'core needs revision'];
      const stored = suggestReResolveEdges([path], readMemory(root));
      const goal = { subject: 'goal' as const, id: 'NEXT', evidenceTags: [], targetPaths: [path] };
      const suggested = checkCoreEdgeProof('goal', goal).suggestions ?? [];
      const unrelatedGoal = { ...goal, targetPaths: ['src/unrelated.ts'] };
      const unrelated = checkCoreEdgeProof('goal', unrelatedGoal).suggestions ?? [];
      const authoring = lintStage('goal', goal).findings.filter(row => row.level === 'warn').map(row => row.message);
      const unrelatedAuthoring = lintStage('goal', unrelatedGoal).findings.filter(row => row.level === 'warn').map(row => row.message);
      const policy = loadFleetDecomposePolicy();
      const size = (file: string) => sizeGoal({ goal: { id: 'NEXT', goal: 'goal', files: [file] }, parsed: parseCellText('goal', policy), files: [file], radiusFiles: 0, pastFailures: 0 }, policy);
      const sizeSuggestions = size(path).memory_suggestions ?? [];
      const otherSize = size('src/unrelated.ts').memory_suggestions ?? [];
      const ok = expected.every(value => stored.includes(value) && suggested.includes(value) && sizeSuggestions.includes(value)
        && authoring.some(message => message.includes(value)))
        && expected.every(value => !unrelated.includes(value) && !otherSize.includes(value)
          && unrelatedAuthoring.every(message => !message.includes(value)));
      const evidence = { stored, suggested, authoring, sizeSuggestions, unrelated, unrelatedAuthoring, otherSize };
      ctx.recorder.event('re-resolve-memory', evidence);
      return ok ? { ok: true } : { ok: false, reason: 're-resolve-memory', diff: JSON.stringify(evidence) };
    } finally {
      resetElanousConfigDir();
      if (old) setElanousConfigDir(old, 'programmatic');
    }
  },
}];
