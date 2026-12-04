'use client';

import React from 'react';
import { EnterpriseAdminView } from './EnterpriseAdminView';
import type { OrgAdminWorkspaceState } from './admin-ui-model';

const DEFAULT_ADMIN_STATE: OrgAdminWorkspaceState = {
  orgId: 'org-default',
  orgName: 'Enterprise Space',
  plan: 'enterprise-trial',
  trialEndsAt: null,
  inGrace: false,
  bucketUsedBytes: 0,
  bucketQuotaBytes: 1_073_741_824, // Source: 내부 문서 `ENTERPRISE-SPACE` §3h (default placeholder quota view)
  appApprovalRequired: false,
  members: [],
  signupCodes: [],
  pendingPublishes: [],
};

export default function EnterpriseAdminPage(): React.ReactElement {
  return <EnterpriseAdminView viewerRole="unauthenticated" initialState={DEFAULT_ADMIN_STATE} />;
}
