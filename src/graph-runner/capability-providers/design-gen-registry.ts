import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import timing from '../../../graphs/policies/genjob-design.yaml';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import type { VoiceLlm } from '../../loop-agent/role-llm.js';
import { BrainUnavailableError } from '../../design/board-from-prompt.js';
import { createDesignBoardDevice } from '../genjob-design-device.js';
import { SubmitRefused, type GenPorts } from '../gen-job.js';
import type { DesignGenPorts } from '../genjob-design-provider.js';
import { createDefaultMarketDataRegistry } from './market-data/registry.js';
import { registerDesignGenJob } from './genjob-design.js';
import { registerVideoGenJob, seatVideoProvider } from './genjob-video.js';
import type { GenProvider } from '../gen-job.js';

/** Resolve a stored design result without accepting paths from the reference. */
export function readDesignMedia(root: string, mediaRef: string): { bytes: Uint8Array; mime: string } {
  const match = /^design-media:([a-f0-9-]{36})$/.exec(mediaRef);
  if (!match) throw new Error('Invalid design media reference');
  const folder = join(root, 'design-generation', 'media');
  const meta = JSON.parse(readFileSync(join(folder, `${match[1]}.json`), 'utf8')) as { mime: string };
  return { bytes: readFileSync(join(folder, `${match[1]}.data`)), mime: meta.mime };
}

/** Runtime defaults are policy, not an additional graph execution path. */
type DesignBrain = VoiceLlm & { auth?: 'oauth' | 'apikey' | 'local' | 'none' };

/** Resolve and pin the role's selected provider so the voice ladder cannot fall back to a paid key. */
async function resolveDesignBrain(): Promise<DesignBrain | null> {
  const { loadCopilotPolicy } = await import('../../copilot/goal.js');
  const { roleLlm, liveRoleLlmDeps } = await import('../../loop-agent/role-llm.js');
  const { getUserConfig } = await import('../../user-config.js');
  const { llmConfigFor } = await import('../../llm/provider-credentials.js');
  const { decideProviderForConfig } = await import('../../llm.js');
  const policy = loadCopilotPolicy();
  const deps = liveRoleLlmDeps();
  const selected = deps.resolve(policy.clarify.llmRole);
  if (!selected) return null;
  const provider = deps.provider(selected.provider, selected.model);
  if (!provider || typeof provider !== 'object' || !('name' in provider)) return null;
  const { isClaudeAcpVoiceProvider } = await import('../../loop-agent/voice-claude-acp.js');
  if (isClaudeAcpVoiceProvider(provider)) {
    const { detectProviders } = await import('../../llm/provider-detect.js');
    const { confirmedSubscriptionRef } = await import('../../llm/acp-llm/backends.js');
    const rows = await detectProviders();
    if (!rows.some(row => row.agent?.cli === 'claude' && confirmedSubscriptionRef(row.agent))) return null;
  } else {
    const cfg = getUserConfig();
    const decision = decideProviderForConfig({ ...cfg, llm: llmConfigFor(cfg.llm, selected.provider, selected.model) } as typeof cfg, selected.model);
    if (decision.auth !== 'oauth' || provider.name !== decision.provider || String(provider.name).startsWith('acp:')) return null;
  }
  const brain = roleLlm(policy.clarify.llmRole, { maxTokens: policy.clarify.maxTokens, site: 'design-board', timeoutMs: policy.clarify.timeoutMs }, {
    ...deps, resolve: () => selected, provider: () => provider, fallbacks: () => [],
  });
  return brain ? { ...brain, auth: 'oauth' } : null;
}

export function createGuardedDesignDevice(options: { root: string; projectRoot?: string; brain?: () => Promise<DesignBrain | null> }): DesignGenPorts {
  const { root } = options;
  const device = createDesignBoardDevice({ root, projectRoot: options.projectRoot, ask: async () => { throw new Error('Brain not selected'); } });
  return {
    ...device,
    async submit(input) {
      let brain: DesignBrain | null;
      try { brain = await (options.brain ?? resolveDesignBrain)(); } catch { brain = null; }
      if (!brain || brain.auth !== 'oauth') throw new SubmitRefused('DESIGN_NEEDS_SUBSCRIPTION: Connect a subscription brain to generate designs.');
      const selected = brain;
      return createDesignBoardDevice({ root, projectRoot: options.projectRoot, cost: { usd: 0, credits: null, payer: 'subscription' },
        ask: async (system, user) => { try { return (await selected.complete(system, user)).text; } catch { throw new BrainUnavailableError(); } } }).submit(input);
    },
  };
}

export function createDesignGenRegistry(options: { root?: string; device?: DesignGenPorts; ports?: GenPorts; videoProvider?: GenProvider; brain?: () => Promise<DesignBrain | null> } = {}) {
  const root = options.root ?? effectiveInstanceRoot();
  const dir = join(root, 'design-generation');
  const fileFor = (key: string) => join(dir, 'ledger', `${createHash('sha256').update(key).digest('hex')}.json`);
  const ports: GenPorts = options.ports ?? {
    now: Date.now,
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), // wait-reason: pause between two looks at the running design job; pollMs, bounded by timeoutMs
    async store(bytes, mime) {
      const id = randomUUID();
      const folder = join(dir, 'media');
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(join(folder, `${id}.data`), bytes, { flag: 'wx', mode: 0o600 });
      writeFileSync(join(folder, `${id}.json`), JSON.stringify({ mime }), { flag: 'wx', mode: 0o600 });
      return { mediaRef: `design-media:${id}` };
    },
    ledger: {
      load(key) { const file = fileFor(key); return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; },
      save(key, row) {
        const file = fileFor(key);
        mkdirSync(join(dir, 'ledger'), { recursive: true, mode: 0o700 });
        const temp = `${file}.${randomUUID()}.tmp`;
        writeFileSync(temp, JSON.stringify(row), { mode: 0o600 });
        renameSync(temp, file);
      },
      clear(key) { const file = fileFor(key); if (existsSync(file)) unlinkSync(file); },
    },
    log(row) { mkdirSync(dir, { recursive: true, mode: 0o700 }); appendFileSync(join(dir, 'cost.jsonl'), `${JSON.stringify(row)}\n`, { mode: 0o600 }); },
  };
  const guardedDevice = options.device ?? createGuardedDesignDevice({ root, brain: options.brain });
  const design = registerDesignGenJob(createDefaultMarketDataRegistry(), guardedDevice, ports, timing);
  return registerVideoGenJob(design, options.videoProvider ?? seatVideoProvider(root), ports, timing);
}
