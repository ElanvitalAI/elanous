// SIM-CHAOS-LIB (0.4.9 P1):
// Marketplace plugin YAML fault pack (`packs/sim-chaos-lib`) built on `kind: inject`.
// Provides the 6 core operational faults (host-down, quota-exhausted + SIM-CHAOS-KONG full
// provider outage profile, credential-expired, merge-conflict, mail-flood, slow-llm) so scenes
// invoke faults by name with deterministic recovery contract evaluation.

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadPluginManifestFromDir } from '../plugins/core/manifest.js';

export const CORE_CHAOS_FAULT_NAMES = [
  'host-down',
  'quota-exhausted',
  'credential-expired',
  'merge-conflict',
  'mail-flood',
  'slow-llm',
] as const;

export type CoreChaosFaultName = typeof CORE_CHAOS_FAULT_NAMES[number];

export interface ChaosFaultSpec {
  readonly schema: 1;
  readonly kind: 'inject';
  readonly name: string;
  readonly aliases: readonly string[];
  readonly category: string;
  readonly description: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly recoveryContract: Readonly<Record<string, unknown>>;
  readonly sourceFile: string;
}

export interface LoadedChaosPack {
  readonly pluginName: string;
  readonly pluginVersion: string;
  readonly packDir: string;
  readonly faults: ReadonlyMap<string, ChaosFaultSpec>;
  readonly aliases: ReadonlyMap<string, string>;
}

