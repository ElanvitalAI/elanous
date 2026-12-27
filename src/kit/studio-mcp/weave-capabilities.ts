import studio from '../../../graphs/policies/studio-mcp.yaml';
import shelf from '../../../graphs/policies/booth-studio-shelf.yaml';
import words from '../../../graphs/policies/booth-studio-strings/weave-run.yaml';
import weavePolicy from '../../../graphs/policies/booth-studio-weave-run.yaml';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityRegistry, type GraphContractId,
} from '../../graph-runner/capabilities.js';
import { isStudioRecord } from './app-bridge.js';
import type { StudioLocale } from './connect.js';
import { createStudioRegistry, type StudioContext } from './registry.js';
import { createSeatImageRunner } from './runner-image.js';
import { createSeatGen3dRunner } from './runner-seat.js';
import { studioContractId } from './weave-contract.js';

export type StudioContextFor = (signal: AbortSignal) => StudioContext;
export type StudioReply = { result: Record<string, unknown> } | { error: string };

export function studioSeatContext(cwd: string, seatsPath: string, locale: StudioLocale): StudioContextFor {
  return signal => {
    const options = { seatsPath, fetch: (url: string, init?: RequestInit) => fetch(url, { ...init, signal }) };
    return { cwd, locale, signal, runner: createSeatGen3dRunner(options), imageRunner: createSeatImageRunner(options) };
  };
}

export function studioWeaveRegistry(ctxFor: StudioContextFor, runSignal?: AbortSignal,
  observe?: (nodeId: string, reply: StudioReply) => void): GraphCapabilityRegistry {
  let registry = emptyGraphCapabilityRegistry();
  for (const command of createStudioRegistry().values()) {
    const id = studioContractId(command.id) as GraphContractId;
    registry = registerGraphCapabilityContract(registry, {
      id, input: command.input, output: command.output ?? { type: 'object' },
    });
    registry = registerGraphCapabilityProviderDeclaration(registry, {
      id: id.split('@')[0].replace('.', '-'), provides: [id], tier: studio.weave.provider_tier,
      async invoke({ input, nodeId, signal }) {
        const active = signal && runSignal ? AbortSignal.any([signal, runSignal])
          : signal ?? runSignal ?? new AbortController().signal;
        active.throwIfAborted();
        const args = Object.fromEntries(Object.entries(input ?? {}).filter(([key]) =>
          key !== 'context' && Object.hasOwn(command.input.properties, key)));
        const result = await command.run({ ...ctxFor(active), signal: active }, args);
        if ('code' in result || 'refused' in result) {
          const error = String(result.message ?? result.refused ?? result.code);
          observe?.(nodeId, { error });
          return { ok: false, outcome: 'fail', error, costUsd: 0 };
        }
        observe?.(nodeId, { result });
        return { ok: true, outcome: 'ok', result, costUsd: 0 };
      },
    });
  }
  const shelfId = 'studio.shelf-fallback@1' as GraphContractId;
  registry = registerGraphCapabilityContract(registry, {
    id: shelfId, input: { type: 'object', properties: { asset: { type: 'string' } }, required: ['asset'] },
    output: { type: 'object', properties: { asset: { type: 'string' }, message: { type: 'string' } }, required: ['asset', 'message'] },
  });
  registry = registerGraphCapabilityProviderDeclaration(registry, {
    id: 'studio-shelf-fallback', provides: [shelfId], tier: studio.weave.provider_tier,
    invoke({ input, nodeId, signal }) {
      signal?.throwIfAborted();
      const asset = isStudioRecord(input) ? input.asset : undefined;
      if (typeof asset !== 'string' || !shelf.items.some((item: { id: string }) => `shelf:${item.id}` === asset)) {
        const error = words.locales[ctxFor(signal ?? new AbortController().signal).locale ?? 'en']['weave-run.shelfInvalid'];
        observe?.(nodeId, { error });
        return { ok: false, outcome: 'fail', error, costUsd: weavePolicy.free_cost_usd };
      }
      const locale = ctxFor(signal ?? new AbortController().signal).locale ?? 'en';
      const result = { asset, message: words.locales[locale]['weave-run.shelf'] };
      observe?.(nodeId, { result });
      return { ok: true, outcome: 'ok', result, costUsd: weavePolicy.free_cost_usd };
    },
  });
  return registry;
}

// Keep daemon registrations run-local and leave the studio namespace exclusively to its commands.
export function appendWeaveProviders(registry: GraphCapabilityRegistry, extra: GraphCapabilityRegistry,
  observe: (nodeId: string, reply: StudioReply) => void): GraphCapabilityRegistry {
  const namespace = studio.weave.namespace + '.';
  for (const contract of Object.values(extra.contracts)) {
    if (!contract.id.startsWith(namespace)) registry = registerGraphCapabilityContract(registry, contract);
  }
  for (const provider of extra.providers) {
    const provides = provider.provides.filter(id => !id.startsWith(namespace));
    if (!provides.length || registry.providers.some(item => item.id === provider.id)) continue;
    registry = registerGraphCapabilityProviderDeclaration(registry, {
      ...provider, provides,
      async invoke(context) {
        const reply = await provider.invoke(context);
        if (reply.ok) {
          const result = reply.result;
          observe(context.nodeId, { result: isStudioRecord(result) ? result : { value: result } });
        }
        return reply;
      },
    });
  }
  return registry;
}
