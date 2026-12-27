// Public-build stand-in for src/nexus/members/org-ledger.ts (release/public-export.yaml `replace:`). Types only: the ledger of companies is kept by the member server.
export type OrgStatus = 'active' | 'grace' | 'suspended';
export interface OrgRecord {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  readonly status: OrgStatus;
}
export interface OrgLedgerMethods {
  getOrg(idOrSlug: string): OrgRecord | null;
  updateOrgStatus(idOrSlug: string, status: OrgStatus): OrgRecord | null;
}
