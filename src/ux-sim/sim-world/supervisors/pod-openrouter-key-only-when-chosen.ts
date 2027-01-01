import { join } from 'node:path';
import { catalogRouteModelId } from '../../../kit/resource-facts/llm-catalog.js';
import { podSelfImplementSpawn, type Kubectl } from '../../../task-orchestrator/surfaces/self-implement-pod.js';
import { resolveRoleProviderChain } from '../../../self-dev/role-provider-chain.js';
import type { UserConfig } from '../../../user-config.js';
import type { SimWorldScenario } from '../types.js';

const key = 'fake-openrouter-key';
const model = `openrouter/${catalogRouteModelId('or-glm-flash')}`;
const config = () => ({ llm: { provider: 'openai-codex' } }) as UserConfig;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POD-OPENROUTER-KEY-ONLY-WHEN-CHOSEN',
  title: 'Only a Pod choosing OpenRouter receives its credential',
  brainPath: { door: 'scripted', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const failures: string[] = [];
    const launched: string[] = [];
    for (const choice of ['openrouter', 'codex', 'missing', 'grok', 'expired'] as const) {
      const applied: Array<Record<string, any>> = [];
      const kubectl: Kubectl = (args, input) => {
        if (args.includes('current-context')) return { status: 0, stdout: 'fake-context', stderr: '' };
        if (args.some(arg => arg.startsWith('jsonpath={.metadata.uid} '))) return { status: 1, stdout: '', stderr: 'NotFound' };
        if (args.includes('apply') && input) applied.push(JSON.parse(input));
        if (args.includes('pods')) return { status: 0, stdout: 'fake-pod Running\n', stderr: '' };
        if (args.includes('logs')) return { status: 0, stdout: choice === 'expired' ? '{"stage":"deadline","ok":false}\n' : '{"stage":"merged","ok":true}\n', stderr: '' };
        if (args.includes('get') && args.includes('job')) {
          if (choice === 'expired') return { status: 0, stdout: args.some(arg => arg.includes('.status.conditions[*].type')) ? 'Failed' : 'DeadlineExceeded\t\t\t\t', stderr: '' };
          return { status: 0, stdout: 'Complete', stderr: '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      };
      const expiresAt = Date.now() + (choice === 'expired' ? 601_000 : 600_000);
      const raw = JSON.stringify({ version: 1, providers: { 'openai-codex': { source: 'mirror', authMode: 'chatgpt', chatGPT: { accountId: 'fake-account' },
        tokens: { accessToken: 'fake-access', expiresAt, refreshToken: '', refresh_token: '' },
        lease: { leaseId: 'lease-fake', kind: 'oauth', provider: 'codex', owner: 'mshq', issuedAt: expiresAt - 600_000, expiresAt } } } });
      const transport = { issue: async () => { if (choice === 'missing') throw new Error('fake missing'); return { leaseId: 'lease-fake' }; },
        read: async () => { if (choice === 'expired') await new Promise(resolve => setTimeout(resolve, 2_000)); return raw; }, revoke: async () => {} };
      const result = await podSelfImplementSpawn({ kubectl, env: { NODE_ENV: 'test', ELANOUS_STATE_DIR: join(ctx.universeRoot, choice), ELANOUS_STATE_DIR_SOURCE: 'explicit', OPENROUTER_API_KEY: key },
        fallbackConfig: config, readKeyCache: () => undefined, openrouterGhToken: () => 'fake-gh',
        podLeaseTransport: transport, planningCodexQuota: () => ({ usable: true }), sleep: async () => {}, budgetSnapshot: () => undefined, deadlineSeconds: choice === 'expired' ? 600 : 60,
        ...(choice === 'openrouter' ? { provider: 'openrouter' as const, childModel: model } : {}),
        ...(choice === 'grok' ? { provider: 'grok' as const, grokCredentials: () => ({ grokApiKey: 'fake-grok', ghToken: 'fake-gh' }), grokApiKeyOptIn: true } : {}),
      })({ feature: 'synthetic launch', spaceId: `key-scene-${ctx.seed}-${choice}` }).done;
      const job = applied.find(row => row.kind === 'Job');
      const secret = applied.find(row => row.kind === 'Secret');
      const serialized = JSON.stringify({ job, secret });
      if (choice === 'missing') {
        if (result.error?.code !== 'codex-mirror-missing' || applied.length !== 0) failures.push('missing lease did not refuse before apply');
      } else if (choice === 'expired') {
        if (!job || !secret || result.error?.code !== 'codex-mirror-missing') failures.push('running lease expiry was not reported');
        if (serialized.includes('OPENROUTER_API_KEY') || serialized.includes(key)) failures.push('expired lease carried OpenRouter key');
      } else {
        if (result.exitCode !== 0 || !job || !secret) failures.push(`${choice} did not launch`);
        if (choice === 'openrouter') {
          if (secret?.stringData?.['env-OPENROUTER_API_KEY'] !== key || !JSON.stringify(job).includes('env-OPENROUTER_API_KEY')) failures.push('OpenRouter key reference missing');
          if (JSON.stringify(job).includes(key)) failures.push('key value in Job');
        } else if (serialized.includes('OPENROUTER_API_KEY') || serialized.includes(key)) failures.push(`${choice} carried OpenRouter key`);
      }
      launched.push(choice);
    }
    const chain = resolveRoleProviderChain('review', { substrate: 'pod', isAvailable: candidate => candidate.provider === 'openai-codex' });
    if (chain.candidates.some(candidate => candidate.provider === 'openrouter')) failures.push('keyless role chain includes OpenRouter');
    ctx.recorder.event('pod-openrouter-key.launches', { launched, failures });
    return failures.length ? { ok: false, reason: 'pod-openrouter-key-contract', diff: failures.join('; ') } : { ok: true };
  },
}];
