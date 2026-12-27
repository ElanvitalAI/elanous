// LLM-SUPPLY-ACCOUNT-SELF-CHECK (P0 · 대표 12-09 07:3x) — 손·캡슐이 실제로 쓰는 LLM 계정의 소진을
// 스스로 감지해 여유 계정 임대 또는 공급자 전환을 결정한다(순수 함수 · 입출력만). 배경(칸 본문):
// 12-09 밤 minim5 캡슐이 codex default(주간 100%)로 1시간+ 돌다 변경 없이 종료(pod-died 오분류) —
// Claude OP가 third 임대로 수동 해소. 결정 근거(판독값·스킵 사유·선택 계정)는 reason 에 실려
// 원장 행으로 남는다. 계정 선택 자체는 pace 루브릭(주간 사용률 가장 낮은 계정 = pickFreeCodexAccount,
// CODEX-OAUTH-IN-VAULT)을 그대로 재사용한다 — 임대 기본 계정 = 가장 여유 있는 계정.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { stateDirSourceForChild } from '../../instance/state-dir-source.js';
import { withPrivateFileLock } from '../../nexus/api/private-file-lock.js';
import { pickFreeCodexAccount, type CodexAccountUsageRow } from '../../secret/codex-account-pick.js';
import {
  LLM_USAGE_STALE_MS,
  REFRESH_CHILD_TIMEOUT_MS,
  llmUsageCachePath,
  readLlmUsageSnapshot,
  type LlmUsageAccount,
  type LlmUsageSnapshot,
} from '../../statusline/sources/llm-usage.js';

/** 한 호스트(캡슐)가 실제로 사용 중인 계정 판독(임대 반영) — 판독 시점의 실행 중 계정 한 행. */
export interface HostAccountReading {
  readonly host: string;
  readonly provider: string;
  readonly account: string;
  /** 주간 사용률(%) · null = 관측 안 됨(낙관 전환 금지 — 행 없음). */
  readonly usedPercent: number | null;
  /** 임대(pod-oauth-lease)로 받은 계정이면 true — 판독이 임대 상태를 반영했음을 나타낸다. */
  readonly leased: boolean;
}

export type SupplySelfCheckAction =
  | { readonly kind: 'lease'; readonly provider: 'codex'; readonly to: string; readonly usedPercent: number }
  | { readonly kind: 'switch'; readonly to: string };

export interface SupplySelfCheckDecision {
  readonly host: string;
  /** `provider:account` — 소진이 관측된 사용 중 계정. */
  readonly from: string;
  readonly action: SupplySelfCheckAction;
  /** 결정 근거 원장 행용 — 판독값·스킵 사유·선택 계정을 전부 담는다. */
  readonly reason: string;
}

// 출처: #344411 — 대표 12-09 07:3x 칸 LLM-SUPPLY-ACCOUNT-SELF-CHECK 배경 실측: minim5 캡슐의 codex default 주간 사용률 100%(«호스트 계정 100% 신호») — 이 값 이상이면 소진으로 감지
export const EXHAUSTED_USED_PERCENT = 100;

/** codex 계정 전체가 막혔을 때의 공급자 전환 순서 — 칸 본문: codex→agy/claude/grok. */
export const PROVIDER_SWITCH_ORDER = ['agy', 'claude', 'grok'] as const;

/**
 * Pure: 한 호스트의 사용 계정 판독 한 행 + codex 계정 사용률 표 → 소진이면 임대/전환 결정 한 행, 아니면 null.
 * 감지는 사용률 100%(EXHAUSTED_USED_PERCENT) 신호, 선택은 pickFreeCodexAccount(가장 여유 계정 — pace 루브릭),
 * codex 여유 계정이 없으면 공급자 전환(codex→agy→claude→grok). 관측 안 됨(null)은 행 없음 — 낙관 전환 금지.
 */
export function decideAccountSelfCheck(
  reading: HostAccountReading,
  codexRows: readonly CodexAccountUsageRow[],
): SupplySelfCheckDecision | null {
  if (reading.usedPercent === null) return null;
  if (reading.usedPercent < EXHAUSTED_USED_PERCENT) return null;
  const from = `${reading.provider}:${reading.account}`;
  const pick = pickFreeCodexAccount(codexRows);
  if (pick.ok) {
    return {
      host: reading.host, from,
      action: { kind: 'lease', provider: 'codex', to: pick.account, usedPercent: pick.weeklyUsedPercent },
      reason: `${reading.host} 사용 계정 ${from} 소진(주간 ${reading.usedPercent}%) — 여유 계정 임대 ${pick.account}(주간 ${pick.weeklyUsedPercent}%)`,
    };
  }
  const to = reading.provider === 'codex'
    ? PROVIDER_SWITCH_ORDER[0]
    : (PROVIDER_SWITCH_ORDER.find(p => p !== reading.provider) ?? PROVIDER_SWITCH_ORDER[0]);
  return {
    host: reading.host, from,
    action: { kind: 'switch', to },
    reason: `${reading.host} 사용 계정 ${from} 소진(주간 ${reading.usedPercent}%) · codex 여유 계정 없음(스킵: ${pick.skipped.map(s => `${s.account}=${s.why}`).join(', ')}) — 공급자 전환 ${to}`,
  };
}

