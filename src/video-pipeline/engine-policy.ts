import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import type { Impl } from './capabilities.js';

type Engine = Impl & { capability: string; shot: string; license: string; licenseUrl: string; costUsd: number };
type EnginePolicy = { engines: Engine[]; deny: { aliases: string[]; reason: string }[] };
const normalize = (id: string) => id.toLowerCase().replace(/[^a-z0-9]/g, '');

function loadPolicy(): EnginePolicy {
  const raw = parse(readFileSync(new URL('../../graphs/policies/motion-oss-engines.yaml', import.meta.url), 'utf8'));
  if (raw?.version !== 1 || !Array.isArray(raw.engines) || !Array.isArray(raw.deny) || !raw.deny.length) {
    throw new Error('Invalid motion engine policy');
  }
  const engines = raw.engines.map((e: Engine) => {
    if (![e.id, e.capability, e.shot, e.license, e.licenseUrl, e.probe?.value].every(v => typeof v === 'string' && v.length)
      || !['cmd', 'skill'].includes(e.probe.kind) || !Number.isFinite(e.costUsd)) {
      throw new Error('Invalid motion engine registration');
    }
    // This rung cannot authorize spending, even if policy cost is accidentally raised.
    return { ...e, tier: 'free' as const, costUsd: Math.max(0, Math.min(0, e.costUsd)) };
  });
  for (const d of raw.deny) {
    if (!Array.isArray(d.aliases) || !d.aliases.length || !d.aliases.every((v: unknown) => typeof v === 'string' && normalize(v))
      || typeof d.reason !== 'string' || !d.reason.trim()) throw new Error('Invalid motion license denial');
  }
  return { engines, deny: raw.deny };
}
const policy = loadPolicy();

export function engineLicenseRefusal(id: string): string | undefined {
  return policy.deny.find(d => d.aliases.some(alias => normalize(alias) === normalize(id)))?.reason;
}

export function ossEnginesFor(capability: string): Impl[] {
  return policy.engines.filter(e => e.capability === capability && !engineLicenseRefusal(e.id));
}

/** Selection only. Availability is observed by the existing planner, never inferred from a license. */
export function chooseShotEngine(input: { shot: string; engine?: string; contentRights: string },
  available: (engine: Impl) => boolean) {
  const refuse = (reason: string) => ({ status: 'needs-human' as const, reason });
  const denied = input.engine && engineLicenseRefusal(input.engine);
  if (denied) return refuse(denied);
  if (!['owned', 'consenting'].includes(input.contentRights)) return refuse('Only owned or explicitly consenting content is permitted.');
  const engine = policy.engines.find(e => e.shot === input.shot && (!input.engine || normalize(e.id) === normalize(input.engine)));
  if (!engine) return refuse('No approved OSS engine matches this shot and engine request.');
  const reason = engineLicenseRefusal(engine.id);
  if (reason) return refuse(reason);
  if (!available(engine)) return refuse(`Install and verify ${engine.id} before rendering; no paid fallback was selected.`);
  return { status: 'selected' as const, engine: engine.id, tier: engine.tier,
    provenance: { engine: engine.id, license: engine.license, licenseUrl: engine.licenseUrl, costUsd: engine.costUsd } };
}
