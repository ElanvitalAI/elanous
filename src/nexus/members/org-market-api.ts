// Public-build stand-in for src/nexus/members/org-market-api.ts (release/public-export.yaml `replace:`). This copy serves no organisation market, so no path belongs to one.
export interface OrgInternalMarketDescriptor {
  readonly orgId: string;
  readonly orgSlug: string;
  readonly name: string;
  readonly url: string;
  readonly enterpriseIds: readonly string[];
  readonly trustedKeys: ReadonlyArray<{ readonly keyId: string; readonly publicKey: string }>;
}
export interface OrgMarketApi { handle(request: Request): Promise<Response | undefined> }
export function isOrgMarketPath(_path: string): boolean { return false; }
