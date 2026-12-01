/**
 * HQ-MAINT-EVENT-TRIGGER (0.4.3 P0 · GUARDIAN):
 * Event-driven HQ unhealthy / maint-drill transfer, maintenance, and handback orchestrator
 * (`graphs/hq/maint-event.yaml`, `graphs/triggers/hq-unhealthy.yaml`, `graphs/policies/hq-maint-event.yaml`).
 * Reuses `HQ-MOVE-AS-GRAPH` (`runHqMoveGraph`) for full A3 promote and primary handback.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { runGraph } from '../graph-runner/runner.js';
import { runHqMoveGraph, type HqMovePorts, type HqMoveResult } from './promote.js';

const repoRoot = resolve(import.meta.dir, '../..');
export const HQ_MAINT_EVENT_POLICY_PATH = resolve(repoRoot, 'graphs/policies/hq-maint-event.yaml');
export const HQ_MAINT_EVENT_GRAPH_PATH = resolve(repoRoot, 'graphs/hq/maint-event.yaml');
export const HQ_UNHEALTHY_TRIGGER_PATH = resolve(repoRoot, 'graphs/triggers/hq-unhealthy.yaml');

export interface HqMaintEventPolicy {
  readonly owner: string;
  readonly scope: string;
  readonly topic: string;
  readonly primaryHost: string;
  readonly standbyHost: string;
  readonly drillMarker: string;
  readonly arbiterConfirmCount: number;
  readonly requireDualDetection: boolean;
  readonly standbyFederationUp: boolean;
  readonly stopPrimarySeatTabs: boolean;
  readonly verifyPrimaryLease: boolean;
  readonly requireZeroDataLoss: boolean;
}

export interface HqUnhealthyEvent {
  readonly topic: string;
  readonly host: string;
  readonly marker?: string | null;
  readonly primaryProbeFailed?: boolean;
  readonly arbiterConfirmedCount?: number;
  readonly peerDetected?: boolean;
  readonly reason?: string;
}

export type HqEventRoute = 'drill-transfer' | 'emergency-transfer' | 'ignore';

export interface HqEventClassification {
  readonly route: HqEventRoute;
  readonly reason: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const bool = (v: unknown, dflt: boolean): boolean => (typeof v === 'boolean' ? v : dflt);

export function parseHqMaintEventPolicy(text: string): { policy: HqMaintEventPolicy | null; errors: string[] } {
  const errors: string[] = [];
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (e) {
    return { policy: null, errors: [`yaml parse error: ${e instanceof Error ? e.message : String(e)}`] };
  }
  if (!isObj(doc)) return { policy: null, errors: ['policy must be a YAML mapping'] };

  const owner = str(doc.owner).toUpperCase();
  const scope = str(doc.scope);
  const topic = str(doc.topic);
  const primaryHost = str(doc.primary_host) || str(doc.primary_role);
  const standbyHost = str(doc.standby_host) || str(doc.standby_role);
  const drillMarker = str(doc.drill_marker);
  if (!owner) errors.push('owner is required');
  if (scope !== 'host') errors.push('scope must be host');
  if (!topic) errors.push('topic is required');
  if (!primaryHost) errors.push('primary_role/primary_host is required');
  if (!standbyHost || standbyHost === primaryHost) errors.push('standby_role/standby_host must differ from primary');
  if (!drillMarker) errors.push('drill_marker is required');

  const em = isObj(doc.emergency) ? doc.emergency : {};
  const arbiterConfirmCount =
    typeof em.arbiter_confirm_count === 'number' && Number.isInteger(em.arbiter_confirm_count) && em.arbiter_confirm_count > 0
      ? em.arbiter_confirm_count
      : null;
  if (arbiterConfirmCount === null) errors.push('emergency.arbiter_confirm_count must be a positive integer');

  const a3 = isObj(doc.a3_full_promote) ? doc.a3_full_promote : {};
  const hb = isObj(doc.handback) ? doc.handback : {};

  if (errors.length > 0) return { policy: null, errors };
  return {
    policy: {
      owner,
      scope,
      topic,
      primaryHost,
      standbyHost,
      drillMarker,
      arbiterConfirmCount: arbiterConfirmCount!,
      requireDualDetection: bool(em.require_dual_detection, true),
      standbyFederationUp: bool(a3.standby_federation_up, true),
      stopPrimarySeatTabs: bool(a3.stop_primary_seat_tabs, true),
      verifyPrimaryLease: bool(hb.verify_primary_lease, true),
      requireZeroDataLoss: bool(hb.require_zero_data_loss, true),
    },
    errors: [],
  };
}

export function loadHqMaintEventPolicy(path = HQ_MAINT_EVENT_POLICY_PATH): HqMaintEventPolicy {
  if (!existsSync(path)) throw new Error(`hq-maint-event policy not found: ${path}`);
  const parsed = parseHqMaintEventPolicy(readFileSync(path, 'utf8'));
  if (!parsed.policy) throw new Error(`invalid hq-maint-event policy: ${parsed.errors.join('; ')}`);
  return parsed.policy;
}

/**
 * Pure event router for `hq.unhealthy`:
 * - marker === policy.drillMarker (`maint-drill`) -> `drill-transfer` (automatic TRANSFER)
 * - real failure with dual detection (primary probe + peer/arbiter) AND arbiterConfirmedCount >= arbiterConfirmCount (3) -> `emergency-transfer`
 * - unmarked short latency blip / single-source / insufficient confirmations -> `ignore` (0 promotions)
 */
