/**
 * HQ-MAINT-EVENT-TRIGGER (0.4.3 P0 · GUARDIAN):
 * Event-driven HQ unhealthy / maint-drill transfer, maintenance, and handback orchestrator
 * (`graphs/hq/maint-event.yaml`, `graphs/triggers/hq-unhealthy.yaml`, `graphs/policies/hq-maint-event.yaml`).
 * Reuses `HQ-MOVE-AS-GRAPH` (`runHqMoveGraph`) for full A3 promote and primary handback.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import type { InProcessHandler } from '../graph-runner/in-process-registry.js';
import { runGraph } from '../graph-runner/runner.js';
import { triggerEventLedgerPath } from '../loops/trigger-events.js';
import { defaultPromoteRunner, localPromoteRunner, runHqMoveGraph, type HqMovePorts, type HqMoveResult, type PromoteRunner } from './promote.js';
import { maintainHqRepo } from './repo-maintenance.js';

const repoRoot = resolve(import.meta.dir, '../..');
export const HQ_MAINT_EVENT_POLICY_PATH = resolve(repoRoot, 'graphs/policies/hq-maint-event.yaml');
export const HQ_MAINT_EVENT_GRAPH_PATH = resolve(repoRoot, 'graphs/hq/maint-event.yaml');
export const HQ_UNHEALTHY_TRIGGER_PATH = resolve(repoRoot, 'graphs/triggers/hq-unhealthy.yaml');
export const HQ_MAINT_EVENT_RECEIPT_REL = join('loops', 'hq-maint-event.jsonl');

export function hqMaintEventReceiptPath(stateRoot: string): string {
  return join(stateRoot, HQ_MAINT_EVENT_RECEIPT_REL);
}

export interface HqMaintEventPolicy {
  readonly owner: string;
  readonly scope: string;
  readonly topic: string;
  readonly primaryHost: string;
  readonly standbyHost: string;
  readonly drillMarker: string;
  readonly arbiterConfirmCount: number;
  readonly maxBlipConsecutive?: number;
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
  const maxBlipConsecutive =
    typeof em.max_blip_consecutive === 'number' && Number.isInteger(em.max_blip_consecutive) && em.max_blip_consecutive >= 0
      ? em.max_blip_consecutive
      : null;
  if (maxBlipConsecutive === null) errors.push('emergency.max_blip_consecutive must be a non-negative integer');
  if (arbiterConfirmCount !== null && maxBlipConsecutive !== null && maxBlipConsecutive >= arbiterConfirmCount) {
    errors.push('emergency.max_blip_consecutive must be less than emergency.arbiter_confirm_count');
  }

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
      maxBlipConsecutive: maxBlipConsecutive!,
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
  const maxBlip = policy.maxBlipConsecutive ?? 0;
  if (count <= maxBlip) {
    return {
      route: 'ignore',
      reason: `unmarked transient blip (confirms=${count} <= max_blip_consecutive=${maxBlip}) -> 0 promotions`,
    };
  }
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
  readonly promoteMovePorts?: Partial<HqMovePorts>;
  readonly handbackMovePorts?: Partial<HqMovePorts>;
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
  /** 무손실 검증 — 측정 문구를 함께 반환한다 (관측 원문 그대로 남긴다). */
  readonly verifyZeroDataLoss: () => boolean | { ok: boolean; measurement: string };
}

function parseBoolField(v: unknown): boolean | undefined {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const low = v.trim().toLowerCase();
    if (low === 'true' || low === '1') return true;
    if (low === 'false' || low === '0') return false;
  }
  return undefined;
}

