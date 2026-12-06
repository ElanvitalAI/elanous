import type { SiteCredential } from '../browser-shared/site-credentials.js';
import type { BrowserAuditEvent, EnterprisePrincipal, EnterpriseSettings, SiteOutcome } from './contract.js';
import { evaluateSite, parseSitePolicy } from './policy.js';

/** These ports run in the trusted workspace service. Neither the agent nor a task pack supplies them. */
export interface EnterprisePorts {
  authenticate(session: string): Promise<EnterprisePrincipal | null>;
  settings(spaceId: string): Promise<EnterpriseSettings>;
  publish(spaceId: string, settings: EnterpriseSettings): Promise<void>;
  audit(spaceId: string, event: BrowserAuditEvent): Promise<void>;
  sharedLogin(spaceId: string, origin: string): Promise<SiteCredential>;
  approveSite(member: EnterprisePrincipal, origin: string): Promise<boolean>;
}

type Refusal = Extract<SiteOutcome, { card: unknown }>;

export class BrowserEnterprise {
  constructor(private readonly ports: EnterprisePorts, private readonly now = () => new Date()) {}

  private async member(session: string): Promise<EnterprisePrincipal> {
    const member = await this.ports.authenticate(session);
    if (!member) throw new Error('Sign in to the enterprise browser space.');
    return member;
  }

  async publish(session: string, rawPolicy: unknown, extensions: readonly string[]): Promise<void> {
    const member = await this.member(session);
    if (member.role !== 'admin') throw new Error('Only a space administrator can change browser settings.');
    if (!Array.isArray(extensions) || extensions.some(id => typeof id !== 'string' || !/^[a-p]{32}$/.test(id))) {
      throw new Error('Use valid Chromium extension IDs.');
    }
    await this.ports.publish(member.spaceId, {
      policy: parseSitePolicy(rawPolicy),
      approvedExtensions: [...new Set(extensions)],
    });
  }

  async syncDesktop(session: string, apply: (extensions: readonly string[]) => Promise<void>): Promise<void> {
    const member = await this.member(session);
    await apply([...(await this.ports.settings(member.spaceId)).approvedExtensions]);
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
  ): Promise<Refusal | { status: 'allowed'; result: T }> {
    const member = await this.member(session);
    const evaluate = async () => evaluateSite((await this.ports.settings(member.spaceId)).policy, address);
    let outcome = await evaluate();
    const record = (status: BrowserAuditEvent['status']) => this.ports.audit(member.spaceId, {
      at: this.now().toISOString(), memberId: member.memberId, action, origin: outcome.origin, status,
    });
    if (outcome.status === 'approval-required' && outcome.origin && await this.ports.approveSite(member, outcome.origin)) {
      const checked = await evaluate();
      outcome = checked.status !== 'refused' && checked.origin
        ? { status: 'allowed', origin: checked.origin } : checked;
    }
    if (outcome.status !== 'allowed') {
      await record(outcome.status);
      return outcome;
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
