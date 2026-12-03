// RES-OPS-SCRIPTS-ABSORB (0.4.2 P1):
// Parses and validates `graphs/policies/res-ops-scripts-map.yaml` (script -> kit mapping table + thresholds).
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { ResOpsScriptId } from './actor-ledger.js';

export interface ResOpsScriptMapping {
  readonly scriptId: ResOpsScriptId;
  readonly title: string;
  readonly owner: string;
  readonly legacyPaths: readonly string[];
  readonly thinWrapper: string;
  readonly kitModule: string;
  readonly ledgerActions: readonly string[];
}

export interface ResOpsPolicies {
  readonly vmAuto: {
    readonly queueWaitersMin: number;
    readonly loadThreshold: number;
    readonly persistMin: number;
    readonly idleStopMin: number;
    readonly idleLoadMax: number;
    readonly overflowLoadMin: number;
    readonly overflowPollGapMaxMin: number;
    readonly leaseDurationMin: number;
  };
  readonly trainManager: {
    readonly heartbeatStaleMin: number;
    readonly maxLaneConcurrency: number;
  };
  readonly resUtil: {
    readonly warnUtilPct: number;
    readonly criticalUtilPct: number;
  };
  readonly poolGate: {
    readonly credCacheMin: number;
    readonly probeTimeoutS: number;
    readonly probeLockStaleMin: number;
  };
}

export interface ResOpsScriptMapDoc {
  readonly schema: 'res-ops-scripts-map/1';
  readonly version: number;
  readonly policies: ResOpsPolicies;
  readonly scripts: readonly ResOpsScriptMapping[];
}

const DEFAULT_REPO = resolve(import.meta.dir, '../../..');
export const RES_OPS_MAP_REL_PATH = 'graphs/policies/res-ops-scripts-map.yaml';

export function loadResOpsScriptMap(repoRoot = DEFAULT_REPO): ResOpsScriptMapDoc {
  const path = join(repoRoot, RES_OPS_MAP_REL_PATH);
  const raw = parseYaml(readFileSync(path, 'utf8')) as {
    schema?: string;
    version?: number;
    policies?: {
      vm_auto?: Record<string, number>;
      train_manager?: Record<string, number>;
      res_util?: Record<string, number>;
      pool_gate?: Record<string, number>;
    };
    scripts?: Array<{
      script_id?: string;
      title?: string;
      owner?: string;
      legacy_paths?: string[];
      thin_wrapper?: string;
      kit_module?: string;
      ledger_actions?: string[];
    }>;
  };
  if (raw?.schema !== 'res-ops-scripts-map/1') {
    throw new Error(`Invalid res-ops-scripts-map schema: ${String(raw?.schema)}`);
  }
  const vm = raw.policies?.vm_auto ?? {};
  const tm = raw.policies?.train_manager ?? {};
  const ru = raw.policies?.res_util ?? {};
  const pg = raw.policies?.pool_gate ?? {};
  const scripts: ResOpsScriptMapping[] = (raw.scripts ?? []).map((entry) => {
    if (!entry.script_id || !entry.thin_wrapper || !entry.kit_module) {
      throw new Error(`Incomplete res-ops script mapping entry: ${JSON.stringify(entry)}`);
    }
    return {
      scriptId: entry.script_id as ResOpsScriptId,
      title: String(entry.title ?? ''),
      owner: String(entry.owner ?? 'RES'),
      legacyPaths: entry.legacy_paths ?? [],
      thinWrapper: entry.thin_wrapper,
      kitModule: entry.kit_module,
      ledgerActions: entry.ledger_actions ?? [],
    };
  });
  return {
    schema: 'res-ops-scripts-map/1',
    version: Number(raw.version ?? 1),
    policies: {
      vmAuto: {
        queueWaitersMin: Number(vm.queue_waiters_min ?? 3),
        loadThreshold: Number(vm.load_threshold ?? 1.2),
        persistMin: Number(vm.persist_min ?? 15),
        idleStopMin: Number(vm.idle_stop_min ?? 30),
        idleLoadMax: Number(vm.idle_load_max ?? 0.1),
        overflowLoadMin: Number(vm.overflow_load_min ?? 0.8),
        overflowPollGapMaxMin: Number(vm.overflow_poll_gap_max_min ?? 7),
        leaseDurationMin: Number(vm.lease_duration_min ?? 120),
      },
      trainManager: {
        heartbeatStaleMin: Number(tm.heartbeat_stale_min ?? 10),
        maxLaneConcurrency: Number(tm.max_lane_concurrency ?? 4),
      },
      resUtil: {
        warnUtilPct: Number(ru.warn_util_pct ?? 80),
        criticalUtilPct: Number(ru.critical_util_pct ?? 95),
      },
      poolGate: {
        credCacheMin: Number(pg.cred_cache_min ?? 30),
        probeTimeoutS: Number(pg.probe_timeout_s ?? 80),
        probeLockStaleMin: Number(pg.probe_lock_stale_min ?? 10),
      },
    },
    scripts,
  };
}
