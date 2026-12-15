/** Organization fields shared by the admin and market source adapters. */
export interface OrgAdapterColumns {
  readonly id: string;
  readonly slug: string;
  readonly plan: string;
  readonly trialEndsAt: string | null;
  readonly status: string;
}
