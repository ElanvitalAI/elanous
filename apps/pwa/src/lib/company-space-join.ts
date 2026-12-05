import { COMPANY_SPACE_JOIN_PATH } from '../../../../src/nexus/api/rest-route-paths';
import type { SpaceEntry } from './space-home';

type JoinClient = {
  fetchResponse(path: string, init?: RequestInit): Promise<Response>;
};

export type CompanyJoinReceipt = { orgId: string; memberId: string };
type WriteResult =
  | { status: 'joined'; receipt: CompanyJoinReceipt }
  | { status: 'empty' | 'invalid' | 'connection-required' | 'failed' };

export async function writeCompanyJoin(client: JoinClient, code: string): Promise<WriteResult> {
  if (!code.trim()) return { status: 'empty' };
  try {
    const response = await client.fetchResponse(COMPANY_SPACE_JOIN_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: code.trim(), consentAdminVisibility: true }),
    });
    const data = await response.json();
    if (data?.error === 'member-connection-required') return { status: 'connection-required' };
    if (['invalid-org-code', 'org-code-inactive', 'org-code-exhausted'].includes(data?.error)) {
      return { status: 'invalid' };
    }
    const membership = data?.membership;
    if (response.ok && data.ok === true && typeof membership?.orgId === 'string'
      && membership.orgId && typeof membership.memberId === 'string' && membership.memberId) {
      return { status: 'joined', receipt: { orgId: membership.orgId, memberId: membership.memberId } };
    }
  } catch {
    return { status: 'failed' };
  }
  return { status: 'failed' };
}

export async function confirmCompanyJoin(client: JoinClient, receipt: CompanyJoinReceipt): Promise<SpaceEntry | null> {
  try {
    const response = await client.fetchResponse(COMPANY_SPACE_JOIN_PATH, { cache: 'no-store' });
    if (!response.ok) return null;
    const data = await response.json();
    if (data?.memberId !== receipt.memberId || !Array.isArray(data.memberships)) return null;
    const rows: unknown[] = data.memberships;
    const membership = rows.find((row): row is Record<string, unknown> =>
      typeof row === 'object' && row !== null && 'orgId' in row && row.orgId === receipt.orgId,
    );
    if (typeof membership?.slug !== 'string' || !membership.slug
      || typeof membership.displayName !== 'string' || !membership.displayName.trim()
      || (membership.role !== 'member' && membership.role !== 'org-admin')) return null;
    return {
      id: receipt.orgId,
      kind: 'org',
      slug: membership.slug,
      displayName: membership.displayName,
      role: membership.role,
      apps: [],
    };
  } catch {
    return null;
  }
}
