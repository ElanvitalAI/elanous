import { arch, freemem } from 'node:os';
import { debug } from '../debug/log.js';
import { getProviderForConfig, streamLLM } from '../llm.js';
import { getUserConfig } from '../user-config.js';
import { probeDocker } from '../llm/local-manager/docker-probe.js';
import { probeLmstudio } from '../llm/local-manager/lmstudio-probe.js';
import { probeMlx } from '../llm/local-manager/mlx-probe.js';
import { listNodes } from '../llm/local-manager/node-registry.js';
import { probeOllama } from '../llm/local-manager/ollama-probe.js';
import type { LlmInventory, LlmModel, LlmNode, LlmRuntime } from '../llm/local-manager/types.js';

export interface DoctorLocalLlm {
  nodes: { kind: 'ollama' | 'lmstudio' | 'mlx' | 'docker'; baseUrl: string; reachable: boolean; models: string[] }[];
  timedOut: boolean;
  /** Inventory lookup failed; absence of servers was not established. */
  failed?: boolean;
  /** Models with a known file size within currently available memory. This is not a recommendation. */
  localFitCandidates?: { id: string; runtime: LlmRuntime; sizeBytes: number }[];
  chip?: string;
  recommendations?: { id: string; runtime: LlmRuntime; wordsPerSecond: number }[];
}

const kinds = ['ollama', 'lmstudio', 'mlx', 'docker'] as const;
type Kind = (typeof kinds)[number];

const baseUrlFields: Record<Kind, 'ollamaBaseUrl' | 'lmstudioBaseUrl' | 'mlxBaseUrl' | 'dockerBaseUrl'> = {
  ollama: 'ollamaBaseUrl', lmstudio: 'lmstudioBaseUrl', mlx: 'mlxBaseUrl', docker: 'dockerBaseUrl',
};

type Probe = (node: { id: string; isLocal: boolean }, deps: { timeoutMs?: number }) => Promise<{ reachable: boolean; models: readonly LlmModel[]; warnings: readonly string[] }>;

/** Doctor shows only this machine, so it probes only the local node — the full inventory also probes every remote
 *  fleet node over ssh and took ~7 s cold, past the 3 s cap («시간 초과» with LM Studio running · 10-01). */
export async function localInventory(deps: {
  nodes?: () => readonly LlmNode[];
  probes?: Record<'lmstudio' | 'ollama' | 'mlx' | 'docker', Probe>;
  now?: () => number;
} = {}): Promise<LlmInventory> {
  const probes = deps.probes ?? { lmstudio: probeLmstudio, ollama: probeOllama, mlx: probeMlx, docker: probeDocker } as Record<'lmstudio' | 'ollama' | 'mlx' | 'docker', Probe>;
  const read = deps.nodes ?? listNodes;
  const nodes: LlmNode[] = [];
  const models: LlmModel[] = [];
  const warnings: string[] = [];
  for (const node of read().filter((n) => n.isLocal)) {
    const seed = { id: node.id, isLocal: true };
    const order = ['lmstudio', 'ollama', 'mlx', 'docker'] as const;
    const results = await Promise.all(order.map((kind) => probes[kind](seed, { timeoutMs: 2500 })));
    const runtimes: LlmRuntime[] = order.filter((_, i) => results[i]!.reachable);
    for (const [i, r] of results.entries()) { models.push(...r.models); for (const w of r.warnings) warnings.push(`${node.id}:${order[i]}:${w}`); }
    // Probes record base URLs in the registry on success — read the node back for them.
    const fresh = read().find((n) => n.id === node.id) ?? node;
    nodes.push({ ...fresh, reachable: runtimes.length > 0, runtimes });
  }
  return { nodes, models, at: (deps.now ?? Date.now)(), cached: false, warnings };
}

