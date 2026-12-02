/**
 * DOC-DEPLOY-PARITY (0.4.12): 문서/코드/실배포 identity 고정 대조표.
 *
 * 게시 완료 시점(runId + deploymentId + docDigest + artifactDigest 고정, 동일 relay URL)에
 * 실배포를 독립 관측한다 — 컨테이너 · 리스닝 포트 · 실DB 스키마 · 실엔드포인트.
 * 같은 선언을 기대/실제로 복제하지 않는다: declared 는 문서/seal receipt 에서,
 * observed 는 실배포 프로브/런타임에서만 온다.
 */

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type ParityDimension = 'container' | 'port' | 'db-schema' | 'endpoint';
export type ParityRowStatus = 'match' | 'mismatch' | 'unmeasured_required' | 'observed-only';

export interface DeploymentParityIdentity {
  readonly runId: string;
  readonly artifactDigest: string;
  readonly publicUrl: string;
  readonly deploymentId?: string;
  readonly docDigest?: string | null;
}

export interface ParityRow {
  readonly dimension: ParityDimension;
  /** 문서/선언에서 온 기대값 (없으면 null — 복제 금지). */
  readonly declared: string | null;
  /** 실배포 독립 관측값 (관측 실패/부재면 null). */
  readonly observed: string | null;
  readonly status: ParityRowStatus;
  readonly declaredSource: 'seal-or-doc' | 'none';
  readonly observedSource: 'live-runtime' | 'relay-probe';
}

export interface DeploymentParityTable {
  readonly identity: DeploymentParityIdentity;
  readonly rows: readonly ParityRow[];
  readonly mismatch: number;
  readonly unmeasuredRequired: number;
  readonly pass: boolean;
}

/** 문서/receipt 쪽 선언 (모두 optional — 없는 차원은 observed-only 로 기록). */
export interface ParityDeclarations {
  readonly container?: string | null;
  readonly port?: number | null;
  readonly dbSchema?: string | null;
  readonly endpoint?: string | null;
}

/** 실배포에서 독립 관측한 원시값. */
export interface ParityObservations {
  readonly containerPid: number | null;
  readonly listeningPort: number | null;
  readonly dbSchema: string | null;
  readonly endpointStatus: number | null;
}

function row(
  dimension: ParityDimension,
  declared: string | null,
  observed: string | null,
  observedSource: 'live-runtime' | 'relay-probe',
): ParityRow {
  const declaredSource = declared === null ? 'none' : 'seal-or-doc';
  if (declared === null) return { dimension, declared, observed, status: 'observed-only', declaredSource, observedSource };
  if (observed === null) return { dimension, declared, observed, status: 'unmeasured_required', declaredSource, observedSource };
  return {
    dimension,
    declared,
    observed,
    status: declared === observed ? 'match' : 'mismatch',
    declaredSource,
    observedSource,
  };
}

export function buildDeploymentParityTable(
  identity: DeploymentParityIdentity,
  declared: ParityDeclarations,
  observed: ParityObservations,
): DeploymentParityTable {
  const rows: ParityRow[] = [
    row(
      'container',
      declared.container ?? null,
      observed.containerPid === null ? null : `bun-sandbox:pid=${observed.containerPid}`,
      'live-runtime',
    ),
    row(
      'port',
      declared.port === null || declared.port === undefined ? null : String(declared.port),
      observed.listeningPort === null ? null : String(observed.listeningPort),
      'live-runtime',
    ),
    row('db-schema', declared.dbSchema ?? null, observed.dbSchema, 'relay-probe'),
    row(
      'endpoint',
      declared.endpoint ?? null,
      observed.endpointStatus === null ? null : `HTTP ${observed.endpointStatus}`,
      'relay-probe',
    ),
  ];
  const mismatch = rows.filter((r) => r.status === 'mismatch').length;
  const unmeasuredRequired = rows.filter((r) => r.status === 'unmeasured_required').length;
  return {
    identity,
    rows,
    mismatch,
    unmeasuredRequired,
    pass: mismatch === 0 && unmeasuredRequired === 0,
  };
}

/** 실배포 프로브 시그니처 — dynamic-app-publish 게시 완료 시점에 주입된다. */
export interface ParityProbeDeps {
  /** 실제 relay 공개 URL 로 프로브 (독립 관측). */
  fetchEndpoint(url: string): Promise<number | null>;
  /** 실DB 스키마 관측 (예: /api/schema). 실패하면 null → unmeasured_required. */
  fetchDbSchema(url: string): Promise<string | null>;
}

