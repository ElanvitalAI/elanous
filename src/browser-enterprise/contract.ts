export type PolicyDecision = 'allow' | 'ask' | 'deny';
export type SiteDecision = PolicyDecision;

export interface SitePolicy {
  defaultDecision: PolicyDecision;
  sites: Readonly<Record<string, PolicyDecision>>;
  defaultActionDecision?: PolicyDecision;
  actions?: Readonly<Record<string, PolicyDecision>>;
}

export interface BrowserPolicyCard {
  kind: 'browser-site-policy' | 'browser-action-policy' | 'browser-extension-policy';
  title: string;
  detail: string;
}

export type SiteOutcome =
  | { status: 'allowed'; origin: string }
  | { status: 'refused' | 'approval-required'; origin: string | null; card: BrowserPolicyCard };

export type ActionOutcome =
  | { status: 'allowed'; action: string }
  | { status: 'refused' | 'approval-required'; action: string; card: BrowserPolicyCard };

export type ExtensionOutcome =
  | { status: 'allowed'; extensionId: string }
  | { status: 'refused'; extensionId: string; card: BrowserPolicyCard };

export type EvaluateSite = (policy: SitePolicy, address: string) => SiteOutcome;
export type EvaluateAction = (policy: SitePolicy, action: string) => ActionOutcome;
export type EvaluateExtension = (approvedExtensions: readonly string[], extensionId: string) => ExtensionOutcome;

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
  /** Policy rule and target for desktop policy refusals, when available. */
  readonly rule?: string;
  readonly target?: string | null;
  readonly status: 'started' | 'allowed' | 'failed' | 'refused' | 'approval-required';
}
