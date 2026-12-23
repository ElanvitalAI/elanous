import type { SiteCredential } from '../browser-shared/site-credentials.js';
import type {
  ActionOutcome,
  BrowserAuditEvent,
  EnterprisePrincipal,
  EnterpriseSettings,
  ExtensionOutcome,
  SiteOutcome,
} from './contract.js';
import {
  evaluateAction,
  evaluateExtension,
  evaluateSite,
  parseApprovedExtensions,
  parseEnterprisePolicyPack,
  parseSitePolicy,
} from './policy.js';

/** These ports run in the trusted workspace service. Neither the agent nor a task pack supplies them. */
export interface EnterprisePorts {
  authenticate(session: string): Promise<EnterprisePrincipal | null>;
  settings(spaceId: string): Promise<EnterpriseSettings>;
  publish(spaceId: string, settings: EnterpriseSettings): Promise<void>;
  audit(spaceId: string, event: BrowserAuditEvent): Promise<void>;
  sharedLogin(spaceId: string, origin: string): Promise<SiteCredential>;
  approveSite(member: EnterprisePrincipal, origin: string): Promise<boolean>;
  approveAction?(member: EnterprisePrincipal, action: string, origin: string): Promise<boolean>;
}

type SiteRefusal = Extract<SiteOutcome, { card: unknown }>;
type ActionRefusal = Extract<ActionOutcome, { card: unknown }>;

export class BrowserEnterprise {
  constructor(private readonly ports: EnterprisePorts, private readonly now = () => new Date()) {}

  private async member(session: string): Promise<EnterprisePrincipal> {
    const member = await this.ports.authenticate(session);
    if (!member) throw new Error('Sign in to the enterprise browser space.');
    return member;
  }

  private async admin(session: string): Promise<EnterprisePrincipal> {
    const member = await this.member(session);
    if (member.role !== 'admin') throw new Error('Only a space administrator can change browser settings.');
    return member;
  }

  async publish(session: string, rawPolicy: unknown, extensions: readonly string[]): Promise<void> {
    const member = await this.admin(session);
    await this.ports.publish(member.spaceId, {
      policy: parseSitePolicy(rawPolicy),
      approvedExtensions: parseApprovedExtensions(extensions),
    });
  }

  async publishPack(session: string, rawPack: string | unknown): Promise<void> {
    const member = await this.admin(session);
    await this.ports.publish(member.spaceId, parseEnterprisePolicyPack(rawPack));
  }

  async syncDesktop(session: string, apply: (extensions: readonly string[]) => Promise<void>): Promise<void> {
    const member = await this.member(session);
    await apply([...(await this.ports.settings(member.spaceId)).approvedExtensions]);
  }

  async verifyExtension(session: string, extensionId: string): Promise<ExtensionOutcome> {
    const member = await this.member(session);
    const settings = await this.ports.settings(member.spaceId);
    const outcome = evaluateExtension(settings.approvedExtensions, extensionId);
    await this.ports.audit(member.spaceId, {
      at: this.now().toISOString(),
      memberId: member.memberId,
      action: 'extension',
      origin: null,
      status: outcome.status,
    });
    return outcome;
  }

  async run<T>(session: string, address: string, action: string, perform: (origin: string) => Promise<T>) {
    return this.execute(session, address, action, (_member, origin) => perform(origin));
  }

  /** The browser owns the fill callback and must verify the field origin just before inserting values. */
  async fill<T>(session: string, address: string, fillFields: (origin: string, login: SiteCredential) => Promise<T>) {
    return this.execute(session, address, 'fill', async (member, origin) => {
      const login = await this.ports.sharedLogin(member.spaceId, origin);
      if (!login.password) throw new Error('No shared sign-in is available for this site.');
      return fillFields(origin, login);
    });
  }

  private async execute<T>(
    session: string,
    address: string,
    action: string,
    perform: (member: EnterprisePrincipal, origin: string) => Promise<T>,
  ): Promise<SiteRefusal | ActionRefusal | { status: 'allowed'; result: T }> {
    const member = await this.member(session);
    const evaluateCurrentSite = async () => evaluateSite((await this.ports.settings(member.spaceId)).policy, address);
    let outcome = await evaluateCurrentSite();
    const record = (status: BrowserAuditEvent['status']) => this.ports.audit(member.spaceId, {
      at: this.now().toISOString(), memberId: member.memberId, action, origin: outcome.origin, status,
    });
    if (outcome.status === 'approval-required' && outcome.origin && await this.ports.approveSite(member, outcome.origin)) {
      const checked = await evaluateCurrentSite();
      outcome = checked.status !== 'refused' && checked.origin
        ? { status: 'allowed', origin: checked.origin } : checked;
    }
    if (outcome.status !== 'allowed') {
      await record(outcome.status);
      return outcome;
    }
    const evaluateCurrentAction = async () => evaluateAction((await this.ports.settings(member.spaceId)).policy, action);
    let actionOutcome = await evaluateCurrentAction();
    if (
      actionOutcome.status === 'approval-required'
      && this.ports.approveAction
      && await this.ports.approveAction(member, actionOutcome.action, outcome.origin)
    ) {
      const checked = await evaluateCurrentAction();
      actionOutcome = checked.status !== 'refused' ? { status: 'allowed', action: checked.action } : checked;
    }
    if (actionOutcome.status !== 'allowed') {
      await record(actionOutcome.status);
      return actionOutcome;
    }
    await record('started');
    let result: T;
    try {
      result = await perform(member, outcome.origin);
    } catch (error) {
      await record('failed');
      throw error;
    }
    await record('allowed');
    return { status: 'allowed', result };
  }
}