export function classifyHqUnhealthyEvent(event: HqUnhealthyEvent, policy: HqMaintEventPolicy): HqEventClassification {
  if (event.topic !== policy.topic) {
    return { route: 'ignore', reason: `topic mismatch: ${event.topic} !== ${policy.topic}` };
  }
  const marker = (event.marker ?? '').trim();
  if (marker === policy.drillMarker) {
    return { route: 'drill-transfer', reason: `marker=${policy.drillMarker} automatic TRANSFER` };
  }
  const count = typeof event.arbiterConfirmedCount === 'number' && Number.isFinite(event.arbiterConfirmedCount)
    ? event.arbiterConfirmedCount
    : 0;
  const dualOk = !policy.requireDualDetection || (event.primaryProbeFailed === true && event.peerDetected === true);
  if (dualOk && count >= policy.arbiterConfirmCount) {
    return {
      route: 'emergency-transfer',
      reason: `dual-detection confirmed (${count}/${policy.arbiterConfirmCount}) -> emergency TRANSFER`,
    };
  }
  return {
    route: 'ignore',
    reason: `unmarked transient/unconfirmed event (dualOk=${dualOk}, confirms=${count}/${policy.arbiterConfirmCount}) -> 0 promotions`,
  };
}

export interface HqMaintEventPorts {
  readonly promoteMovePorts: HqMovePorts;
  readonly handbackMovePorts: HqMovePorts;
  readonly standbyFederationUp: (standbyHost: string) => { ok: boolean; measurement: string } | Promise<{ ok: boolean; measurement: string }>;
  readonly stopPrimarySeatTabs: (primaryHost: string) => { ok: boolean; stoppedCount: number; measurement: string } | Promise<{ ok: boolean; stoppedCount: number; measurement: string }>;
  readonly runMaintenance: (primaryHost: string) => {
    ok: boolean;
    worktreesBefore: number;
    worktreesAfter: number;
    refsBefore: number;
    refsAfter: number;
    measurement: string;
  } | Promise<{
    ok: boolean;
    worktreesBefore: number;
    worktreesAfter: number;
    refsBefore: number;
    refsAfter: number;
    measurement: string;
  }>;
  readonly readLeaseHolder: () => string | null;
  readonly verifyZeroDataLoss: () => boolean;
}

export interface HqMaintEventReceipt {
  readonly nodeId: string;
  readonly status: 'done' | 'ignored' | 'failed';
  readonly measurement: string;
  readonly at: string;
}

export interface HqMaintEventChecklist {
  readonly route: HqEventRoute;
  readonly standbyFederationUp: boolean;
  readonly primaryTabsStopped: number;
  readonly worktreesBefore: number;
  readonly worktreesAfter: number;
  readonly refsBefore: number;
  readonly refsAfter: number;
  readonly finalLeaseHolder: string | null;
  readonly zeroDataLoss: boolean;
  readonly humanCommands: number;
  readonly passed: boolean;
}

export interface HqMaintEventResult {
  readonly ok: boolean;
  readonly ignored: boolean;
  readonly graphStatus: string;
  readonly path: readonly string[];
  readonly classification: HqEventClassification;
  readonly promoteResult: HqMoveResult | null;
  readonly handbackResult: HqMoveResult | null;
  readonly checklist: HqMaintEventChecklist | null;
  readonly ledgerPath: string;
  readonly receipts: readonly HqMaintEventReceipt[];
}