function parseNumberField(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export function parseHqUnhealthyTriggerRow(row: Record<string, unknown>, fallbackHost: string): HqUnhealthyEvent | null {
  const topic = typeof row.topic === 'string' ? row.topic.trim() : '';
  if (topic !== 'hq.unhealthy') return null;
  const host = typeof row.host === 'string' && row.host.trim() ? row.host.trim() : fallbackHost;
  const marker = typeof row.marker === 'string' && row.marker.trim() ? row.marker.trim() : undefined;
  const primaryProbeFailed = parseBoolField(row.primaryProbeFailed ?? row.primary_probe_failed);
  const peerDetected = parseBoolField(row.peerDetected ?? row.peer_detected);
  const arbiterConfirmedCount = parseNumberField(row.arbiterConfirmedCount ?? row.arbiter_confirmed_count);
  const reason = typeof row.reason === 'string' && row.reason.trim() ? row.reason.trim() : undefined;
  return {
    topic,
    host,
    ...(marker !== undefined ? { marker } : {}),
    ...(primaryProbeFailed !== undefined ? { primaryProbeFailed } : {}),
    ...(peerDetected !== undefined ? { peerDetected } : {}),
    ...(arbiterConfirmedCount !== undefined ? { arbiterConfirmedCount } : {}),
    ...(reason !== undefined ? { reason } : {}),
  };
}

export function readLatestHqUnhealthyEvent(
  stateRoot: string,
  fallbackHost?: string,
): { event: HqUnhealthyEvent; eventId?: string; at?: string } | null {
  const path = triggerEventLedgerPath(stateRoot);
  if (!existsSync(path)) return null;
  const policyHost = fallbackHost ?? loadHqMaintEventPolicy().primaryHost;
  const lines = readFileSync(path, 'utf8').split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const raw = lines[i]?.trim();
    if (!raw) continue;
    try {
      const row = JSON.parse(raw) as Record<string, unknown>;
      const event = parseHqUnhealthyTriggerRow(row, policyHost);
      if (event) {
        const eventId = typeof row.id === 'string' ? row.id : undefined;
        const at = typeof row.at === 'string' ? row.at : undefined;
        return { event, ...(eventId ? { eventId } : {}), ...(at ? { at } : {}) };
      }
    } catch { /* ignore malformed lines */ }
  }
  return null;
}

function dryRunMovePorts(): HqMovePorts {
  return {
    preflight: (ctx) => ({ ok: true, measurement: `dry-run: preflight ${ctx.direction} -> ${ctx.to}` }),
    finalSync: (ctx) => ({ ok: true, measurement: `dry-run: final-sync -> ${ctx.to}` }),
    leaseSwitch: (ctx) => ({ ok: true, measurement: `dry-run: lease-switch -> ${ctx.to}` }),
    promoteServices: (ctx) => ({ ok: true, measurement: `dry-run: promote-services -> ${ctx.to}` }),
    verify: (ctx) => ({ ok: true, measurement: `dry-run: verify -> ${ctx.to}` }),
    reconcileDevices: (ctx) => ({ ok: true, measurement: `Would reconcile temporary devices on ${ctx.to}` }),
    rollback: (ctx) => ({ ok: true, measurement: `dry-run: rollback ${ctx.to}` }),
  };
}

