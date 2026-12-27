// DR-FED-UP-PARTIAL-SCOPE (0.4.28): scope `federation up` during partial DR promotion so seats and loop views
// running on the former primary HQ are never reopened on the new HQ unless an OP full-promotion approval marker exists.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface PartialPromotionMarker {
  readonly active: boolean;
  readonly formerPrimaryHost?: string;
  readonly generation?: number;
  readonly at?: string;
}

export interface OpFullPromotionApproval {
  readonly approvedBy: 'OP';
  readonly at: string;
  readonly generation?: number;
  readonly reason?: string;
}

export interface ResolvedPartialScope {
  readonly partialPromotion: boolean;
  readonly fullPromotionApproved: boolean;
  readonly formerPrimaryHost?: string;
  readonly reason?: string;
}

export const partialPromotionStatePath = (stateRoot: string): string =>
  join(stateRoot, 'federation', 'partial-promotion.json');

export const fullPromotionApprovalPath = (stateRoot: string): string =>
  join(stateRoot, 'federation', 'op-full-promotion.approved');

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmp, filePath);
}

export function writePartialPromotionScope(
  stateRoot: string,
  scope: { readonly formerPrimaryHost?: string; readonly generation?: number; readonly at?: string } = {},
): string {
  const filePath = partialPromotionStatePath(stateRoot);
  const payload: PartialPromotionMarker = {
    active: true,
    ...(scope.formerPrimaryHost?.trim() ? { formerPrimaryHost: scope.formerPrimaryHost.trim() } : {}),
    ...(typeof scope.generation === 'number' && Number.isSafeInteger(scope.generation) ? { generation: scope.generation } : {}),
    at: scope.at ?? new Date().toISOString(),
  };
  writeJsonAtomic(filePath, payload);
  return filePath;
}

export function writeOpFullPromotionApproval(
  stateRoot: string,
  approval: { readonly at?: string; readonly generation?: number; readonly reason?: string } = {},
): string {
  const filePath = fullPromotionApprovalPath(stateRoot);
  const payload: OpFullPromotionApproval = {
    approvedBy: 'OP',
    at: approval.at ?? new Date().toISOString(),
    ...(typeof approval.generation === 'number' && Number.isSafeInteger(approval.generation) ? { generation: approval.generation } : {}),
    ...(approval.reason?.trim() ? { reason: approval.reason.trim() } : {}),
  };
  writeJsonAtomic(filePath, payload);
  return filePath;
}

/**
 * Resolve partial-promotion scope from `stateRoot`.
 * Fail-closed: if a partial-promotion marker exists but is unreadable/malformed, partial scope stays enforced.
 * If an OP approval marker is missing, empty, malformed, not approvedBy='OP', or mismatched on generation,
 * `fullPromotionApproved` is false.
 */
export function readPartialPromotionScope(stateRoot: string): ResolvedPartialScope {
  const markerPath = partialPromotionStatePath(stateRoot);
  if (!existsSync(markerPath)) {
    return { partialPromotion: false, fullPromotionApproved: false };
  }
  let marker: PartialPromotionMarker;
  try {
    const raw = readFileSync(markerPath, 'utf8').trim();
    if (!raw) {
      return { partialPromotion: true, fullPromotionApproved: false, reason: 'partial-promotion marker is empty (fail-closed)' };
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { partialPromotion: true, fullPromotionApproved: false, reason: 'partial-promotion marker is malformed (fail-closed)' };
    }
    marker = parsed as PartialPromotionMarker;
  } catch (error) {
    return {
      partialPromotion: true,
      fullPromotionApproved: false,
      reason: `partial-promotion marker unreadable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  if (marker.active !== true) {
    return { partialPromotion: false, fullPromotionApproved: false };
  }

  const formerPrimaryHost = typeof marker.formerPrimaryHost === 'string' && marker.formerPrimaryHost.trim()
    ? marker.formerPrimaryHost.trim()
    : undefined;

  const approvalPath = fullPromotionApprovalPath(stateRoot);
  if (!existsSync(approvalPath)) {
    return {
      partialPromotion: true,
      fullPromotionApproved: false,
      ...(formerPrimaryHost ? { formerPrimaryHost } : {}),
      reason: 'partial promotion active without OP full-promotion approval marker',
    };
  }

  try {
    const rawApproval = readFileSync(approvalPath, 'utf8').trim();
    if (!rawApproval) {
      return {
        partialPromotion: true,
        fullPromotionApproved: false,
        ...(formerPrimaryHost ? { formerPrimaryHost } : {}),
        reason: 'OP full-promotion approval marker is empty (fail-closed)',
      };
    }
    const parsedApproval = JSON.parse(rawApproval) as unknown;
    if (!parsedApproval || typeof parsedApproval !== 'object' || Array.isArray(parsedApproval)) {
      return {
        partialPromotion: true,
        fullPromotionApproved: false,
        ...(formerPrimaryHost ? { formerPrimaryHost } : {}),
        reason: 'OP full-promotion approval marker is malformed (fail-closed)',
      };
    }
    const approval = parsedApproval as Partial<OpFullPromotionApproval>;
    if (approval.approvedBy !== 'OP' || typeof approval.at !== 'string' || !approval.at.trim()) {
      return {
        partialPromotion: true,
        fullPromotionApproved: false,
        ...(formerPrimaryHost ? { formerPrimaryHost } : {}),
        reason: 'OP full-promotion approval marker lacks approvedBy=OP (fail-closed)',
      };
    }
    if (typeof marker.generation === 'number' && typeof approval.generation === 'number' && marker.generation !== approval.generation) {
      return {
        partialPromotion: true,
        fullPromotionApproved: false,
        ...(formerPrimaryHost ? { formerPrimaryHost } : {}),
        reason: `OP approval generation ${approval.generation} does not match partial promotion generation ${marker.generation}`,
      };
    }
    return {
      partialPromotion: true,
      fullPromotionApproved: true,
      ...(formerPrimaryHost ? { formerPrimaryHost } : {}),
    };
  } catch (error) {
    return {
      partialPromotion: true,
      fullPromotionApproved: false,
      ...(formerPrimaryHost ? { formerPrimaryHost } : {}),
      reason: `OP full-promotion approval marker unreadable: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