/**
 * #37983 mustFix: parity 관측 fetch 에 마감이 없어 매달릴 수 있다.
 * 프로브 마감은 이 이름 상수 하나로 고정한다 (출처: PR #37983 리뷰).
 */
export const PARITY_PROBE_TIMEOUT_MS = 5_000; // not-policy: bounded live relay probe timeout (#37983 review)

/**
 * 실배포(relay 공개 URL) 프로브 묶음. AbortSignal.timeout 으로 마감을 건다 —
 * 시간 초과/실패는 null 로 강등되어 unmeasured 로 기록되고 게시는 계속된다.
 */
export function relayParityProbes(timeoutMs: number = PARITY_PROBE_TIMEOUT_MS): ParityProbeDeps {
  return {
    fetchEndpoint: async (url: string) => {
      const probe = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
      return probe ? probe.status : null;
    },
    fetchDbSchema: async (url: string) => {
      const probe = await fetch(url.replace(/\/$/u, '') + '/api/schema', { signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
      if (!probe || probe.status !== 200) return null;
      const text = await probe.text().catch(() => null);
      return text && text.length > 0 ? text : null;
    },
  };
}

export async function observeDeploymentParity(
  identity: DeploymentParityIdentity,
  declared: ParityDeclarations,
  runtime: { containerPid: number | null; listeningPort: number | null },
  probes: ParityProbeDeps,
): Promise<DeploymentParityTable> {
  const [endpointStatus, dbSchema] = await Promise.all([
    probes.fetchEndpoint(identity.publicUrl).catch(() => null),
    probes.fetchDbSchema(identity.publicUrl).catch(() => null),
  ]);
  return buildDeploymentParityTable(identity, declared, {
    containerPid: runtime.containerPid,
    listeningPort: runtime.listeningPort,
    dbSchema,
    endpointStatus,
  });
}

/** Hash ARCHITECTURE.md under sourceRoot when present so parity binds doc+code+deploy identity. */
export function readArchitectureDocDigest(sourceRoot: string): string | null {
  try {
    const docPath = join(sourceRoot, 'ARCHITECTURE.md');
    if (!existsSync(docPath)) return null;
    const stat = lstatSync(docPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return `sha256:${createHash('sha256').update(readFileSync(docPath)).digest('hex')}`;
  } catch {
    return null;
  }
}

export interface SameRelayCastLineageInput {
  readonly runId: string;
  readonly artifactDigest: string;
  readonly publicUrl: string;
  readonly deploymentId?: string;
  readonly docDigest?: string | null;
}

export interface SameRelayLineageVerdict {
  readonly ok: boolean;
  readonly reasons: readonly string[];
}

function normalizeUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    const pathname = u.pathname.replace(/\/+$/u, '') || '/';
    return `${u.protocol}//${u.host.toLowerCase()}${pathname}`;
  } catch {
    return null;
  }
}

/**
 * DOC-DEPLOY-PARITY: verify that a live cast/verification receipt pins the exact same
 * deployment identity (runId, artifactDigest, optional deploymentId/docDigest, relay publicUrl)
 * and achieves mismatch=0 and unmeasured_required=0.
 */
export function verifySameRelayLineage(
  table: DeploymentParityTable,
  cast: SameRelayCastLineageInput,
): SameRelayLineageVerdict {
  const reasons: string[] = [];
  if (table.mismatch > 0) reasons.push(`PARITY_MISMATCH:${table.mismatch}`);
  if (table.unmeasuredRequired > 0) reasons.push(`PARITY_UNMEASURED_REQUIRED:${table.unmeasuredRequired}`);
  if (!table.identity.runId || table.identity.runId !== cast.runId) reasons.push('RUN_ID_MISMATCH');
  if (!table.identity.artifactDigest || table.identity.artifactDigest !== cast.artifactDigest) {
    reasons.push('ARTIFACT_DIGEST_MISMATCH');
  }
  if (cast.deploymentId !== undefined && table.identity.deploymentId !== cast.deploymentId) {
    reasons.push('DEPLOYMENT_ID_MISMATCH');
  }
  if (cast.docDigest !== undefined && table.identity.docDigest !== cast.docDigest) {
    reasons.push('DOC_DIGEST_MISMATCH');
  }
  const tableUrl = normalizeUrl(table.identity.publicUrl);
  const castUrl = normalizeUrl(cast.publicUrl);
  if (!tableUrl || !castUrl || tableUrl !== castUrl) {
    reasons.push('RELAY_URL_MISMATCH');
  }
  return { ok: reasons.length === 0, reasons };
}
