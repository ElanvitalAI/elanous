import { join } from 'node:path';
import type { inspectCodexRotation } from '../../../oauth/codex-account-store.js';
import { podSelfImplementSpawn, type Kubectl } from '../../../task-orchestrator/surfaces/self-implement-pod.js';
import { DEFAULT_BUDGET_GATE, getUserConfig, runWithUserConfigSnapshot } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

type PodJob = {
  spec: { template: { spec: { containers: Array<{ env: Array<{ name: string; value?: string }> }> } } };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POD-PLANNING-QUOTA',
  title: 'Pod planning falls back at the weekly quota ceiling or a stricter provider cap',
  async run(ctx) {
    const account = 'sim-planning-account';
    const planningModel = 'codex-sim-planning';
    const childModel = 'openrouter/sim/child';
    const token = 'synthetic-token';
    const config = getUserConfig(join(ctx.universeRoot, 'config.json'));
    const cases = [
      { id: 'below-weekly-cap', cap: 100, used: 79.9, allowed: true },
      { id: 'at-weekly-cap', cap: 100, used: 80, allowed: false },
      { id: 'below-provider-cap', cap: 65, used: 64.9, allowed: true },
      { id: 'at-provider-cap', cap: 65, used: 65, allowed: false },
    ];

    for (const { id, cap, used, allowed } of cases) {
      let job: PodJob | undefined;
      const kubectl: Kubectl = (args, input) => {
        if (args.includes('apply') && input) {
          const manifest = JSON.parse(input) as { kind: string } & PodJob;
          if (manifest.kind === 'Job') job = manifest;
        }
        if (args.some(arg => arg.startsWith('jsonpath={.metadata.uid} '))) {
          return { status: 1, stdout: '', stderr: 'NotFound' };
        }
        const stdout = args.includes('current-context') ? 'sim-context'
          : args.includes('get') && args.includes('job') ? 'Complete' : '';
        return { status: 0, stdout, stderr: '' };
      };
      const outcome = await runWithUserConfigSnapshot(config, () => podSelfImplementSpawn({
        account,
        provider: 'openrouter',
        childModel,
        env: { NODE_ENV: 'test', ELANOUS_POD_AUTHOR_ON_POD: '1', ELANOUS_PROMPT_ENHANCE_MODEL: planningModel },
        openrouterReviewer: 'off',
        readKeyCache: name => name === 'OPENROUTER_API_KEY' ? token : undefined,
        openrouterGhToken: () => token,
        credentials: () => ({
          elanousAuth: JSON.stringify({ version: 1, providers: { 'openai-codex': { tokens: { accessToken: token, refreshToken: '' } } } }),
          codexAuth: JSON.stringify({ tokens: { access_token: token, refresh_token: '' } }),
          ghToken: token,
        }),
        githubInstallation: () => null,
        budgetSnapshot: () => undefined,
        budgetInputDeps: {
          config: {
            ...config,
            harness: {
              ...config.harness,
              budgetGate: { ...DEFAULT_BUDGET_GATE, maxUsedPercent: { 'openai-codex': cap } },
            },
          },
          inspectCodex: () => ({
            candidates: [{ name: account, storeKey: `openai-codex:${account}`, home: join(ctx.universeRoot, account), usedPercent: used, reached: false }],
          }) as unknown as ReturnType<typeof inspectCodexRotation>,
          grokSnapshot: () => undefined,
        },
        kubectl,
        sleep: async () => {},
      })({ feature: 'Simulate pod planning quota', spaceId: id }).done);

      const env = job?.spec.template.spec.containers[0]?.env;
      const model = env?.find(entry => entry.name === 'ELANOUS_PROMPT_ENHANCE_MODEL')?.value;
      const reason = env?.find(entry => entry.name === 'ELANOUS_PROMPT_ENHANCE_MODEL_FALLBACK_REASON')?.value;
      ctx.recorder.event('pod-planning-quota:decision', { id, cap, used, model, reason, exitCode: outcome.exitCode });
      if (outcome.exitCode !== 0 || model !== (allowed ? planningModel : childModel) || reason !== (allowed ? undefined : 'quota-exhausted')) {
        return { ok: false, diff: `${id}: expected ${allowed ? 'planning model' : 'quota-exhausted fallback'}, got ${model} (${reason}), exit ${outcome.exitCode}: ${outcome.error?.message ?? ''}` };
      }
    }
    return { ok: true };
  },
}];
