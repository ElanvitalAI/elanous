import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { COMPUTE_GRANT_POLICY_PATH, normalizeShareCode, parseMoney, type GrantPolicy } from './policy.js';
import type { GrantRow, GrantStore } from './store.js';

/** The primary code is public. Member codes are private seat-pool identifiers. */
interface Member { code: string; grant_id: string; provider: string }
/** perSeatMicros = this benefit's own share (대표 12-14 «예산 3분할» · `--with meshy=0.60`) · absent = the class key's per-seat share */
interface CreditSpec { provider: string; secretRef: string; allow: string[]; perSeatMicros?: number }
export interface MissingBenefit { provider: string; code: string; message: string }

export function classCreditSpecs(requested: string, policy: GrantPolicy): CreditSpec[] {
  const choices = parse(readFileSync(join(dirname(COMPUTE_GRANT_POLICY_PATH), 'class-bundle.yaml'), 'utf8')) as Record<string, { secret: string; jobs: string[] }>;
  // `meshy,runpod` (each at the class key's share) or `meshy=0.60,runpod=₩560` (each its own share — dollars or ₩, like --per-seat-limit)
  const items = requested.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
    const [provider = '', amount] = part.split('=').map((x) => x.trim());
    const perSeatMicros = amount === undefined ? undefined : parseMoney(amount, policy.display.krwPerUsd);
    if (perSeatMicros !== undefined && !(perSeatMicros > 0)) throw new Error(`--with ${provider}: the per-seat amount must be above zero (e.g. ${provider}=0.60)`);
    return { provider, perSeatMicros };
  });
  if (new Set(items.map((i) => i.provider)).size !== items.length) throw new Error('--with lists a provider twice');
  return items.map(({ provider, perSeatMicros }) => {
    if (!Object.hasOwn(choices, provider)) throw new Error(`--with must list providers from: ${Object.keys(choices).join(', ')}`);
    const choice = choices[provider]!;
    if (!choice.jobs.length || choice.jobs.some((id) => {
      const job = policy.jobs[id];
      return !job || (job.provider !== provider && !job.acceptsGrantProviders?.includes(provider));
    })) throw new Error(`No valid class jobs for ${provider} in policy`);
    return { provider, secretRef: choice.secret, allow: choice.jobs, ...(perSeatMicros !== undefined ? { perSeatMicros } : {}) };
  });
}

export class ClassBundles {
  constructor(private readonly store: GrantStore) {
    store.db.exec(`CREATE TABLE IF NOT EXISTS compute_class_bundle_members (
      public_code TEXT NOT NULL, primary_grant TEXT NOT NULL, member_code TEXT PRIMARY KEY, member_grant TEXT NOT NULL UNIQUE
    )`);
  }

  share(primary: GrantRow, seats: number, credits: readonly CreditSpec[], defaults: GrantPolicy['defaults']): string {
    const code = this.store.share(primary.id, seats, null).code;
    for (const { perSeatMicros, ...credit } of credits) {
      const per = perSeatMicros ?? primary.per_seat_micros;
      const grant = this.store.createGrant({
        ...credit, label: `${primary.label} · ${credit.provider}`, budgetMicros: per * seats,
        perSeatMicros: per, expiresAt: primary.expires_at, validFrom: primary.valid_from,
        runsPerHour: defaults.runsPerSeatPerHour, concurrent: defaults.concurrentPerSeat,
      });
      const member = this.store.share(grant.id, seats, null);
      this.store.db.query('INSERT INTO compute_class_bundle_members VALUES (?, ?, ?, ?)').run(code, primary.id, member.code, grant.id);
    }
    return code;
  }

  members(code: string): Member[] {
    return this.store.db.query<Member, [string]>(`
      SELECT member_code AS code, member_grant AS grant_id, provider
      FROM compute_class_bundle_members JOIN compute_grants ON id = member_grant
      WHERE public_code = ? ORDER BY compute_class_bundle_members.rowid
    `).all(code);
  }

  isPrivate(code: string): boolean {
    return !!this.store.db.query('SELECT 1 FROM compute_class_bundle_members WHERE member_code = ?').get(code);
  }

  grantIds(target: string): string[] {
    const code = normalizeShareCode(target);
    const grant = this.store.grant(target) ?? (code && this.store.grant(this.store.code(code)?.grant_id ?? ''));
    if (!grant) return [];
    const rows = this.store.db.query<{ primary_grant: string; public_code: string }, [string, string]>(
      'SELECT primary_grant, public_code FROM compute_class_bundle_members WHERE primary_grant = ? OR member_grant = ?',
    ).get(grant.id, grant.id);
    return rows ? [rows.primary_grant, ...this.members(rows.public_code).map((member) => member.grant_id)] : [grant.id];
  }
}
