import { probeLmstudio } from '../../llm/local-manager/lmstudio-probe.js';
import { pickLocalModel } from '../../llm/local-manager/pick-model.js';
import type { LlmModel, LlmProbeResult } from '../../llm/local-manager/types.js';
import type { PluginTaskContribution } from './task-types.js';

/** Probe only the computer running the studio; never enumerate or contact fleet hosts. */
export async function prepareLocalModel(task: PluginTaskContribution, probe = probeLmstudio): Promise<{ model: LlmModel; baseUrl: string }> {
  const requirements = task.localModel;
  if (!requirements) throw new Error('Local task needs a prompt and minimum context requirement before work can start');
  const localNode = { id: 'local', isLocal: true };
  const result: LlmProbeResult = await probe(localNode);
  if (!result.reachable || !result.baseUrl) throw new Error('No on-device LM Studio model is available; start LM Studio on this computer');
  const missing = (model: LlmModel): string[] => {
    const problems: string[] = [];
    const context = model.loadedContextWindow ?? model.contextWindow;
    if (!context || context < requirements.minContextTokens) problems.push(`context requires ${requirements.minContextTokens} tokens (available: ${context ?? 'unknown'})`);
    for (const capability of requirements.capabilities ?? []) if (!model.capabilities?.includes(capability)) problems.push(`missing capability: ${capability}`);
    return problems;
  };
  const localModels = result.models.filter(m => m.nodeId === localNode.id && m.runtime === 'lmstudio');
  const model = pickLocalModel({ nodes: [{ id: 'local', label: 'This computer', isLocal: true, reachable: true, runtimes: ['lmstudio'], lastProbedAt: result.probedAt }], models: localModels, at: result.probedAt, cached: false, warnings: result.warnings }, { predicate: m => missing(m).length === 0 });
  if (!model) {
    const reasons = localModels.map(m => `${m.label}: ${missing(m).join(', ') || 'not a chat model'}`);
    throw new Error(`No capable on-device model: ${reasons.join('; ') || 'no local chat models found'}`);
  }
  const url = new URL(result.baseUrl);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || url.username || url.password || url.search || url.hash)
    throw new Error('On-device model endpoint is not local');
  url.hostname = '127.0.0.1';
  return { model, baseUrl: url.href.replace(/\/$/, '') };
}