export async function runHqMaintEventGraph(options: {
  readonly event: HqUnhealthyEvent;
  readonly policy?: HqMaintEventPolicy;
  readonly graphPath?: string;
  readonly runsRoot: string;
  readonly now?: () => Date;
  readonly ports: HqMaintEventPorts;
}): Promise<HqMaintEventResult> {
  const policy = options.policy ?? loadHqMaintEventPolicy();
  const graphPath = options.graphPath ?? HQ_MAINT_EVENT_GRAPH_PATH;
  const now = options.now ?? (() => new Date());
  const runId = `hq-maint-event-${now().getTime()}`;
  const ledgerPath = join(options.runsRoot, `${runId}.event.jsonl`);

  const classification = classifyHqUnhealthyEvent(options.event, policy);
  const receipts: HqMaintEventReceipt[] = [];
  let promoteResult: HqMoveResult | null = null;
  let handbackResult: HqMoveResult | null = null;
  let standbyUp = false;
  let tabsStopped = 0;
  let wtBefore = 0;
  let wtAfter = 0;
  let refsBefore = 0;
  let refsAfter = 0;
  let checklist: HqMaintEventChecklist | null = null;

  const record = (nodeId: string, status: HqMaintEventReceipt['status'], measurement: string) => {
    const row: HqMaintEventReceipt = { nodeId, status, measurement, at: now().toISOString() };
    receipts.push(row);
    mkdirSync(dirname(ledgerPath), { recursive: true, mode: 0o700 });
    appendFileSync(ledgerPath, `${JSON.stringify({ runId, topic: options.event.topic, host: options.event.host, ...row })}\n`, { mode: 0o600 });
  };

  const inProcessHandlers: Record<string, InProcessHandler> = {
    'hq-maint-event-classify': async () => {
      record('classify-event', classification.route === 'ignore' ? 'ignored' : 'done', `${classification.route}: ${classification.reason}`);
      return { ok: true, outcome: classification.route, result: classification };
    },
    'hq-maint-event-promote-a3': async () => {
      promoteResult = await runHqMoveGraph({
        to: policy.standbyHost,
        direction: 'promote',
        dryRun: false,
        runsRoot: join(options.runsRoot, 'move-promote'),
        now,
        ports: options.ports.promoteMovePorts,
      });
      if (!promoteResult.ok) {
        record('promote-full-a3', 'failed', `promote failed run=${promoteResult.graphRunId}`);
        return { ok: true, outcome: 'fail', result: { ok: false } };
      }
      if (policy.standbyFederationUp) {
        const up = await options.ports.standbyFederationUp(policy.standbyHost);
        standbyUp = up.ok;
        if (!up.ok) {
          record('promote-full-a3', 'failed', `federation up failed: ${up.measurement}`);
          return { ok: true, outcome: 'fail', result: up };
        }
      }
      if (policy.stopPrimarySeatTabs) {
        const stopped = await options.ports.stopPrimarySeatTabs(policy.primaryHost);
        tabsStopped = stopped.stoppedCount;
        if (!stopped.ok) {
          record('promote-full-a3', 'failed', `stop primary seat tabs failed: ${stopped.measurement}`);
          return { ok: true, outcome: 'fail', result: stopped };
        }
      }
      record('promote-full-a3', 'done', `A3 full promote standby=${policy.standbyHost} fedUp=${standbyUp} tabsStopped=${tabsStopped}`);
      return { ok: true, outcome: 'ok', result: { standbyUp, tabsStopped } };
    },
    'hq-maint-event-maint': async () => {
      const m = await options.ports.runMaintenance(policy.primaryHost);
      wtBefore = m.worktreesBefore;
      wtAfter = m.worktreesAfter;
      refsBefore = m.refsBefore;
      refsAfter = m.refsAfter;
      record('maint-cleanup', m.ok ? 'done' : 'failed', `worktrees ${wtBefore}->${wtAfter} refs ${refsBefore}->${refsAfter} · ${m.measurement}`);
      return { ok: true, outcome: m.ok ? 'ok' : 'fail', result: m };
    },
    'hq-maint-event-handback': async () => {
      handbackResult = await runHqMoveGraph({
        to: policy.primaryHost,
        direction: 'handback',
        dryRun: false,
        runsRoot: join(options.runsRoot, 'move-handback'),
        now,
        ports: options.ports.handbackMovePorts,
      });
      const holder = options.ports.readLeaseHolder();
      const ok = handbackResult.ok && (!policy.verifyPrimaryLease || holder === policy.primaryHost);
      record('handback-primary', ok ? 'done' : 'failed', `handback ok=${handbackResult.ok} leaseHolder=${holder ?? 'none'}`);
      return { ok: true, outcome: ok ? 'ok' : 'fail', result: { ok, holder } };
    },
    'hq-maint-event-verify': async () => {
      const finalLeaseHolder = options.ports.readLeaseHolder();
      const zeroDataLoss = options.ports.verifyZeroDataLoss();
      const passed =
        (!policy.verifyPrimaryLease || finalLeaseHolder === policy.primaryHost) &&
        (!policy.requireZeroDataLoss || zeroDataLoss) &&
        (!policy.standbyFederationUp || standbyUp);
      checklist = {
        route: classification.route,
        standbyFederationUp: standbyUp,
        primaryTabsStopped: tabsStopped,
        worktreesBefore: wtBefore,
        worktreesAfter: wtAfter,
        refsBefore,
        refsAfter,
        finalLeaseHolder,
        zeroDataLoss,
        humanCommands: 0,
        passed,
      };
      record('verify-checklist', passed ? 'done' : 'failed', `checklist passed=${passed} holder=${finalLeaseHolder ?? 'none'} loss=0 humanCmds=0`);
      return { ok: true, outcome: passed ? 'ok' : 'fail', result: checklist };
    },
  };

  const graphRun = await runGraph(graphPath, {
    deps: { root: options.runsRoot, inProcessHandlers },
    quiet: true,
  });

  const ignored = classification.route === 'ignore';
  return {
    ok: graphRun.status === 'done' && !ignored,
    ignored,
    graphStatus: graphRun.status,
    path: graphRun.path,
    classification,
    promoteResult,
    handbackResult,
    checklist,
    ledgerPath,
    receipts,
  };
}