export async function probeDoctorLocalLlm(inventory: () => Promise<LlmInventory> = () => localInventory(), timeoutMs = 3000, hardware: () => { chip: string; availableBytes: number; platform?: string } = () => ({ chip: arch(), availableBytes: freemem(), platform: process.platform })): Promise<DoctorLocalLlm> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let result: DoctorLocalLlm;
  try {
    const snapshot = await Promise.race([
      Promise.resolve().then(inventory),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
    // `at === 0` is the empty/unobserved inventory sentinel used by callers that
    // only need the stable node report. Do not claim hardware-derived facts for it.
    const machine = snapshot === null || snapshot.at <= 0 ? undefined : hardware();
    result = snapshot === null
      ? { nodes: [], timedOut: true }
      : {
        nodes: snapshot.nodes.filter((node) => node.isLocal).flatMap((node) => kinds.flatMap((kind) => {
          const baseUrl = node[baseUrlFields[kind]];
          if (!node.runtimes.includes(kind) && !baseUrl) return [];
          return [{
            kind,
            baseUrl: baseUrl ?? '',
            reachable: node.reachable === true && node.runtimes.includes(kind),
            models: snapshot.models.filter((model) => model.nodeId === node.id && model.runtime === kind).map((model) => model.id),
          }];
        })),
        timedOut: false,
        ...(machine ? {
          chip: machine.chip,
          localFitCandidates: snapshot.models.filter((model) =>
            snapshot.nodes.some((node) => node.id === model.nodeId && node.isLocal && node.reachable && node.runtimes.includes(model.runtime)) &&
            typeof model.sizeBytes === 'number' && Number.isFinite(model.sizeBytes) && model.sizeBytes > 0 &&
            Number.isFinite(machine.availableBytes) && machine.availableBytes > 0 && model.sizeBytes <= machine.availableBytes &&
            (model.runtime !== 'mlx' && model.format !== 'mlx' || (machine.chip === 'arm64' && machine.platform === 'darwin'))
          ).map((model) => ({ id: model.id, runtime: model.runtime, sizeBytes: model.sizeBytes! })),
        } : {}),
      };
  } catch {
    result = { nodes: [], timedOut: false, failed: true };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  debug.log('doctor.local-llm', 'probed', {
    nodes: result.nodes.length,
    reachable: result.nodes.filter((node) => node.reachable).length,
    models: result.nodes.reduce((total, node) => total + node.models.length, 0),
    timedOut: result.timedOut,
  });
  return result;
}

/** Benchmarks only a local runtime, serially. Successful inference is the fit check, not the file size estimate. */
export async function recommendDoctorLocalLlm(result: DoctorLocalLlm, deps: {
  chat?: (baseUrl: string, model: string) => Promise<string>;
  now?: () => number;
} = {}): Promise<DoctorLocalLlm> {
  if (!result.localFitCandidates?.length) return result;
  const now = deps.now ?? (() => performance.now());
  const chat = deps.chat ?? (async (baseUrl: string, model: string) => {
    const config = getUserConfig();
    const provider = getProviderForConfig({ ...config, llm: { ...config.llm, provider: 'local', model, baseUrl } }, model);
    if (provider.name !== 'local') throw new Error('local provider unavailable');
    return streamLLM([{ role: 'user', content: 'In a few sentences, describe a peaceful landscape.' }], () => {}, {
      provider, model, maxTokens: 128, temperature: 0, signal: AbortSignal.timeout(30000), usageSite: 'doctor-local-benchmark',
    });
  });
  const recommendations: NonNullable<DoctorLocalLlm['recommendations']> = [];
  for (const candidate of result.localFitCandidates ?? []) {
    const node = result.nodes.find((n) => n.kind === candidate.runtime && n.reachable && n.models.includes(candidate.id));
    if (!node || !isLocalEndpoint(node.baseUrl) || candidate.id.startsWith('local-llm:') || candidate.id.startsWith('local:')) continue;
    try {
      const start = now();
      const text = await chat(node.baseUrl, candidate.id);
      const elapsed = now() - start;
      const words = typeof text === 'string' ? text.trim().split(/\s+/u).filter(Boolean).length : 0;
      if (words > 0 && Number.isFinite(elapsed) && elapsed > 0) {
        recommendations.push({ id: candidate.id, runtime: candidate.runtime, wordsPerSecond: words * 1000 / elapsed });
      }
    } catch { /* An unsuccessful inference is not a recommendation. */ }
  }
  return { ...result, recommendations };
}

function isLocalEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !url.username && !url.password;
  } catch { return false; }
}

export function formatDoctorLocalLlm(result: DoctorLocalLlm): string[] {
  if (result.timedOut) return ['Local LLM:', '  시간 초과'];
  if (result.failed) return ['Local LLM:', '  로컬 LLM 인벤토리를 조회하지 못했다'];
  if (result.nodes.length === 0) return ['Local LLM:', '  로컬 LLM 서버를 찾지 못했다 — Ollama(:11434) · LM Studio(:1234) 를 띄우면 여기 보인다'];
  return [
    'Local LLM:',
    ...result.nodes.map((node) => `  ${node.kind} · ${node.baseUrl} · ${node.reachable ? '닿음' : '안 닿음'} · 모델 ${node.models.length}개${node.models.length ? ` · ${node.models.slice(0, 5).join(', ')}` : ''}`),
    ...(result.recommendations ?? []).map((model) => `  Recommended: ${model.id} (${model.runtime}) · ${model.wordsPerSecond.toFixed(1)} words/s measured here`),
  ];
}