export interface LiveAccountSelfCheckTarget {
  readonly host: string;
  readonly provider: string;
  readonly account: string;
  readonly leased: boolean;
}

export interface LiveAccountSelfCheckPorts {
  readonly stateRoot?: string;
  now?(): number;
  readUsage?(): LlmUsageSnapshot | null;
  refreshUsage?(): LlmUsageSnapshot | null;
  readonly staleAfterMs?: number;
}

export interface LiveAccountSelfCheckResult {
  readonly reading: HostAccountReading;
  readonly decision: SupplySelfCheckDecision | null;
  readonly refreshed: boolean;
  readonly refreshCount: number;
  readonly stale: boolean;
  readonly snapshotTs: number | null;
}

export function isUsageSampleStale(
  snap: LlmUsageSnapshot | null,
  nowMs: number,
  staleAfterMs: number = LLM_USAGE_STALE_MS,
): boolean {
  if (!snap || !Number.isFinite(snap.ts)) return true;
  return nowMs - snap.ts > staleAfterMs;
}

function defaultReadUsage(stateRoot?: string): LlmUsageSnapshot | null {
  return readLlmUsageSnapshot(llmUsageCachePath(stateRoot));
}

function defaultRefreshUsage(stateRoot?: string): LlmUsageSnapshot | null {
  const entry = process.argv[1];
  if (entry && existsSync(entry)) {
    spawnSync(process.execPath, [entry, 'usage', 'status-cache'], {
      stdio: 'ignore',
      timeout: REFRESH_CHILD_TIMEOUT_MS,
      env: stateRoot
        ? {
            ...process.env,
            ELANOUS_STATE_DIR: stateRoot,
            ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(stateRoot),
          }
        : process.env,
    });
  }
  return defaultReadUsage(stateRoot);
}

function readingFromSnapshot(target: LiveAccountSelfCheckTarget, snap: LlmUsageSnapshot | null): HostAccountReading {
  const row = snap?.accounts.find(a => a.provider === target.provider && a.account === target.account);
  const usedPercent = row && row.status === 'ok' && typeof row.usedPercent === 'number' && Number.isFinite(row.usedPercent)
    ? row.usedPercent
    : null;
  return {
    host: target.host,
    provider: target.provider,
    account: target.account,
    usedPercent,
    leased: target.leased,
  };
}

function codexRowsFromSnapshot(snap: LlmUsageSnapshot | null): CodexAccountUsageRow[] {
  if (!snap) return [];
  return snap.accounts
    .filter((a: LlmUsageAccount) => a.provider === 'codex')
    .map((a): CodexAccountUsageRow => {
      if (a.status !== 'ok') return { account: a.account, status: { kind: 'unknown' } };
      if (typeof a.leftUsd === 'number') return { account: a.account, status: { kind: 'credit' } };
      if (typeof a.usedPercent === 'number' && Number.isFinite(a.usedPercent)) {
        return { account: a.account, status: { kind: 'subscription', weeklyUsedPercent: a.usedPercent } };
      }
      return { account: a.account, status: { kind: 'unknown' } };
    });
}

/**
 * Live wrapper around decideAccountSelfCheck: if the usage sample is stale (or missing),
 * triggers at most one fresh measurement within the same check and decides from the refreshed result.
 * Fails closed (usedPercent=null, decision=null) when measurement fails or remains stale.
 */
