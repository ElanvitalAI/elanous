/**
 * PRED-AB-CONSUMERS-RETIRE (0.4.2 P1):
 * Declarative migration & retirement orchestrator reading `graphs/policies/pred-ab-retire.yaml`:
 * registers each replacement `absent` / `mismatch` trigger in `trigger-registry`, writes its cutover marker,
 * executes the legacy cron/launchd removal callback (recording exact exit code `rc`), and persists a
 * durable JSONL receipt (`pred-ab-retire-receipts.jsonl`).
 */
import type { Database } from 'bun:sqlite';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { listTriggers, readTriggerDecl, registerTrigger, type TriggerRow } from './trigger-registry.js';

export interface PredAbConsumerSpec {
  readonly id: string;
  readonly graphId: string;
  readonly triggerFile: string;
  readonly predicateKind: 'absent' | 'mismatch';
  readonly legacySurface: 'cron' | 'launchd';
  readonly legacyPatterns: readonly string[];
  readonly cutoverMarkerRel: string;
}

export function predAbRetirePolicyPath(repoRoot = resolve(import.meta.dir, '../..')): string {
  return join(repoRoot, 'graphs', 'policies', 'pred-ab-retire.yaml');
}

/** Load and validate the declarative consumer retirement manifest from `graphs/policies/pred-ab-retire.yaml`. */
export function loadPredAbConsumers(repoRoot = resolve(import.meta.dir, '../..')): readonly PredAbConsumerSpec[] {
  const path = predAbRetirePolicyPath(repoRoot);
  const doc = (parseYaml(readFileSync(path, 'utf8')) ?? {}) as { version?: unknown; consumers?: unknown };
  if (doc.version !== 1 || !Array.isArray(doc.consumers) || doc.consumers.length === 0) {
    throw new Error(`pred-ab-retire policy invalid: ${path}`);
  }
  return doc.consumers.map((raw, idx) => {
    const r = (raw ?? {}) as Record<string, unknown>;
    const str = (k: string): string => {
      if (typeof r[k] !== 'string' || !String(r[k]).trim()) throw new Error(`pred-ab-retire policy: consumers[${idx}].${k} required`);
      return String(r[k]).trim();
    };
    const predicateKind = str('predicate_kind');
    if (predicateKind !== 'absent' && predicateKind !== 'mismatch') {
      throw new Error(`pred-ab-retire policy: consumers[${idx}].predicate_kind invalid`);
    }
    const legacySurface = str('legacy_surface');
    if (legacySurface !== 'cron' && legacySurface !== 'launchd') {
      throw new Error(`pred-ab-retire policy: consumers[${idx}].legacy_surface invalid`);
    }
    if (!Array.isArray(r.legacy_patterns) || r.legacy_patterns.length === 0 || !r.legacy_patterns.every(p => typeof p === 'string' && p.trim())) {
      throw new Error(`pred-ab-retire policy: consumers[${idx}].legacy_patterns must be non-empty string[]`);
    }
    return {
      id: str('id'),
      graphId: str('graph_id'),
      triggerFile: str('trigger_file'),
      predicateKind,
      legacySurface,
      legacyPatterns: (r.legacy_patterns as string[]).map(p => p.trim()),
      cutoverMarkerRel: str('cutover_marker_rel'),
    };
  });
}

export interface LegacyRetireOutcome {
  readonly rc: number;
  readonly removedCount: number;
  readonly detail: string;
}

export interface PredAbRetireReceipt {
  readonly at: string;
  readonly consumerId: string;
  readonly graphId: string;
  readonly predicateKind: 'absent' | 'mismatch';
  readonly legacySurface: 'cron' | 'launchd';
  readonly triggerRegistered: boolean;
  readonly cutoverMarkerPath: string;
  readonly retireRc: number;
  readonly removedCount: number;
  readonly detail: string;
  readonly ok: boolean;
}

export interface RetirePredAbConsumersDeps {
  readonly repoRoot: string;
  readonly stateRoot: string;
  readonly seatStateRoot: string;
  readonly db: Database;
  readonly now?: Date;
  readonly retireLegacy: (spec: PredAbConsumerSpec) => LegacyRetireOutcome;
}

export interface RetirePredAbConsumersReport {
  readonly ok: boolean;
  readonly receipts: readonly PredAbRetireReceipt[];
  readonly receiptPath: string;
  readonly registeredTriggerIds: readonly string[];
}

export function predAbRetireReceiptPath(stateRoot: string): string {
  return join(stateRoot, 'loops', 'pred-ab-retire-receipts.jsonl');
}

/** Pure crontab filter helper: strips active lines matching `spec.legacyPatterns`, keeping unrelated lines intact. */
export function stripCrontabConsumerLines(crontabText: string, spec: PredAbConsumerSpec): {
  readonly nextCrontab: string;
  readonly removedLines: readonly string[];
} {
  const removedLines: string[] = [];
  const kept: string[] = [];
  for (const line of crontabText.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && spec.legacyPatterns.some(pat => line.includes(pat))) {
      removedLines.push(line);
      continue;
    }
    kept.push(line);
  }
  return { nextCrontab: kept.join('\n'), removedLines };
}

/**
 * Register every declarative `absent` / `mismatch` trigger in `graphs/policies/pred-ab-retire.yaml`,
 * write its cutover marker, retire the legacy cron/launchd consumer (fail-closed if any rc !== 0),
 * and persist durable JSONL receipts.
 */
export function retirePredAbConsumers(deps: RetirePredAbConsumersDeps): RetirePredAbConsumersReport {
  const consumers = loadPredAbConsumers(deps.repoRoot);
  const now = deps.now ?? new Date();
  const at = now.toISOString();
  const receiptPath = predAbRetireReceiptPath(deps.stateRoot);
  mkdirSync(dirname(receiptPath), { recursive: true });

  const receipts: PredAbRetireReceipt[] = [];
  for (const spec of consumers) {
    const absTriggerFile = join(deps.repoRoot, spec.triggerFile);
    const decl = readTriggerDecl(absTriggerFile, deps.repoRoot);
    registerTrigger(deps.db, decl, { now, update: true });

    const markerPath = join(deps.seatStateRoot, spec.cutoverMarkerRel);
    mkdirSync(dirname(markerPath), { recursive: true });
    writeFileSync(markerPath, `${JSON.stringify({ at, consumerId: spec.id, graphId: spec.graphId, legacySurface: spec.legacySurface })}\n`, 'utf8');

    const retired = deps.retireLegacy(spec);
    const ok = retired.rc === 0;
    const row: PredAbRetireReceipt = {
      at,
      consumerId: spec.id,
      graphId: spec.graphId,
      predicateKind: spec.predicateKind,
      legacySurface: spec.legacySurface,
      triggerRegistered: true,
      cutoverMarkerPath: markerPath,
      retireRc: retired.rc,
      removedCount: retired.removedCount,
      detail: retired.detail,
      ok,
    };
    appendFileSync(receiptPath, `${JSON.stringify(row)}\n`, 'utf8');
    receipts.push(row);
  }

  const triggers: TriggerRow[] = listTriggers(deps.db);
  const registeredTriggerIds = consumers
    .map(c => c.graphId)
    .filter(id => triggers.some(t => t.graphId === id));

  return {
    ok: receipts.every(r => r.ok) && registeredTriggerIds.length === consumers.length,
    receipts,
    receiptPath,
    registeredTriggerIds,
  };
}
