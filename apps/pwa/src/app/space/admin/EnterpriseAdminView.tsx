'use client';

import React, { useState } from 'react';
import {
  bucketUsagePercent,
  decidePendingPublishInState,
  evaluateAdminAccess,
  issueSignupCodeInState,
  revokeSignupCodeInState,
  toggleAppApprovalSetting,
  type AdminViewerRole,
  type OrgAdminWorkspaceState,
} from './admin-ui-model';

export interface EnterpriseAdminViewProps {
  readonly viewerRole: AdminViewerRole;
  readonly initialState: OrgAdminWorkspaceState;
  readonly nowIso?: () => string;
}

export function EnterpriseAdminView({
  viewerRole,
  initialState,
  nowIso = () => new Date().toISOString(),
}: EnterpriseAdminViewProps): React.ReactElement {
  const access = evaluateAdminAccess(viewerRole);
  const [state, setState] = useState<OrgAdminWorkspaceState>(initialState);

  if (!access.allowed) {
    return (
      <main data-testid="enterprise-admin-forbidden" data-status={String(access.statusCode)}>
        <h1>403 Forbidden</h1>
        <p>{access.reason}</p>
      </main>
    );
  }

  const pct = bucketUsagePercent(state.bucketUsedBytes, state.bucketQuotaBytes);
  const activeMembers = state.members.filter((m) => m.status === 'active').length;

  const handleIssueCode = (): void => {
    const seq = state.signupCodes.length + 1;
    const issued = nowIso();
    setState((prev) =>
      issueSignupCodeInState(prev, {
        code: `${prev.orgId.toUpperCase()}-CODE-${seq}`,
        startsAt: issued,
        endsAt: prev.trialEndsAt ?? issued,
        uses: 0,
        maxUses: 50, // Source: 내부 문서 `ENTERPRISE-SPACE` §3b (default signup code seat batch)
        revokedAt: null,
      }),
    );
  };

  return (
    <main data-testid="enterprise-admin-console" data-status="200">
      <header>
        <h1>{state.orgName} — Space Admin</h1>
        <p data-testid="admin-plan-badge">
          Plan: {state.plan}
          {state.trialEndsAt ? ` · Trial until ${state.trialEndsAt}` : ''}
          {state.inGrace ? ' · Grace (Read-only)' : ''}
        </p>
        <p data-testid="admin-storage-bar">
          Shared Bucket Usage: {pct}% ({state.bucketUsedBytes} / {state.bucketQuotaBytes} bytes)
        </p>
        <p data-testid="admin-credit-usage">
          Credit usage: {state.creditUsage ? `${state.creditUsage.used} / ${state.creditUsage.limit}` : 'Unavailable'}
        </p>
        <p data-testid="admin-pod-usage">
          Pod usage: {state.podUsage ? `${state.podUsage.used} / ${state.podUsage.limit}` : 'Unavailable'}
        </p>
      </header>

      <section aria-label="Publish Approval Policy">
        <h2>Publish Approval Policy</h2>
        <p data-testid="approval-policy-state">
          Require admin approval before enterprise publish: {state.appApprovalRequired ? 'ON' : 'OFF'}
        </p>
        {state.appApprovalLocked && <p data-testid="approval-policy-locked">Locked policy</p>}
        <button
          type="button"
          disabled={state.appApprovalLocked}
          data-testid="toggle-approval-policy"
          onClick={() => setState((prev) => toggleAppApprovalSetting(prev))}
        >
          {state.appApprovalRequired ? 'Disable pre-publish approval' : 'Enable pre-publish approval'}
        </button>

        <ul>
          {state.pendingPublishes.map((item) => (
            <li key={item.itemId} data-testid={`publish-row-${item.itemId}`}>
              <span>
                {item.name} ({item.kind}) by {item.submittedBy} — {item.status}
              </span>
              {item.status === 'pending' && (
                <>
                  <button
                    type="button"
                    data-testid={`approve-publish-${item.itemId}`}
                    onClick={() => setState((prev) => decidePendingPublishInState(prev, item.itemId, 'approved'))}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    data-testid={`reject-publish-${item.itemId}`}
                    onClick={() => setState((prev) => decidePendingPublishInState(prev, item.itemId, 'rejected'))}
                  >
                    Reject
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="Organization Members">
        <h2>Members ({activeMembers} active)</h2>
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Role</th>
              <th>Joined</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {state.members.map((member) => (
              <tr key={member.memberId} data-testid={`member-row-${member.memberId}`}>
                <td>{member.name}</td>
                <td>{member.email}</td>
                <td>{member.role}</td>
                <td>{member.joinedAt}</td>
                <td>{member.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section aria-label="Enterprise Signup Codes">
        <h2>Signup Codes</h2>
        <button type="button" data-testid="issue-signup-code" onClick={handleIssueCode}>
          Issue Signup Code
        </button>
        <ul>
          {state.signupCodes.map((row) => (
            <li key={row.code} data-testid={`code-row-${row.code}`}>
              <span>
                {row.code} ({row.uses}/{row.maxUses}) · {row.revokedAt ? 'revoked' : 'active'}
              </span>
              {!row.revokedAt && (
                <button
                  type="button"
                  data-testid={`revoke-code-${row.code}`}
                  onClick={() => setState((prev) => revokeSignupCodeInState(prev, row.code, nowIso()))}
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