export function runLiveAccountSelfCheck(
  target: LiveAccountSelfCheckTarget,
  ports: LiveAccountSelfCheckPorts = {},
): LiveAccountSelfCheckResult {
  const nowMs = (ports.now ?? Date.now)();
  const staleAfterMs = ports.staleAfterMs ?? LLM_USAGE_STALE_MS;
  const readUsage = ports.readUsage ?? (() => defaultReadUsage(ports.stateRoot));
  const refreshUsage = ports.refreshUsage ?? (() => defaultRefreshUsage(ports.stateRoot));

  let snap = readUsage();
  let refreshed = false;
  let refreshCount = 0;

  if (isUsageSampleStale(snap, nowMs, staleAfterMs)) {
    refreshed = true;
    refreshCount = 1;
    try {
      const fresh = refreshUsage();
      if (fresh) {
        snap = fresh;
      }
    } catch {
      // Fail-closed: keep stale state and never remeasure repeatedly within the same check.
    }
  }

  if (isUsageSampleStale(snap, nowMs, staleAfterMs)) {
    return {
      reading: {
        host: target.host,
        provider: target.provider,
        account: target.account,
        usedPercent: null,
        leased: target.leased,
      },
      decision: null,
      refreshed,
      refreshCount,
      stale: true,
      snapshotTs: snap && Number.isFinite(snap.ts) ? snap.ts : null,
    };
  }

  const reading = readingFromSnapshot(target, snap);
  const decision = decideAccountSelfCheck(reading, codexRowsFromSnapshot(snap));
  return {
    reading,
    decision,
    refreshed,
    refreshCount,
    stale: false,
    snapshotTs: snap!.ts,
  };
}

export interface GuardianSupplyAccountsInput {
  readonly usageAt: string;
  readonly usage: ReadonlyArray<{
    readonly provider: string;
    readonly account: string;
    readonly usedPct: number | null;
  }>;
  readonly leases: ReadonlyArray<{
    readonly host: string;
    readonly provider: string;
    readonly account: string;
    readonly expiresAt: string;
  }>;
}

export interface GuardianSupplyActRow {
  readonly action: string;
  readonly target: string;
  readonly at: string;
  readonly ok: boolean;
  readonly via: 'auto';
  readonly line: string;
}

export interface GuardianSupplySelfCheckDeps {
  readonly nowMs: number;
  readonly stateRoot?: string;
  readonly accounts: GuardianSupplyAccountsInput | { readonly unobservable: string };
  readonly staleAfterMs?: number;
  readonly outcomeAfterMin?: number;
  readonly handledHosts?: ReadonlySet<string>;
  readonly recentActs?: () => readonly Pick<GuardianSupplyActRow, 'action' | 'target' | 'at' | 'ok' | 'line'>[] | undefined;
  readonly refreshUsage?: () => LlmUsageSnapshot | null;
  readonly dispatchLease?: (target: string, toAccount: string, reason: string) => { readonly ok: boolean; readonly line: string };
  readonly appendAct?: (row: GuardianSupplyActRow) => void;
}

export interface GuardianSupplySelfCheckResult {
  readonly handled: ReadonlySet<string>;
  readonly rows: readonly GuardianSupplyActRow[];
  readonly lines: readonly string[];
}

function snapshotFromGuardianAccounts(accounts: GuardianSupplyAccountsInput): LlmUsageSnapshot | null {
  const ts = Date.parse(accounts.usageAt);
  if (!Number.isFinite(ts)) return null;
  return {
    ts,
    accounts: accounts.usage.map(u => ({
      provider: (u.provider === 'openai-codex' ? 'codex' : u.provider) as LlmUsageAccount['provider'],
      account: u.account,
      usedPercent: u.usedPct,
      status: typeof u.usedPct === 'number' && Number.isFinite(u.usedPct) ? 'ok' : 'unknown',
    })),
  };
}

/**
 * Live reader of Guardian supply ticks: evaluates each active host lease against the tick's
 * usage snapshot (refreshing at most once if stale, failing closed otherwise) and writes a
 * lease-transition row when an account is exhausted.
 */
