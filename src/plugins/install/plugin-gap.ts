import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runGraph } from '../../graph-runner/runner.js';
import type { InProcessHandlerRegistry, InProcessHandlerResult } from '../../graph-runner/in-process-registry.js';
import {
  searchPlugins,
  type PluginSearchDocument,
  type PluginSearchResultItem,
} from './plugin-search.js';

export const PLUGIN_GAP_GRAPH_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../plugins/plugin-gap/graph/plugin-gap.yaml',
);

export type CapabilityMissingReason =
  | 'capability-missing'
  | 'provider.no-adapter'
  | 'credential-missing';

export interface CapabilityMissingEvent {
  readonly kind: CapabilityMissingReason;
  readonly capability: string;
  readonly originalNodeId: string;
  readonly query?: string;
}

export interface PluginGapCatalogEntry extends PluginSearchDocument {
  readonly requiredCredentials?: readonly string[];
  readonly verified?: boolean;
}

export interface PluginGapHitlCard {
  readonly kind: 'plugin-install-hitl';
  readonly capability: string;
  readonly reason: 'no-candidate' | 'untrusted-source';
  readonly candidateId?: string;
  readonly candidateMarket?: string;
}

export interface PluginGapVaultCard {
  readonly kind: 'vault-credential-request';
  readonly capability: string;
  readonly pluginId: string;
  readonly missingCredentials: readonly string[];
}

export interface PluginGapCeoNotification {
  readonly kind: 'plugin-auto-installed';
  readonly capability: string;
  readonly pluginId: string;
  readonly market: string;
  readonly originalNodeId: string;
  readonly sources: readonly string[];
}

export interface PluginGapReplayOutput {
  readonly ok: boolean;
  readonly answer?: string;
  readonly sources?: readonly string[];
  readonly error?: string;
}

export class PluginGapInstallLock {
  private readonly active = new Set<string>();

  acquire(capability: string): boolean {
    const key = capability.trim().toLowerCase();
    if (!key || this.active.has(key)) return false;
    this.active.add(key);
    return true;
  }

  release(capability: string): void {
    const key = capability.trim().toLowerCase();
    this.active.delete(key);
  }

  isLocked(capability: string): boolean {
    return this.active.has(capability.trim().toLowerCase());
  }
}

const DEFAULT_OFFICIAL_MARKETS = ['official', 'elanous-official', 'official-market'] as const;

export function isTrustedPluginCandidate(
  candidate: PluginGapCatalogEntry,
  trustedMarkets: readonly string[] = DEFAULT_OFFICIAL_MARKETS,
  verifiedPluginIds: readonly string[] = [],
): boolean {
  if (candidate.verified) return true;
  if (verifiedPluginIds.includes(candidate.id)) return true;
  const market = candidate.market?.trim().toLowerCase();
  if (!market) return false;
  return trustedMarkets.some((allowed) => allowed.trim().toLowerCase() === market);
}

export interface RunPluginGapOptions {
  readonly runId: string;
  readonly stateRoot: string;
  readonly event: CapabilityMissingEvent;
  readonly catalog: readonly PluginGapCatalogEntry[];
  readonly trustedMarkets?: readonly string[];
  readonly verifiedPluginIds?: readonly string[];
  readonly readyCredentials?: readonly string[];
  readonly lock?: PluginGapInstallLock;
  readonly install: (candidate: PluginGapCatalogEntry) => void | Promise<void>;
  readonly rollback: (candidate: PluginGapCatalogEntry, reason: string) => void | Promise<void>;
  readonly replayOriginalNode: (
    event: CapabilityMissingEvent,
    candidate: PluginGapCatalogEntry,
  ) => PluginGapReplayOutput | Promise<PluginGapReplayOutput>;
  readonly emitHitlCard?: (card: PluginGapHitlCard) => void | Promise<void>;
  readonly emitVaultCard?: (card: PluginGapVaultCard) => void | Promise<void>;
  readonly notifyCeo?: (notice: PluginGapCeoNotification) => void | Promise<void>;
}