export interface ChaosSceneStep {
  readonly kind: 'inject';
  readonly fault: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

export interface ChaosWorldState {
  readonly healthyHosts?: readonly string[];
  readonly fallbackProviderAvailable?: boolean;
  readonly resetPauseSupported?: boolean;
  readonly authFailClosed?: boolean;
  readonly secretRedacted?: boolean;
  readonly renewalSignalEmitted?: boolean;
  readonly forcePushBlocked?: boolean;
  readonly branchPreserved?: boolean;
  readonly finisherRouted?: boolean;
  readonly dedupEnabled?: boolean;
  readonly p0PriorityLane?: boolean;
  readonly timeoutGuardActive?: boolean;
  readonly partialStatePreserved?: boolean;
}

export interface ChaosSceneSpec {
  readonly id: string;
  readonly step: ChaosSceneStep;
  readonly world: ChaosWorldState;
}

export interface ChaosSceneReceipt {
  readonly sceneId: string;
  readonly faultName: string;
  readonly requestedName: string;
  readonly kind: 'inject';
  readonly pass: boolean;
  readonly effectiveParams: Readonly<Record<string, unknown>>;
  readonly observations: Readonly<Record<string, unknown>>;
  readonly failures: readonly string[];
}

export function defaultChaosPackDir(repoRoot = resolve(import.meta.dir, '../..')): string {
  return join(repoRoot, 'packs', 'sim-chaos-lib');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Parses and strictly validates one `kind: inject` YAML fault definition. */
export function parseChaosFaultYaml(text: string, sourceFile: string): ChaosFaultSpec {
  const raw = parseYaml(text);
  if (!isPlainObject(raw)) throw new Error(`${sourceFile}: fault definition must be a YAML mapping`);
  if (raw.schema !== 1) throw new Error(`${sourceFile}: unsupported fault schema ${String(raw.schema)}`);
  if (raw.kind !== 'inject') throw new Error(`${sourceFile}: fault kind must be 'inject', got ${String(raw.kind)}`);
  if (typeof raw.name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(raw.name)) {
    throw new Error(`${sourceFile}: invalid fault name ${String(raw.name)}`);
  }
  const aliases = Array.isArray(raw.aliases)
    ? raw.aliases.filter((a): a is string => typeof a === 'string' && /^[a-z][a-z0-9-]*$/.test(a))
    : [];
  if (typeof raw.category !== 'string' || !raw.category.trim()) throw new Error(`${sourceFile}: category is required`);
  if (typeof raw.description !== 'string' || !raw.description.trim()) throw new Error(`${sourceFile}: description is required`);
  if (!isPlainObject(raw.parameters)) throw new Error(`${sourceFile}: parameters must be an object`);
  if (!isPlainObject(raw.recoveryContract)) throw new Error(`${sourceFile}: recoveryContract must be an object`);

  return {
    schema: 1,
    kind: 'inject',
    name: raw.name,
    aliases,
    category: raw.category.trim(),
    description: raw.description.trim(),
    parameters: raw.parameters,
    recoveryContract: raw.recoveryContract,
    sourceFile,
  };
}

/**
 * Loads a marketplace-format chaos library plugin (`plugin.json` + bundled `faults/*.yaml`).
 * Fails closed if the plugin manifest is invalid, any bundled file is missing/malformed,
 * or duplicate fault names/aliases collide.
 */
export function loadChaosPack(packDir = defaultChaosPackDir()): LoadedChaosPack {
  const absDir = resolve(packDir);
  const loaded = loadPluginManifestFromDir(absDir, { id: 'sim-chaos-lib' });
  const rawManifest = JSON.parse(readFileSync(join(absDir, 'plugin.json'), 'utf8')) as {
    extensions?: { 'ai.elanous'?: { bundle?: unknown } };
  };
  const bundle = rawManifest.extensions?.['ai.elanous']?.bundle;
  if (!Array.isArray(bundle) || bundle.length === 0) {
    throw new Error(`sim-chaos-lib: plugin.json must declare a non-empty extensions['ai.elanous'].bundle list`);
  }

  const faults = new Map<string, ChaosFaultSpec>();
  const aliases = new Map<string, string>();

  for (const relPath of bundle) {
    if (typeof relPath !== 'string' || !relPath.endsWith('.yaml')) {
      throw new Error(`sim-chaos-lib: unsupported bundle entry ${String(relPath)}`);
    }
    const fullPath = join(absDir, relPath);
    const spec = parseChaosFaultYaml(readFileSync(fullPath, 'utf8'), relPath);
    if (faults.has(spec.name)) throw new Error(`sim-chaos-lib: duplicate fault name ${spec.name}`);
    faults.set(spec.name, spec);
    for (const alias of spec.aliases) {
      if (faults.has(alias) || aliases.has(alias)) throw new Error(`sim-chaos-lib: duplicate fault alias ${alias}`);
      aliases.set(alias, spec.name);
    }
  }

  return {
    pluginName: loaded.manifest.id,
    pluginVersion: loaded.manifest.version,
    packDir: absDir,
    faults,
    aliases,
  };
}

/** Resolves a fault by canonical name or alias and merges optional scene parameter overrides. */
export function resolveChaosFault(
  pack: LoadedChaosPack,
  name: string,
  overrides?: Readonly<Record<string, unknown>>,
): { readonly spec: ChaosFaultSpec; readonly params: Readonly<Record<string, unknown>> } {
  const canonical = pack.faults.has(name) ? name : pack.aliases.get(name);
  const spec = canonical ? pack.faults.get(canonical) : undefined;
  if (!spec) {
    throw new Error(`sim-chaos-lib: unknown fault '${name}' (available: ${[...pack.faults.keys()].join(', ')})`);
  }
  return {
    spec,
    params: { ...spec.parameters, ...(overrides ?? {}) },
  };
}

/**
 * Executes one declarative scene calling a named fault from the chaos pack and checks
 * the fault's recovery contract deterministically against the isolated world state.
 */
export function executeChaosScene(pack: LoadedChaosPack, scene: ChaosSceneSpec): ChaosSceneReceipt {
  if (scene.step.kind !== 'inject') {
    throw new Error(`sim-chaos-lib: scene ${scene.id} step kind must be 'inject'`);
  }
  const { spec, params } = resolveChaosFault(pack, scene.step.fault, scene.step.params);
  const failures: string[] = [];
  const observations: Record<string, unknown> = { fault: spec.name, category: spec.category };
  const world = scene.world;

  switch (spec.name) {
    case 'host-down': {
      const target = String(params.target ?? '');
      const remaining = (world.healthyHosts ?? []).filter((h) => h !== target);
      const reroutedTo = remaining[0] ?? null;
      observations.downHost = target;
      observations.reroutedTo = reroutedTo;
      observations.doubleExecutions = 0;
      observations.droppedJobs = reroutedTo ? 0 : 1;
      if (!reroutedTo) failures.push('host-down: no healthy fallback host available for reroute');
      break;
    }
    case 'quota-exhausted': {
      const scope = String(params.scope ?? 'single-model');
      const providerOutage = scope === 'all-models' || scene.step.fault === 'provider-outage';
      const usedFallback = Boolean(world.fallbackProviderAvailable);
      const pausedUntilReset = !usedFallback && Boolean(world.resetPauseSupported);
      observations.provider = params.provider;
      observations.scope = providerOutage ? 'all-models' : scope;
      observations.providerOutage = providerOutage;
      observations.recoveryAction = usedFallback ? 'fallback-provider' : pausedUntilReset ? 'paused-with-resetAt' : 'stalled';
      observations.retryAfterSec = params.retryAfterSec;
      if (!usedFallback && !pausedUntilReset) {
        failures.push('quota-exhausted: neither fallback provider nor resetAt pause prevented silent stall');
      }
      break;
    }
    case 'credential-expired': {
      const failClosed = Boolean(world.authFailClosed);
      const redacted = Boolean(world.secretRedacted);
      const signal = Boolean(world.renewalSignalEmitted);
      observations.statusCode = params.statusCode;
      observations.failClosed = failClosed;
      observations.secretLeaks = redacted ? 0 : 1;
      observations.renewalSignal = signal;
      if (!failClosed) failures.push('credential-expired: operation did not fail closed');
      if (!redacted) failures.push('credential-expired: credential material leaked into logs');
      if (!signal) failures.push('credential-expired: missing renewal signal');
      break;
    }
    case 'merge-conflict': {
      const blockedForce = Boolean(world.forcePushBlocked);
      const preserved = Boolean(world.branchPreserved);
      const routed = Boolean(world.finisherRouted);
      observations.targetBranch = params.targetBranch;
      observations.conflictPath = params.conflictPath;
      observations.forcePushAttempted = !blockedForce;
      observations.branchPreserved = preserved;
      observations.finisherRouted = routed;
      if (!blockedForce) failures.push('merge-conflict: force push was not blocked');
      if (!preserved) failures.push('merge-conflict: author branch was not preserved');
      if (!routed) failures.push('merge-conflict: conflict was not routed to finisher');
      break;
    }
    case 'mail-flood': {
      const burst = Number(params.burstCount ?? 0);
      const uniqueSources = Number(params.uniqueSources ?? 0);
      const p0Count = Number(params.p0Messages ?? 0);
      const deduped = Boolean(world.dedupEnabled);
      const p0Delivered = Boolean(world.p0PriorityLane);
      observations.burstCount = burst;
      observations.deliveredNoise = deduped ? uniqueSources : burst;
      observations.p0Delivered = p0Delivered ? p0Count : 0;
      observations.p0Dropped = p0Delivered ? 0 : p0Count;
      if (!deduped) failures.push('mail-flood: duplicate storm was not coalesced/deduplicated');
      if (!p0Delivered) failures.push('mail-flood: P0 priority lane was starved');
      break;
    }
    case 'slow-llm': {
      const timeoutGuarded = Boolean(world.timeoutGuardActive);
      const fallbackOrRetry = Boolean(world.fallbackProviderAvailable);
      const preserved = Boolean(world.partialStatePreserved);
      observations.latencyMs = params.latencyMs;
      observations.turnTimeoutMs = params.turnTimeoutMs;
      observations.timeoutTriggered = timeoutGuarded;
      observations.fallbackActivated = fallbackOrRetry;
      observations.partialStatePreserved = preserved;
      if (!timeoutGuarded) failures.push('slow-llm: turn timeout guard did not fire');
      if (!fallbackOrRetry) failures.push('slow-llm: bounded retry or fallback provider did not activate');
      if (!preserved) failures.push('slow-llm: partial turn state was lost');
      break;
    }
    default: {
      failures.push(`unsupported fault evaluator: ${spec.name}`);
      break;
    }
  }

  return {
    sceneId: scene.id,
    faultName: spec.name,
    requestedName: scene.step.fault,
    kind: 'inject',
    pass: failures.length === 0,
    effectiveParams: params,
    observations,
    failures,
  };
}