export function runGuardianSupplyAccountSelfCheck(deps: GuardianSupplySelfCheckDeps): GuardianSupplySelfCheckResult {
  const handled = new Set<string>();
  const rows: GuardianSupplyActRow[] = [];
  const lines: string[] = [];
  if ('unobservable' in deps.accounts || deps.accounts.leases.length === 0) {
    return { handled, rows, lines };
  }
  const accounts = deps.accounts;
  const run = (): GuardianSupplySelfCheckResult => {
    const tickSnapshot = snapshotFromGuardianAccounts(accounts);
    let cachedRefresh: LlmUsageSnapshot | null | undefined;
    const refreshOnce = (): LlmUsageSnapshot | null => {
      if (cachedRefresh !== undefined) return cachedRefresh;
      cachedRefresh = deps.refreshUsage ? deps.refreshUsage() : defaultRefreshUsage(deps.stateRoot);
      return cachedRefresh;
    };
    const at = new Date(deps.nowMs).toISOString();
    const windowMs = Math.max(0, deps.outcomeAfterMin ?? 0) * 60_000;
    const acts = deps.recentActs?.() ?? [];

    for (const lease of accounts.leases) {
      if (deps.handledHosts?.has(lease.host) || handled.has(lease.host)) continue;
      const expMs = Date.parse(lease.expiresAt);
      if (!Number.isFinite(expMs) || expMs <= deps.nowMs) continue;
      if (
        windowMs > 0 &&
        acts.some(
          a =>
            (a.action === 'account-lease' || a.action === 'account-switch') &&
            a.target === lease.host &&
            deps.nowMs - Date.parse(a.at) < windowMs,
        )
      ) {
        continue;
      }

      const provider = lease.provider === 'openai-codex' ? 'codex' : lease.provider;
      const res = runLiveAccountSelfCheck(
        { host: lease.host, provider, account: lease.account, leased: true },
        {
          stateRoot: deps.stateRoot,
          now: () => deps.nowMs,
          staleAfterMs: deps.staleAfterMs,
          readUsage: () => cachedRefresh ?? tickSnapshot,
          refreshUsage: refreshOnce,
        },
      );
      if (!res.decision) continue;

      handled.add(lease.host);
      if (res.decision.action.kind === 'lease') {
        let ok = true;
        let doorLine = '';
        if (deps.dispatchLease) {
          try {
            const dispatched = deps.dispatchLease(lease.host, res.decision.action.to, res.decision.reason);
            ok = dispatched.ok;
            doorLine = dispatched.line;
          } catch (err) {
            ok = false;
            doorLine = err instanceof Error ? err.message : String(err);
          }
        }
        const line = `llm-account-self-check detectedAt=${at} ${res.decision.from} -> ${res.decision.action.provider}:${res.decision.action.to} | ${res.decision.reason}${doorLine ? ` | ${doorLine}` : ''}`;
        const row: GuardianSupplyActRow = { action: 'account-lease', target: lease.host, at, ok, via: 'auto', line };
        deps.appendAct?.(row);
        rows.push(row);
        lines.push(line);
      } else {
        const line = `llm-account-self-check detectedAt=${at} ${res.decision.from} -> ${res.decision.action.to} | ${res.decision.reason}`;
        const row: GuardianSupplyActRow = { action: 'account-switch', target: lease.host, at, ok: true, via: 'auto', line };
        deps.appendAct?.(row);
        rows.push(row);
        lines.push(line);
      }
    }
    return { handled, rows, lines };
  };

  if (deps.stateRoot) {
    return withPrivateFileLock(
      join(deps.stateRoot, 'loop-agents', 'guardian', 'account-self-check.lock'),
      run,
      'guardian.account-self-check',
    );
  }
  return run();
}

export interface CapsuleTerminationRecord {
  readonly capsuleId: string;
  readonly host: string; readonly at: string;
  /** True when the capsule ended without repository/file changes. */
  readonly unchanged: boolean;
  readonly provider?: string;
  readonly account?: string;
}

export interface TerminationSpikePolicy {
  readonly windowMin: number;
  readonly minCount: number;
  readonly baselineCount: number;
  readonly spikeRatio: number;
}

export interface TerminationSpikeVerdict {
  readonly spike: boolean;
  readonly unchangedCount: number;
  readonly totalCount: number;
  readonly hosts: readonly string[];
  readonly reason: string;
}

/**
 * Pure: detect a spike in capsule terminations without changes within the configured window.
 * Invalid or future timestamps are ignored so missing/corrupt records never count as healthy or trigger false spikes.
 */
export function detectNoChangeTerminationSpike(
  records: readonly CapsuleTerminationRecord[],
  nowMs: number,
  policy: TerminationSpikePolicy,
): TerminationSpikeVerdict {
  const windowMs = Math.max(1, policy.windowMin) * 60_000;
  const startMs = nowMs - windowMs;
  let totalCount = 0;
  let unchangedCount = 0;
  const hostSet = new Set<string>();
  for (const r of records) {
    const t = Date.parse(r.at);
    if (!Number.isFinite(t) || t < startMs || t > nowMs) continue;
    totalCount++;
    if (r.unchanged) {
      unchangedCount++;
      if (r.host) hostSet.add(r.host);
    }
  }
  const threshold = Math.max(policy.minCount, Math.ceil(policy.baselineCount * policy.spikeRatio));
  const spike = unchangedCount >= threshold && policy.minCount > 0;
  const hosts = [...hostSet].sort();
  const reason = spike
    ? `캡슐 변경 없이 종료 급증 (${unchangedCount}/${totalCount}건, ${policy.windowMin}분 창, 기준 ${threshold}건, 호스트 ${hosts.join(',') || 'unknown'})`
    : `캡슐 변경 없이 종료 정상 (${unchangedCount}/${totalCount}건, 기준 ${threshold}건)`;
  return { spike, unchangedCount, totalCount, hosts, reason };
}
