import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import type { CreativeAction, CreativeStatus } from './widget-contract.js';
import type { CreativePreview } from './preview-source.js';

export interface CreativeCall {
  tool: string;
  args: Record<string, unknown>;
}

export interface CreativeProvider {
  mode?: 'thumbnail';
  preview?: CreativePreview;
  start: CreativeCall;
  quote: CreativeCall & { estimate: string; balance: string };
  poll: CreativeCall;
  cancel?: CreativeCall;
  job: { id: string; status: string; queue?: string; progress?: string; credits?: string };
  media: { items: string; id: string; url: string; type: string };
  actions?: Partial<Record<CreativeAction, CreativeCall>>;
  /** Translate provider status values into the shared lifecycle. */
  statuses?: Record<string, Exclude<CreativeStatus, 'approval' | 'timeout'>>;
  /** HTTPS origins trusted for provider result assets. */
  mediaHosts?: string[];
  topUpUrl?: string;
}

export interface CreativePolicy {
  approvalCredits: number;
  pollMs: number;
  timeoutMs: number;
  requestTimeoutMs: number;
  jobDirectory: string;
  assetDirectory: string;
  providers: Record<string, CreativeProvider>;
}

export function loadCreativePolicy(): CreativePolicy {
  const policy = parse(readFileSync(resolve(import.meta.dir, '../../graphs/policies/creative-widgets.yaml'), 'utf8')) as CreativePolicy;
  for (const value of [policy.approvalCredits, policy.pollMs, policy.timeoutMs, policy.requestTimeoutMs]) {
    if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid creative widget policy limit');
  }
  for (const path of [policy.jobDirectory, policy.assetDirectory]) {
    if (!/^[\w-]+$/.test(path)) throw new Error('Invalid creative widget directory');
  }
  return policy;
}

export function creativeField(root: unknown, path: string | undefined): unknown {
  if (path === '$') return root;
  if (!path?.startsWith('$.')) return undefined;
  return path.slice(2).split('.').reduce<unknown>((value, key) =>
    value && typeof value === 'object' && Object.hasOwn(value, key)
      ? (value as Record<string, unknown>)[key]
      : undefined, root);
}

export function creativeArguments(template: unknown, scope: Record<string, unknown>): unknown {
  if (typeof template === 'string' && (template === '$' || template.startsWith('$.'))) return creativeField(scope, template);
  if (Array.isArray(template)) return template.map((item) => creativeArguments(item, scope));
  if (!template || typeof template !== 'object') return template;
  return Object.fromEntries(Object.entries(template).flatMap(([key, value]) => {
    const resolved = creativeArguments(value, scope);
    return resolved === undefined ? [] : [[key, resolved]];
  }));
}
