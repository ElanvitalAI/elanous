// Organization rollout: server-bound benefit, member session, one-use assignment, redacted receipt.
import type { MemberServerStore } from '../../nexus/members/member-store.js';
import { sha256, newId } from './policy.js';
import type { GrantStore } from './store.js';

type Members = Pick<MemberServerStore, 'memberForSession' | 'activeForAuth' | 'listOrgsForMember' | 'getOrg'>;
type Assignment = { batch: string; member: string; code: string; org: string; applied: number };
const reply = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } });

export class OrgCodeBatches {
  constructor(private store: GrantStore, private members: () => Members, private now = () => Date.now()) {}
  /** Server operator only; organization and benefit configuration remain in the user-scope ledger. */
  bind(grant: string, org: string): void {
    if (!this.store.grant(grant) || this.store.codes(grant).length) throw new Error('Bind an unused grant');
    this.store.db.query('INSERT INTO org_code_grants VALUES (?,?)').run(grant, org);
  }
  private async member(request: Request): Promise<string | null> {
    const token = /^Bearer (\S+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
    return token ? (await this.members().memberForSession(token))?.id ?? null : null;
  }
  private async role(member: string, org: string): Promise<string | null> {
    const members = this.members();
    if (!await members.activeForAuth(member) || (await members.getOrg(org))?.status !== 'active') return null;
    return (await members.listOrgsForMember(member)).find(row => row.orgId === org && !row.leftAt)?.role ?? null;
  }
  assignment(code: string): Assignment | null {
    return this.store.db.query<Assignment, [string]>(`SELECT a.*, g.org FROM org_code_assignments a
      JOIN compute_grant_codes c ON c.code=a.code JOIN org_code_grants g ON g.grant_id=c.grant_id WHERE a.code=?`).get(code);
  }
  async permits(request: Request, code: string): Promise<boolean> {
    const row = this.assignment(code);
    if (!row) return true;
    const member = await this.member(request);
    return member === row.member && !!await this.role(member, row.org);
  }
  async handle(request: Request, read: () => Promise<Record<string, unknown> | null>): Promise<Response> {
    if (request.method !== 'POST') return reply({ error: 'method-not-allowed' }, 405);
    const member = await this.member(request);
    if (!member) return reply({ error: 'sign-in-required' }, 401);
    const body = await read();
    if (body && new URL(request.url).pathname.endsWith('/applied')) {
      const row = typeof body.code === 'string' ? this.assignment(body.code) : null;
      const seat = typeof body.token === 'string' ? this.store.seatByToken(body.token) : null;
      if (!row || row.member !== member || !await this.role(member, row.org) || !seat || seat.code !== row.code ||
          this.store.codeRefusal(row.code) !== 'seats-full' || seat.revoked_at || seat.released_at)
        return reply({ error: 'invalid-application' }, 409);
      this.store.db.query('UPDATE org_code_assignments SET applied=1 WHERE code=?').run(row.code);
      return reply({ ok: true });
    }
    if (!body || typeof body.grant !== 'string') return reply({ error: 'invalid-batch' }, 400);
    const binding = this.store.db.query<{ org: string }, [string]>('SELECT org FROM org_code_grants WHERE grant_id=?').get(body.grant);
    if (!binding || await this.role(member, binding.org) !== 'org-admin') return reply({ error: 'forbidden' }, 403);
    const grant = this.store.grant(body.grant)!;
    if (new URL(request.url).pathname.endsWith('/receipt')) {
      const rows = this.store.db.query<Assignment, [string]>('SELECT a.* FROM org_code_assignments a JOIN compute_grant_codes c ON c.code=a.code WHERE c.grant_id=?').all(grant.id);
      return reply({ members: rows.map(row => {
        const code = this.store.code(row.code)!;
        const seat = this.store.seats(grant.id).find(s => s.code === row.code);
        const status = code.revoked_at || grant.status === 'revoked' || seat?.revoked_at ? 'revoked'
          : this.now() >= Date.parse(code.expires_at!) || this.now() >= Date.parse(grant.expires_at) ? 'expired'
          : seat && row.applied ? 'active' : 'pending';
        return { batch: row.batch, member: row.member, codeHash: sha256(row.code), last4: row.code.slice(-4), status };
      }) });
    }
    if (!new URL(request.url).pathname.endsWith('/issue')) return reply({ error: 'not-found' }, 404);
    const ids = body.members;
    const until = typeof body.expiresAt === 'string' ? Date.parse(body.expiresAt) : NaN;
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
        !(await Promise.all(ids.map(async id => typeof id === 'string' && !!await this.role(id, binding.org)))).every(Boolean) ||
        !Number.isFinite(until) || until <= this.now() || until > Date.parse(grant.expires_at) || grant.status !== 'active') {
      return reply({ error: 'invalid-batch' }, 400);
    }
    try {
      const assignments = this.store.db.transaction(() => {
        const batch = newId('batch');
        return (ids as string[]).map(member => {
          const code = this.store.share(grant.id, 1, new Date(until).toISOString()).code;
          this.store.db.query('INSERT INTO org_code_assignments (batch, member, code, grant_id) VALUES (?,?,?,?)').run(batch, member, code, grant.id);
          return { member, code, codeHash: sha256(code), last4: code.slice(-4) };
        });
      }).immediate();
      // Private delivery only: callers persist this response owner-only, never print it as a receipt.
      return reply({ assignments }, 201);
    } catch { return reply({ error: 'batch-conflict' }, 409); }
  }
}