export interface RunPluginGapResult {
  readonly terminal: string;
  readonly path: readonly string[];
  readonly duplicateSkipped: boolean;
  readonly selectedCandidate?: PluginSearchResultItem;
  readonly hitlCard?: PluginGapHitlCard;
  readonly vaultCard?: PluginGapVaultCard;
  readonly replay?: PluginGapReplayOutput;
  readonly ceoNotification?: PluginGapCeoNotification;
  readonly rolledBack: boolean;
  readonly error?: string;
}

export async function runPluginGapAutoInstall(
  options: RunPluginGapOptions,
): Promise<RunPluginGapResult> {
  const lock = options.lock ?? new PluginGapInstallLock();
  const trustedMarkets = options.trustedMarkets ?? DEFAULT_OFFICIAL_MARKETS;
  const verifiedPluginIds = options.verifiedPluginIds ?? [];
  const readyCredentials = new Set(options.readyCredentials ?? []);

  let lockAcquired = false;
  let duplicateSkipped = false;
  let selectedResult: PluginSearchResultItem | undefined;
  let selectedEntry: PluginGapCatalogEntry | undefined;
  let hitlCard: PluginGapHitlCard | undefined;
  let vaultCard: PluginGapVaultCard | undefined;
  let replay: PluginGapReplayOutput | undefined;
  let ceoNotification: PluginGapCeoNotification | undefined;
  let rolledBack = false;
  let failureReason: string | undefined;

  const inProcessHandlers: InProcessHandlerRegistry = {
    'plugin-gap-lock': async (): Promise<InProcessHandlerResult> => {
      if (!options.event.capability.trim()) {
        failureReason = 'capability is empty';
        return { ok: true, outcome: 'failed', evidence: { error: failureReason } };
      }
      if (!lock.acquire(options.event.capability)) {
        duplicateSkipped = true;
        return { ok: true, outcome: 'duplicate', evidence: { capability: options.event.capability } };
      }
      lockAcquired = true;
      return { ok: true, outcome: 'ok', evidence: { capability: options.event.capability } };
    },
    'plugin-gap-search': async (): Promise<InProcessHandlerResult> => {
      const searchQuery = options.event.query?.trim() || options.event.capability;
      const response = searchPlugins(options.catalog, searchQuery, { source: 'market' });
      const top = response.results[0];
      if (!top) {
        hitlCard = {
          kind: 'plugin-install-hitl',
          capability: options.event.capability,
          reason: 'no-candidate',
        };
        if (options.emitHitlCard) await options.emitHitlCard(hitlCard);
        return { ok: true, outcome: 'no-candidate', evidence: { query: searchQuery } };
      }
      selectedResult = top;
      selectedEntry = options.catalog.find((entry) => entry.id === top.id);
      if (!selectedEntry) {
        return { ok: false, outcome: 'failed', error: `catalog entry missing for ${top.id}` };
      }
      return { ok: true, outcome: 'ok', evidence: { candidateId: top.id, score: top.score } };
    },
    'plugin-gap-trust-gate': async (): Promise<InProcessHandlerResult> => {
      if (!selectedEntry) return { ok: false, outcome: 'failed', error: 'no selected candidate' };
      if (!isTrustedPluginCandidate(selectedEntry, trustedMarkets, verifiedPluginIds)) {
        hitlCard = {
          kind: 'plugin-install-hitl',
          capability: options.event.capability,
          reason: 'untrusted-source',
          candidateId: selectedEntry.id,
          candidateMarket: selectedEntry.market,
        };
        if (options.emitHitlCard) await options.emitHitlCard(hitlCard);
        return { ok: true, outcome: 'untrusted', evidence: { candidateId: selectedEntry.id, market: selectedEntry.market ?? null } };
      }
      return { ok: true, outcome: 'trusted', evidence: { candidateId: selectedEntry.id } };
    },
    'plugin-gap-credential-check': async (): Promise<InProcessHandlerResult> => {
      if (!selectedEntry) return { ok: false, outcome: 'failed', error: 'no selected candidate' };
      const missingCredentials = (selectedEntry.requiredCredentials ?? []).filter(
        (cred) => !readyCredentials.has(cred),
      );
      if (missingCredentials.length > 0) {
        vaultCard = {
          kind: 'vault-credential-request',
          capability: options.event.capability,
          pluginId: selectedEntry.id,
          missingCredentials,
        };
        if (options.emitVaultCard) await options.emitVaultCard(vaultCard);
        return { ok: true, outcome: 'credential-missing', evidence: { missingCredentials } };
      }
      return { ok: true, outcome: 'ok', evidence: { requiredCredentials: selectedEntry.requiredCredentials ?? [] } };
    },
    'plugin-gap-install': async (): Promise<InProcessHandlerResult> => {
      if (!selectedEntry) return { ok: false, outcome: 'failed', error: 'no selected candidate' };
      try {
        await options.install(selectedEntry);
        return { ok: true, outcome: 'ok', evidence: { installedId: selectedEntry.id } };
      } catch (error) {
        failureReason = error instanceof Error ? error.message : String(error);
        return { ok: true, outcome: 'rollback', evidence: { error: failureReason } };
      }
    },
    'plugin-gap-replay': async (): Promise<InProcessHandlerResult> => {
      if (!selectedEntry) return { ok: false, outcome: 'failed', error: 'no selected candidate' };
      try {
        replay = await options.replayOriginalNode(options.event, selectedEntry);
        if (!replay.ok) {
          failureReason = replay.error ?? 'original node replay failed';
          return { ok: false, outcome: 'failed', error: failureReason };
        }
        return { ok: true, outcome: 'ok', evidence: { sources: replay.sources ?? [] } };
      } catch (error) {
        failureReason = error instanceof Error ? error.message : String(error);
        return { ok: false, outcome: 'failed', error: failureReason };
      }
    },
    'plugin-gap-notify': async (): Promise<InProcessHandlerResult> => {
      if (!selectedEntry) return { ok: false, outcome: 'failed', error: 'no selected candidate' };
      ceoNotification = {
        kind: 'plugin-auto-installed',
        capability: options.event.capability,
        pluginId: selectedEntry.id,
        market: selectedEntry.market ?? 'verified',
        originalNodeId: options.event.originalNodeId,
        sources: replay?.sources ?? [],
      };
      if (options.notifyCeo) await options.notifyCeo(ceoNotification);
      return { ok: true, outcome: 'ok', evidence: { pluginId: selectedEntry.id } };
    },
    'plugin-gap-rollback': async (): Promise<InProcessHandlerResult> => {
      if (!selectedEntry) return { ok: false, outcome: 'failed', error: 'no candidate to roll back' };
      try {
        await options.rollback(selectedEntry, failureReason ?? 'install or replay failed');
        rolledBack = true;
        return { ok: true, outcome: 'ok', evidence: { rolledBackId: selectedEntry.id } };
      } catch (error) {
        failureReason = error instanceof Error ? error.message : String(error);
        return { ok: false, outcome: 'failed', error: failureReason };
      }
    },
  };

  try {
    const run = await runGraph(PLUGIN_GAP_GRAPH_PATH, {
      runId: options.runId,
      quiet: true,
      routeGraphEvents: false,
      deps: {
        root: options.stateRoot,
        inProcessHandlers,
      },
    });
    return {
      terminal: run.path.at(-1) ?? 'failed',
      path: [...run.path],
      duplicateSkipped,
      selectedCandidate: selectedResult,
      hitlCard,
      vaultCard,
      replay,
      ceoNotification,
      rolledBack,
      ...(failureReason ? { error: failureReason } : {}),
    };
  } finally {
    if (lockAcquired) lock.release(options.event.capability);
  }
}
