import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { loadAuthoringPolicy } from '../../../kit/authoring-llm/index.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { seams } from '../../../self-implement/test-seams.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEST-UNIVERSE-REWORK-CREDENTIAL-FALLBACK',
  title: 'Rework dispatches a round after the authoring ACP fallback answers',
  async run({ universeRoot, recorder }) {
    const previous = getTestStateRoot();
    setTestStateRoot(universeRoot);
    try {
      const expected = loadAuthoringPolicy().fallback[0];
      if (!expected) return { ok: false, diff: 'Expected an ACP fallback in the authoring policy' };
      const acpCalls: { backend: string; model: string | undefined }[] = [];
      const rounds: number[] = [];
      const production = defaultSeams({
        llmReview: async (prompt) => {
          recorder.event('judge-credentials-unavailable', {});
          if (prompt.includes('현재 지적:')) {
            throw new Error('no-review-provider: role-chain-exhausted: judgement: primary(candidate)=codex-mirror-missing');
          }
          throw new Error('Codex credentials unavailable');
        },
        reworkAcp: {
          spec: async (backend) => {
            acpCalls.push({ backend, model: undefined });
            return { id: backend, label: backend, command: 'synthetic-acp', args: [], npmPackage: '', npmVersion: '' };
          },
          runTurn: async ({ model, prompt }) => {
            acpCalls[acpCalls.length - 1]!.model = model;
            recorder.event('acp-answered', { model });
            return { ok: true, text: prompt.includes('현재 지적:') ? 'BUDGET: EXTEND\nREASON: The gate failure is repairable.' : 'EXTEND', allowed: 0, denied: 0, durationMs: 1 };
          },
        },
      });
      const result = await runSelfImplement({
        feature: 'Recover from a failed gate',
        completion: 'worktree-only',
        maxReworkRounds: 1,
        reworkBudgetShadowStop: false,
        memory: false,
        seams: seams({
          gateResults: [false, true],
          preservationHasChanges: () => false,
          diagnose: production.diagnose,
          judgmentCallLLM: production.judgmentCallLLM,
          implement: async ({ roundContext }) => {
            const round = roundContext?.round ?? 0;
            rounds.push(round);
            recorder.event('implementation-dispatched', { round });
            return { ok: true, summary: 'Implemented' };
          },
        }),
      });
      const first = acpCalls[0];
      if (!result.ok || first?.backend !== expected.acpBackend || first.model !== expected.model || rounds.join(',') !== '0,1') {
        return { ok: false, reason: 'Expected the policy ACP fallback and round one dispatch', diff: JSON.stringify({ detail: result.detail, acpCalls, rounds }) };
      }
      return { ok: true };
    } finally {
      setTestStateRoot(previous ?? null);
    }
  },
}];
