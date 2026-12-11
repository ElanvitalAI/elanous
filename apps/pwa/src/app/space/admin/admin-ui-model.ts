// ENT-ADMIN-UI (0.4.17 P0 · accelerator · 내부 문서 `ENTERPRISE-SPACE` §3d, §3g, §3i):
// Pure state & access-control model for `/space/admin` (members, signup codes, publish approvals,
// storage bar, and trial clock badge). Non-admin roles strictly receive 403 Forbidden.

export type AdminViewerRole = 'org-admin' | 'platform-admin' | 'member' | 'guest' | 'unauthenticated';

export interface OrgAdminMemberRow {
  readonly memberId: string;
  readonly name: string;
  readonly email: string;
  readonly role: 'org-admin' | 'member';
  readonly joinedAt: string;
  readonly status: 'active' | 'offboarded';
}

export interface OrgSignupCodeRow {
  readonly code: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly uses: number;
  readonly maxUses: number;
  readonly revokedAt: string | null;
}

export interface PendingPublishRow {
  readonly itemId: string;
  readonly name: string;
  readonly kind: 'web-app' | 'plugin';
  readonly submittedBy: string;
  readonly submittedAt: string;
  readonly status: 'pending' | 'approved' | 'rejected';
}

export interface OrgAdminWorkspaceState {
  readonly orgId: string;
  readonly orgName: string;
  readonly plan: string;
  readonly trialEndsAt: string | null;
  readonly inGrace: boolean;
  readonly bucketUsedBytes: number;
  readonly bucketQuotaBytes: number;
  readonly creditUsage?: { readonly used: number; readonly limit: number };
  readonly podUsage?: { readonly used: number; readonly limit: number };
  readonly appApprovalRequired: boolean;
  readonly appApprovalLocked?: boolean;
  readonly members: readonly OrgAdminMemberRow[];
  readonly signupCodes: readonly OrgSignupCodeRow[];
  readonly pendingPublishes: readonly PendingPublishRow[];
}

export interface AdminAccessVerdict {
  readonly allowed: boolean;
  readonly statusCode: 200 | 403;
  readonly reason: string;
}

/** Only org-admin and platform-admin may open `/space/admin`; every other role returns 403. */
export function evaluateAdminAccess(role: AdminViewerRole): AdminAccessVerdict {
  if (role === 'org-admin' || role === 'platform-admin') {
    return { allowed: true, statusCode: 200, reason: 'authorized' };
  }
  return {
    allowed: false,
    statusCode: 403,
    reason: 'Access denied (403): organization administrator privileges required.',
  };
}

export function bucketUsagePercent(usedBytes: number, quotaBytes: number): number {
  if (quotaBytes <= 0) return 0;
  return Math.min(100, Math.round((usedBytes / quotaBytes) * 100));
}

export function revokeSignupCodeInState(
  state: OrgAdminWorkspaceState,
  code: string,
  nowIso: string,
): OrgAdminWorkspaceState {
  return {
    ...state,
    signupCodes: state.signupCodes.map((row) =>
      row.code === code && row.revokedAt === null ? { ...row, revokedAt: nowIso } : row),
  };
}

export function issueSignupCodeInState(
  state: OrgAdminWorkspaceState,
  newCode: OrgSignupCodeRow,
): OrgAdminWorkspaceState {
  return {
    ...state,
    signupCodes: [newCode, ...state.signupCodes],
  };
}

export function decidePendingPublishInState(
  state: OrgAdminWorkspaceState,
  itemId: string,
  decision: 'approved' | 'rejected',
): OrgAdminWorkspaceState {
  return {
    ...state,
    pendingPublishes: state.pendingPublishes.map((row) =>
      row.itemId === itemId ? { ...row, status: decision } : row),
  };
}

export function toggleAppApprovalSetting(state: OrgAdminWorkspaceState): OrgAdminWorkspaceState {
  if (state.appApprovalLocked) return state;
  return {
    ...state,
    appApprovalRequired: !state.appApprovalRequired,
  };
}