export function defaultHqMaintEventPorts(opts: {
  readonly dryRun?: boolean;
  readonly policy?: HqMaintEventPolicy;
  readonly hqRoot?: string;
  readonly runner?: PromoteRunner;
} = {}): HqMaintEventPorts {
  const policy = opts.policy ?? loadHqMaintEventPolicy();
  const dryRun = opts.dryRun ?? true;
  if (dryRun) {
    const dryPorts = dryRunMovePorts();
    return {
      promoteMovePorts: dryPorts,
      handbackMovePorts: dryPorts,
      standbyFederationUp: (h) => ({ ok: true, measurement: `dry-run: would run federation up on ${h}` }),
      stopPrimarySeatTabs: (h) => ({ ok: true, stoppedCount: 0, measurement: `dry-run: would stop primary seat tabs on ${h}` }),
      runMaintenance: (h) => {
        if (opts.hqRoot) {
          try {
            const m = maintainHqRepo({ root: opts.hqRoot, apply: false });
            return {
              ok: true,
              // 출처: #41848 결함 ② — dry-run 도 실측값을 쓴다 (하드코딩 0 금지).
              // #41848/TC #267097: 로컬 root 계측은 로컬 시뮬레이션 값임을 명시 — 호스트 ${h} 실측이 아니다.
              worktreesBefore: m.before.worktrees,
              worktreesAfter: m.after.worktrees,
              refsBefore: m.before.refs,
              refsAfter: m.after.refs,
              measurement: `dry-run: repo-maintenance simulated on local root ${opts.hqRoot} (not measured on ${h}; refs=${m.before.refs}, packs=${m.before.packs}, worktrees=${m.before.worktrees})`,
            };
          } catch { /* fall through to pure dry-run measurement */ }
        }
        return {
          ok: true,
          worktreesBefore: 0,
          worktreesAfter: 0,
          refsBefore: 0,
          refsAfter: 0,
          measurement: `dry-run: would run worktree/ref maintenance on ${h}`,
        };
      },
      readLeaseHolder: () => policy.primaryHost,
      verifyZeroDataLoss: () => true,
    };
  }
  // #41848 감사 정정: 관측 포트(federation up · els ls · 무손실 sqlite3)는 host 인자를 존중해야 한다.
  // localPromoteRunner()는 host를 무시하므로 «원격 실측»이 로컬 실행으로 둔갑한다 — defaultPromoteRunner()
  // (ssh)를 관측 기본으로 쓰고, 로컬 러너를 명시적으로 넘긴 경우(스탠바이 자기승격 문맥)에만 로컬 관측을
  // 허용하되 federation·무손실 관문은 fail-closed 로 막는다(관측 없는 성공 영수 금지).
  const runner = opts.runner ?? defaultPromoteRunner();
  const observationRunnerIsLocal = runner.local === true || runner === localPromoteRunner();
  const fenceRunner = observationRunnerIsLocal ? defaultPromoteRunner() : runner;
  return {
    standbyFederationUp: (h) => {
      if (observationRunnerIsLocal) {
        // 관측 러너가 로컬이면 «원격 federation up 실측» 을 보증할 수 없다 — fail-closed.
        return { ok: false, measurement: `federation up on ${h}: NOT MEASURED — local runner cannot verify remote federation (fail-closed)` };
      }
      const r = runner.run(h, 'elanous federation up --dry-run');
      return { ok: r.status === 0, measurement: r.status === 0 ? `federation up ok on ${h}` : `federation up failed rc=${r.status}: ${r.stderr.trim().slice(0, 200)}` };
    },
    // ELS-OP-CLOSE-TAB 경계: 원격 무인 close-tab은 서버가 거부한다. 팬스는 promote 그래프의
    // lease-switch가 부팅아웃으로 수행하므로, 이 관문은 전송후 실측 관측만 한다 — 살아 있는
    // 좌석 탭이 남아 있거나 서버에 접근할 수 없으면 팬스를 증명할 수 없어 fail-closed.
    stopPrimarySeatTabs: (h) => {
      // 팬스 관측은 host 를 존중하는 러너로: 로컬 러너 문맥에서는 ssh 러너가 대신 관측한다.
      const r = fenceRunner.run(h, 'elanous els ls --json');
      if (r.status !== 0) {
        return { ok: false, stoppedCount: 0, measurement: `primary fencing NOT MEASURED on ${h}: els ls failed (rc=${r.status}); unreachable is not proof of fencing` };
      }
      let live: Array<{ seat: string | null; state: string; tab?: string }> = [];
      try {
        live = (JSON.parse(r.stdout) as { panes: Array<{ seat: string | null; state: string; tab?: string }> }).panes.filter((p) => p.state !== 'exited' && p.seat);
      } catch (e) {
        return { ok: false, stoppedCount: 0, measurement: `primary els ls output unparseable on ${h}: ${e instanceof Error ? e.message : String(e)}` };
      }
      const tabs = [...new Set(live.map((p) => p.tab).filter((t): t is string => !!t))];
      if (tabs.length > 0) {
        return { ok: false, stoppedCount: 0, measurement: `primary not fenced on ${h}: ${tabs.length} live seat tab(s) remain (${tabs.slice(0, 5).join(', ')})` };
      }
      return { ok: true, stoppedCount: 0, measurement: `primary fenced on ${h}: 0 live seat tabs after lease-switch bootout` };
    },
    runMaintenance: (h) => {
      // #41848 결함 (TC #267097): runMaintenance가 host 인자 h를 무시하고 로컬 파일시스템 repo를
      // 정비한 뒤 «원격 성공»으로 보고했다. 정비는 promote 러너(run)을 경유해 대상 호스트에서
      // 실행해야 하며, 관측 러너가 로컬이면 원격 실측을 보증할 수 없어 fail-closed 한다.
      if (observationRunnerIsLocal) {
        return {
          ok: false,
          worktreesBefore: 0,
          worktreesAfter: 0,
          refsBefore: 0,
          refsAfter: 0,
          measurement: `repo-maintenance NOT MEASURED on ${h}: local runner cannot run remote host maintenance (fail-closed)`,
        };
      }
      // 원격 실행: `elanous hq repo-maintenance --json`을 대상 호스트에서 실행해 계측값을 받는다.
      // apply 모드에서 dry측정(apply:false)과 적용(apply:true) 두 번의 실측을 수행한다.
      const runRemote = (apply: boolean): { status: number | null; stdout: string; stderr: string } => {
        const r = runner.run(h, `elanous hq repo-maintenance --json${apply ? ' --apply' : ''}`);
        return { status: r.status, stdout: r.stdout, stderr: r.stderr };
      };
      const parseRemote = (out: string): {
        ok: boolean; worktreesBefore: number; worktreesAfter: number;
        refsBefore: number; refsAfter: number; measurement: string;
      } | null => {
        // CLI는 RepoMaintenanceResult JSON 한 줄을 낸다 — before/after에서 계측값을 추출한다.
        try {
          const doc = JSON.parse(out) as {
            outcome?: string; repo?: string;
            before?: { packs?: number; refs?: number; worktrees?: number };
            after?: { packs?: number; refs?: number; worktrees?: number };
          };
          if (!doc.before || !doc.after) return null;
          const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
          return {
            ok: doc.outcome === 'applied' || doc.outcome === 'dry-run',
            worktreesBefore: n(doc.before.worktrees),
            worktreesAfter: n(doc.after.worktrees),
            refsBefore: n(doc.before.refs),
            refsAfter: n(doc.after.refs),
            measurement: `repo-maintenance ${doc.outcome ?? 'unknown'} on ${h} (repo=${doc.repo ?? 'unknown'})`,
          };
        } catch {
          return null;
        }
      };
      let dryParsed: ReturnType<typeof parseRemote> = null;
      let mParsed: ReturnType<typeof parseRemote> = null;
      let failure: string | null = null;
      try {
        const dry = runRemote(false);
        if (dry.status !== 0) throw new Error(`remote repo-maintenance (measure) failed rc=${dry.status}: ${dry.stderr.trim().slice(0, 200)}`);
        dryParsed = parseRemote(dry.stdout);
        if (!dryParsed) throw new Error(`remote repo-maintenance output unparseable on ${h}`);
        const applied = runRemote(true);
        if (applied.status !== 0) throw new Error(`remote repo-maintenance (apply) failed rc=${applied.status}: ${applied.stderr.trim().slice(0, 200)}`);
        mParsed = parseRemote(applied.stdout);
        if (!mParsed) throw new Error(`remote repo-maintenance (apply) output unparseable on ${h}`);
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
      }
      if (!dryParsed || !mParsed || failure) {
        return {
          ok: false,
          worktreesBefore: dryParsed?.worktreesBefore ?? 0,
          worktreesAfter: mParsed?.worktreesAfter ?? 0,
          refsBefore: dryParsed?.refsBefore ?? 0,
          refsAfter: mParsed?.refsAfter ?? 0,
          measurement: `repo-maintenance FAILED on ${h}: ${failure ?? 'no measurement'}`,
        };
      }
      return {
        ok: true,
        // 출처: #41848 감사 정정 — worktreesBefore/After 는 worktree 실측(worktree list --porcelain 블록,
        // bare 자기 블록 제외)에서 온다. refs 는 refsBefore/After 필드로 전달 (이전엔 ref 수를 대입).
        // 값은 대상 호스트에서 `elanous hq repo-maintenance --json` 으로 실측한 before/after다.
        worktreesBefore: dryParsed.worktreesBefore,
        worktreesAfter: mParsed.worktreesAfter,
        refsBefore: mParsed.refsBefore,
        refsAfter: mParsed.refsAfter,
        measurement: `${mParsed.measurement} (refs ${mParsed.refsBefore}->${mParsed.refsAfter}, worktrees ${dryParsed.worktreesBefore}->${mParsed.worktreesAfter})`,
      };
    },
    readLeaseHolder: () => runner.lease().holder,
    // A1 final sync 무손실 관문: 이사 직전 홈의 messages.db 최대 mail id와 정비·복귀 후 최종 홀더의
    // 최대 mail id를 모두 직접 읽어 비교한다 (사람 판독 0 — sqlite3 실측).
    verifyZeroDataLoss: () => {
      const read = (host: string): { ok: boolean; maxId: string } => {
        // 로컬 러너로는 «원격 무손실 실측» 이 성립하지 않는다 — 같은 로컬 db 를 두 번 읽는 가짜 parity 이므로 fail-closed.
        const r = fenceRunner.run(host, 'python3 -c "import sqlite3,os; p=os.path.expanduser(\'~/.elanous-hqstate/msg/messages.db\'); con=sqlite3.connect(p); row=con.execute(\'select coalesce(max(id),0) from messages\').fetchone(); print(\'max_id=\'+str(row[0]))"');
        const m = /max_id=(\d+)/.exec(r.stdout);
        return { ok: r.status === 0 && !!m, maxId: m?.[1] ?? 'unavailable' };
      };
      const home = read(policy.primaryHost);
      const standby = read(policy.standbyHost);
      const ok = home.ok && standby.ok && home.maxId === standby.maxId;
      return { ok, measurement: `home=${home.maxId} standby=${standby.maxId}${ok ? ' (parity)' : ' (MISMATCH)'}` };
    },
  };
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
  readonly dryRun?: boolean;
  readonly ports?: HqMaintEventPorts;
  readonly receiptLedgerPath?: string;
  readonly window?: string;
  readonly stage?: string;
  readonly eventId?: string;
}): Promise<HqMaintEventResult> {
  const policy = options.policy ?? loadHqMaintEventPolicy();
  const graphPath = options.graphPath ?? HQ_MAINT_EVENT_GRAPH_PATH;
  const now = options.now ?? (() => new Date());
  const dryRun = options.dryRun ?? (options.ports ? false : true);
  const ports = options.ports ?? defaultHqMaintEventPorts({ dryRun, policy });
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
        dryRun,
        runsRoot: join(options.runsRoot, 'move-promote'),
        now,
        ...(ports.promoteMovePorts ? { ports: ports.promoteMovePorts } : {}),
      });
      if (!promoteResult.ok) {
        record('promote-full-a3', 'failed', `promote failed run=${promoteResult.graphRunId}`);
        return { ok: true, outcome: 'fail', result: { ok: false } };
      }
      if (policy.standbyFederationUp) {
        const up = await ports.standbyFederationUp(policy.standbyHost);
        standbyUp = up.ok;
        if (!up.ok) {
          record('promote-full-a3', 'failed', `federation up failed: ${up.measurement}`);
          return { ok: true, outcome: 'fail', result: up };
        }
      }
      if (policy.stopPrimarySeatTabs) {
        const stopped = await ports.stopPrimarySeatTabs(policy.primaryHost);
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
      const m = await ports.runMaintenance(policy.primaryHost);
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
        dryRun,
        runsRoot: join(options.runsRoot, 'move-handback'),
        now,
        ...(ports.handbackMovePorts ? { ports: ports.handbackMovePorts } : {}),
      });
      const holder = ports.readLeaseHolder();
      const ok = handbackResult.ok && (!policy.verifyPrimaryLease || holder === policy.primaryHost);
      record('handback-primary', ok ? 'done' : 'failed', `handback ok=${handbackResult.ok} leaseHolder=${holder ?? 'none'}`);
      return { ok: true, outcome: ok ? 'ok' : 'fail', result: { ok, holder } };
    },
    'hq-maint-event-verify': async () => {
      const finalLeaseHolder = ports.readLeaseHolder();
      const zdlRaw = await ports.verifyZeroDataLoss();
      const zdlResult = typeof zdlRaw === 'boolean' ? { ok: zdlRaw, measurement: 'unmeasured' } : zdlRaw;
      const zeroDataLoss = zdlResult.ok;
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
      record('verify-checklist', passed ? 'done' : 'failed', `checklist passed=${passed} holder=${finalLeaseHolder ?? 'none'} loss=${zeroDataLoss ? 0 : 'X'} (${zdlResult.measurement}) humanCmds=0`);
      return { ok: true, outcome: passed ? 'ok' : 'fail', result: checklist };
    },
  };

  const graphRun = await runGraph(graphPath, {
    deps: { root: options.runsRoot, inProcessHandlers },
    quiet: true,
  });

  const ignored = classification.route === 'ignore';
  const ok = graphRun.status === 'done' && !ignored;
  if (options.receiptLedgerPath) {
    mkdirSync(dirname(options.receiptLedgerPath), { recursive: true, mode: 0o700 });
    const summaryRow = {
      at: now().toISOString(),
      runId,
      ...(options.window ? { window: options.window } : {}),
      ...(options.stage ? { stage: options.stage } : {}),
      ...(options.eventId ? { eventId: options.eventId } : {}),
      topic: options.event.topic,
      host: options.event.host,
      route: classification.route,
      ok,
      ignored,
      dryRun,
      graphStatus: graphRun.status,
      path: graphRun.path,
      checklist,
      ledgerPath,
    };
    appendFileSync(options.receiptLedgerPath, `${JSON.stringify(summaryRow)}\n`, { mode: 0o600 });
  }
  return {
    ok,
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

export interface HqMaintEventContextResult extends HqMaintEventResult {
  readonly outcome: HqEventRoute | 'fail';
  readonly dryRun: boolean;
  readonly receiptLedgerPath: string;
  readonly window?: string;
  readonly eventId?: string;
}

interface GraphTriggerContextFile {
  readonly input?: {
    readonly window?: string;
    readonly stage?: string;
    readonly vars?: { readonly stateRoot?: string };
  };
}

function readTriggerContextFile(path?: string): GraphTriggerContextFile | null {
  const target = path ?? process.env.ELANOUS_GRAPH_CONTEXT;
  if (!target || !existsSync(target)) return null;
  try { return JSON.parse(readFileSync(target, 'utf8')) as GraphTriggerContextFile; }
  catch { return null; }
}

export async function runHqMaintEventFromTriggerContext(opts: {
  readonly fromTrigger?: boolean;
  readonly stateRoot?: string;
  readonly dryRun?: boolean;
  readonly apply?: boolean;
  readonly window?: string;
  readonly stage?: string;
  readonly contextPath?: string;
  readonly policyPath?: string;
  readonly eventOverride?: Partial<HqUnhealthyEvent>;
  readonly ports?: HqMaintEventPorts;
  readonly now?: () => Date;
} = {}): Promise<HqMaintEventContextResult> {
  const ctx = readTriggerContextFile(opts.contextPath);
  const stateRoot = opts.stateRoot ?? ctx?.input?.vars?.stateRoot ?? effectiveInstanceRoot();
  const window = opts.window ?? ctx?.input?.window;
  const stage = opts.stage ?? ctx?.input?.stage;
  const policy = loadHqMaintEventPolicy(opts.policyPath);
  const dryRun = opts.dryRun === true ? true : (stage === 'shadow' && !opts.apply) ? true : !opts.apply;

  let eventId: string | undefined;
  let baseEvent: HqUnhealthyEvent | null = null;
  if (opts.fromTrigger || !opts.eventOverride) {
    const latest = readLatestHqUnhealthyEvent(stateRoot, policy.primaryHost);
    if (latest) {
      baseEvent = latest.event;
      eventId = latest.eventId;
    }
  }
  const marker = opts.eventOverride?.marker ?? baseEvent?.marker;
  const primaryProbeFailed = opts.eventOverride?.primaryProbeFailed ?? baseEvent?.primaryProbeFailed;
  const peerDetected = opts.eventOverride?.peerDetected ?? baseEvent?.peerDetected;
  const arbiterConfirmedCount = opts.eventOverride?.arbiterConfirmedCount ?? baseEvent?.arbiterConfirmedCount;
  const reason = opts.eventOverride?.reason ?? baseEvent?.reason;
  const event: HqUnhealthyEvent = {
    topic: opts.eventOverride?.topic ?? baseEvent?.topic ?? policy.topic,
    host: opts.eventOverride?.host ?? baseEvent?.host ?? policy.primaryHost,
    ...(marker ? { marker } : {}),
    ...(primaryProbeFailed !== undefined ? { primaryProbeFailed } : {}),
    ...(peerDetected !== undefined ? { peerDetected } : {}),
    ...(arbiterConfirmedCount !== undefined ? { arbiterConfirmedCount } : {}),
    ...(reason ? { reason } : {}),
  };

  const receiptLedgerPath = hqMaintEventReceiptPath(stateRoot);
  const runsRoot = join(stateRoot, 'loops', 'hq-maint-event-runs');
  const result = await runHqMaintEventGraph({
    event,
    policy,
    runsRoot,
    dryRun,
    ...(opts.ports ? { ports: opts.ports } : {}),
    receiptLedgerPath,
    ...(window ? { window } : {}),
    ...(stage ? { stage } : {}),
    ...(eventId ? { eventId } : {}),
    ...(opts.now ? { now: opts.now } : {}),
  });
  const outcome: HqEventRoute | 'fail' = result.ok || result.ignored ? result.classification.route : 'fail';
  return {
    ...result,
    outcome,
    dryRun,
    receiptLedgerPath,
    ...(window ? { window } : {}),
    ...(eventId ? { eventId } : {}),
  };
}

export function formatHqMaintEventResult(r: HqMaintEventContextResult): string {
  const mode = r.dryRun ? 'dry-run' : 'apply';
  const check = r.checklist ? `passed=${r.checklist.passed} holder=${r.checklist.finalLeaseHolder ?? 'none'} humanCmds=${r.checklist.humanCommands}` : 'no-transfer';
  return `hq maint-event (${mode}) · outcome=${r.outcome} · ok=${r.ok} · ignored=${r.ignored} · ${check} · receipt=${r.receiptLedgerPath}`;
}
