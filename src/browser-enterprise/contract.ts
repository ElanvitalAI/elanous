export type SiteDecision = 'allow' | 'ask' | 'deny';

export interface SitePolicy {
  defaultDecision: SiteDecision;
  sites: Readonly<Record<string, SiteDecision>>;
}

export interface BrowserPolicyCard {
  kind: 'browser-site-policy';
  title: string;
  detail: string;
}

export type SiteOutcome =
  | { status: 'allowed'; origin: string }
  | { status: 'refused' | 'approval-required'; origin: string | null; card: BrowserPolicyCard };

export type EvaluateSite = (policy: SitePolicy, address: string) => SiteOutcome;

/** The server binds this identity to the authenticated session before opening a workspace. */
export interface EnterprisePrincipal {
  readonly memberId: string;
  readonly spaceId: string;
  readonly role: 'admin' | 'member';
}

export interface EnterpriseSettings {
  readonly policy: SitePolicy;
  readonly approvedExtensions: readonly string[];
}

export interface BrowserAuditEvent {
  readonly at: string;
  readonly memberId: string;
  readonly action: string;
  readonly origin: string | null;
  readonly status: 'started' | 'allowed' | 'failed' | 'refused' | 'approval-required';
}
