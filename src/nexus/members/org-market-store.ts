/**
 * ENT-MARKET-SERVE — per-org signed plugin/pack market ledger & Ed25519 signing store.
 *
 * Reuses `src/market/signed-index.ts` (`generateIndexKeyPair`, `signIndex`, `validateMarketplaceIndex`)
 * and coexists idempotently in `members.sqlite` alongside `member-store.ts` / `ENT-ORG-LEDGER`.
 * Private signing keys remain strictly server-side and are never serialized to HTTP responses.
 */
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  generateIndexKeyPair,
  signIndex,
  validateMarketplaceIndex,
  type MarketplaceIndex,
  type MarketplaceLoopBundle,
  type MarketplaceScopedPack,
} from '../../market/signed-index.js';

const ORG_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const ITEM_NAME_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const SHA256_RE = /^[a-fA-F0-9]{64}$/;

export interface OrgMarketOrgRecord {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly status: string;
}

export interface OrgMarketKeyPublic {
  readonly keyId: string;
  readonly publicKey: string;
}

export type OrgMarketItemKind = 'plugin' | 'knowledge-pack' | 'loop-bundle';

export interface PublishOrgMarketItemInput {
  readonly orgId: string;
  readonly kind: OrgMarketItemKind;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly category?: string;
  readonly capabilities?: readonly string[];
  readonly graphs?: readonly string[];
  readonly artifact: {
    readonly sha256: string;
    readonly bytes: number;
    readonly key: string;
  };
  readonly createdBy?: string;
}

export interface OrgMarketItemRecord {
  readonly id: string;
  readonly orgId: string;
  readonly kind: OrgMarketItemKind;
  readonly name: string;
  readonly version: string;
  readonly description?: string;
  readonly category?: string;
  readonly capabilities: readonly string[];
  readonly graphs?: readonly string[];
  readonly artifact: { readonly sha256: string; readonly bytes: number; readonly key: string };
  readonly status: 'listed' | 'unlisted';
  readonly createdBy?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SignedOrgMarketBundle {
  readonly orgId: string;
  readonly orgSlug: string;
  readonly marketName: string;
  readonly sequence: number;
  readonly keyId: string;
  readonly publicKey: string;
  readonly index: MarketplaceIndex;
  readonly marketplaceJson: string;
  readonly marketplaceBytes: Uint8Array;
  readonly signatureText: string;
}

export interface OrgMarketStore {
  /** Ensure an org row exists (idempotent helper for standalone/test usage and coexistence with ENT-ORG-LEDGER). */
  ensureOrg(input: { id?: string; slug: string; name: string; status?: string }): OrgMarketOrgRecord;
  /** Ensure an active membership row exists. */
  addMembership(orgId: string, memberId: string, role?: 'owner' | 'admin' | 'member'): void;
  /** Mark a member as having left the org (`left_at` stamped). */
  removeMembership(orgId: string, memberId: string): void;
  /** Resolve an org by its id or slug. */
  findOrg(idOrSlug: string): OrgMarketOrgRecord | null;
  /** Return active org records for a member (`left_at IS NULL` and active org). */
  activeOrgsForMember(memberId: string): OrgMarketOrgRecord[];
  /** True iff `memberId` currently has an active (`left_at IS NULL`) membership in `orgId`. */
  isActiveMember(orgId: string, memberId: string): boolean;
  /** Return (or lazily mint) the public Ed25519 key descriptor for an org. */
  ensureOrgKey(orgId: string): OrgMarketKeyPublic;
  /** Publish or update a listed item inside the org's private market and bump the monotonic sequence. */
  publishItem(input: PublishOrgMarketItemInput): OrgMarketItemRecord;
  /** Unlist an item from the org's private market and bump the monotonic sequence. */
  unlistItem(orgId: string, name: string): boolean;
  /** Build and Ed25519-sign the canonical `MarketplaceIndex` for `orgId`. */
  buildSignedIndex(orgId: string): SignedOrgMarketBundle;
  close(): void;
}

function orgMarketName(slug: string): string {
  const candidate = `org-${slug}`;
  return candidate.length <= 40 ? candidate : candidate.slice(0, 40).replace(/-+$/, '');
}

export function createOrgMarketStore(options: { dbPath: string; now?: () => Date }): OrgMarketStore {
  const now = options.now ?? (() => new Date());
  if (options.dbPath !== ':memory:') {
    mkdirSync(dirname(options.dbPath), { recursive: true });
  }
  const db = new Database(options.dbPath, { create: true });
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

  // Idempotent coexistence with ENT-ORG-LEDGER / ENT-ADMIN-CLI tables in members.sqlite.
  db.exec(`
    CREATE TABLE IF NOT EXISTS orgs (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      plan_id TEXT NOT NULL DEFAULT 'enterprise-trial',
      trial_ends_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS org_memberships (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      joined_at TEXT NOT NULL,
      left_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_org_memberships_org_member ON org_memberships(org_id, member_id);
    CREATE INDEX IF NOT EXISTS idx_org_memberships_member ON org_memberships(member_id);

    CREATE TABLE IF NOT EXISTS org_market_keys (
      org_id TEXT PRIMARY KEY,
      key_id TEXT NOT NULL,
      public_key TEXT NOT NULL,
      private_key_pem TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS org_market_sequences (
      org_id TEXT PRIMARY KEY,
      sequence INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS org_market_items (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      version TEXT NOT NULL,
      description TEXT,
      category TEXT,
      capabilities_json TEXT NOT NULL,
      graphs_json TEXT,
      artifact_sha256 TEXT NOT NULL,
      artifact_bytes INTEGER NOT NULL,
      artifact_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'listed',
      created_by TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(org_id, kind, name)
    );
  `);

  const ensureKeyRow = (orgId: string): { keyId: string; publicKey: string; privateKeyPem: string } => {
    const existing = db
      .query('SELECT key_id, public_key, private_key_pem FROM org_market_keys WHERE org_id = ?')
      .get(orgId) as { key_id: string; public_key: string; private_key_pem: string } | null;
    if (existing) {
      return { keyId: existing.key_id, publicKey: existing.public_key, privateKeyPem: existing.private_key_pem };
    }
    const generated = generateIndexKeyPair();
    const ts = now().toISOString();
    db.query(
      'INSERT INTO org_market_keys (org_id, key_id, public_key, private_key_pem, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run(orgId, generated.keyId, generated.publicKey, generated.privateKeyPem, ts);
    return generated;
  };

  const currentSequence = (orgId: string): { sequence: number; updatedAt: string } => {
    const row = db
      .query('SELECT sequence, updated_at FROM org_market_sequences WHERE org_id = ?')
      .get(orgId) as { sequence: number; updated_at: string } | null;
    if (row) return { sequence: row.sequence, updatedAt: row.updated_at };
    const ts = now().toISOString();
    db.query('INSERT OR IGNORE INTO org_market_sequences (org_id, sequence, updated_at) VALUES (?, 1, ?)').run(orgId, ts);
    const inserted = db
      .query('SELECT sequence, updated_at FROM org_market_sequences WHERE org_id = ?')
      .get(orgId) as { sequence: number; updated_at: string } | null;
    return inserted ? { sequence: inserted.sequence, updatedAt: inserted.updated_at } : { sequence: 1, updatedAt: ts };
  };

  const bumpSequence = (orgId: string): number => {
    const next = currentSequence(orgId).sequence + 1;
    const ts = now().toISOString();
    db.query(
      'INSERT INTO org_market_sequences (org_id, sequence, updated_at) VALUES (?, ?, ?) ON CONFLICT(org_id) DO UPDATE SET sequence = excluded.sequence, updated_at = excluded.updated_at',
    ).run(orgId, next, ts);
    return next;
  };

  const nameColumn = db.query('PRAGMA table_info(orgs)').all()
    .some(column => (column as { name: string }).name === 'display_name') ? 'display_name' : 'name';

  return {
    ensureOrg(input) {
      const slug = input.slug.trim().toLowerCase();
      if (!ORG_SLUG_RE.test(slug)) throw new Error(`invalid org slug: ${input.slug}`);
      const existing = db.query('SELECT id, slug, name, status FROM orgs WHERE slug = ?').get(slug) as OrgMarketOrgRecord | null;
      if (existing) return existing;
      const id = input.id?.trim() || `org_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const name = input.name.trim();
      if (!name) throw new Error('org name must be non-empty');
      const status = input.status ?? 'active';
      const ts = now().toISOString();
      db.query(
        'INSERT INTO orgs (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run(id, slug, name, status, ts, ts);
      ensureKeyRow(id);
      currentSequence(id);
      return { id, slug, name, status };
    },

    addMembership(orgId, memberId, role = 'member') {
      const active = db
        .query('SELECT id FROM org_memberships WHERE org_id = ? AND member_id = ? AND left_at IS NULL')
        .get(orgId, memberId) as { id: string } | null;
      if (active) return;
      db.query(
        'INSERT INTO org_memberships (id, org_id, member_id, role, joined_at, left_at) VALUES (?, ?, ?, ?, ?, NULL)',
      ).run(randomUUID(), orgId, memberId, role, now().toISOString());
    },

    removeMembership(orgId, memberId) {
      db.query(
        'UPDATE org_memberships SET left_at = ? WHERE org_id = ? AND member_id = ? AND left_at IS NULL',
      ).run(now().toISOString(), orgId, memberId);
    },

    findOrg(idOrSlug) {
      const cleaned = idOrSlug.trim();
      if (!cleaned) return null;
      const row = db
        .query(`SELECT id, slug, ${nameColumn} AS name, status FROM orgs WHERE id = ? OR slug = ? LIMIT 1`)
        .get(cleaned, cleaned.toLowerCase()) as OrgMarketOrgRecord | null;
      return row ?? null;
    },

    activeOrgsForMember(memberId) {
      return db
        .query(
          `SELECT DISTINCT o.id, o.slug, o.${nameColumn} AS name, o.status
           FROM orgs o
           INNER JOIN org_memberships m ON m.org_id = o.id
           WHERE m.member_id = ? AND m.left_at IS NULL AND o.status NOT IN ('deleted', 'suspended')
           ORDER BY o.slug ASC`,
        )
        .all(memberId) as OrgMarketOrgRecord[];
    },

    isActiveMember(orgId, memberId) {
      const row = db
        .query(
          `SELECT 1 AS ok
           FROM org_memberships m
           INNER JOIN orgs o ON o.id = m.org_id
           WHERE m.org_id = ? AND m.member_id = ? AND m.left_at IS NULL AND o.status NOT IN ('deleted', 'suspended')
           LIMIT 1`,
        )
        .get(orgId, memberId) as { ok: number } | null;
      return row?.ok === 1;
    },

    ensureOrgKey(orgId) {
      const k = ensureKeyRow(orgId);
      return { keyId: k.keyId, publicKey: k.publicKey };
    },

    publishItem(input) {
      const org = this.findOrg(input.orgId);
      if (!org) throw new Error(`org not found: ${input.orgId}`);
      if (!ITEM_NAME_RE.test(input.name)) throw new Error(`invalid market item name: ${input.name}`);
      if (!input.version.trim()) throw new Error('item version must be non-empty');
      if (!SHA256_RE.test(input.artifact.sha256)) throw new Error('artifact.sha256 must be 64 hex chars');
      if (!Number.isSafeInteger(input.artifact.bytes) || input.artifact.bytes < 0) throw new Error('artifact.bytes must be non-negative integer');
      if (!input.artifact.key.trim()) throw new Error('artifact.key must be non-empty');

      const ts = now().toISOString();
      const id = randomUUID();
      const capabilities = [...(input.capabilities ?? [])];
      const graphs = input.graphs ? [...input.graphs] : undefined;

      db.query(
        `INSERT INTO org_market_items (
          id, org_id, kind, name, version, description, category, capabilities_json, graphs_json,
          artifact_sha256, artifact_bytes, artifact_key, status, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'listed', ?, ?, ?)
        ON CONFLICT(org_id, kind, name) DO UPDATE SET
          version = excluded.version,
          description = excluded.description,
          category = excluded.category,
          capabilities_json = excluded.capabilities_json,
          graphs_json = excluded.graphs_json,
          artifact_sha256 = excluded.artifact_sha256,
          artifact_bytes = excluded.artifact_bytes,
          artifact_key = excluded.artifact_key,
          status = 'listed',
          updated_at = excluded.updated_at`,
      ).run(
        id,
        org.id,
        input.kind,
        input.name,
        input.version.trim(),
        input.description ?? null,
        input.category ?? null,
        JSON.stringify(capabilities),
        graphs ? JSON.stringify(graphs) : null,
        input.artifact.sha256.toLowerCase(),
        input.artifact.bytes,
        input.artifact.key.trim(),
        input.createdBy ?? null,
        ts,
        ts,
      );
      bumpSequence(org.id);

      const saved = db
        .query('SELECT * FROM org_market_items WHERE org_id = ? AND kind = ? AND name = ?')
        .get(org.id, input.kind, input.name) as Record<string, unknown>;
      return {
        id: String(saved.id),
        orgId: org.id,
        kind: saved.kind as OrgMarketItemKind,
        name: String(saved.name),
        version: String(saved.version),
        ...(typeof saved.description === 'string' ? { description: saved.description } : {}),
        ...(typeof saved.category === 'string' ? { category: saved.category } : {}),
        capabilities: JSON.parse(String(saved.capabilities_json)) as string[],
        ...(typeof saved.graphs_json === 'string' ? { graphs: JSON.parse(saved.graphs_json) as string[] } : {}),
        artifact: {
          sha256: String(saved.artifact_sha256),
          bytes: Number(saved.artifact_bytes),
          key: String(saved.artifact_key),
        },
        status: saved.status as 'listed' | 'unlisted',
        ...(typeof saved.created_by === 'string' ? { createdBy: saved.created_by } : {}),
        createdAt: String(saved.created_at),
        updatedAt: String(saved.updated_at),
      };
    },

    unlistItem(orgId, name) {
      const org = this.findOrg(orgId);
      if (!org) return false;
      const result = db
        .query("UPDATE org_market_items SET status = 'unlisted', updated_at = ? WHERE org_id = ? AND name = ? AND status = 'listed'")
        .run(now().toISOString(), org.id, name);
      if (result.changes > 0) {
        bumpSequence(org.id);
        return true;
      }
      return false;
    },

    buildSignedIndex(orgId) {
      const org = this.findOrg(orgId);
      if (!org) throw new Error(`org not found: ${orgId}`);
      const key = ensureKeyRow(org.id);
      const { sequence, updatedAt } = currentSequence(org.id);
      const marketName = orgMarketName(org.slug);

      const rows = db
        .query("SELECT * FROM org_market_items WHERE org_id = ? AND status = 'listed' ORDER BY kind ASC, name ASC")
        .all(org.id) as Array<Record<string, unknown>>;

      const plugins: MarketplaceIndex['plugins'] = [];
      const knowledgePacks: MarketplaceScopedPack[] = [];
      const loopBundles: MarketplaceLoopBundle[] = [];

      for (const row of rows) {
        const kind = row.kind as OrgMarketItemKind;
        const artifact = {
          sha256: String(row.artifact_sha256),
          bytes: Number(row.artifact_bytes),
          key: String(row.artifact_key),
        };
        const graphs = typeof row.graphs_json === 'string' ? (JSON.parse(row.graphs_json) as string[]) : undefined;
        if (kind === 'knowledge-pack') {
          knowledgePacks.push({
            name: String(row.name),
            version: String(row.version),
            ...(typeof row.description === 'string' ? { description: row.description } : {}),
            artifact,
            visibility: 'internal',
            enterpriseId: org.id,
          });
        } else if (kind === 'loop-bundle') {
          loopBundles.push({
            name: String(row.name),
            version: String(row.version),
            ...(typeof row.description === 'string' ? { description: row.description } : {}),
            artifact,
            visibility: 'internal',
            enterpriseId: org.id,
            ...(graphs ? { graphs } : {}),
          });
        } else {
          plugins.push({
            name: String(row.name),
            source: { source: 'org-market', orgId: org.id, key: artifact.key },
            ...(typeof row.category === 'string' ? { category: row.category } : {}),
            version: String(row.version),
            ...(typeof row.description === 'string' ? { description: row.description } : {}),
            artifact,
            'ai.elanous': {
              capabilities: JSON.parse(String(row.capabilities_json)) as string[],
              connectors: [],
              ...(graphs ? { graphs } : {}),
              pricing: { model: 'free' },
            },
          });
        }
      }

      const index: MarketplaceIndex = {
        name: marketName,
        interface: { displayName: `${org.name} Internal Market` },
        sequence,
        generatedAt: updatedAt,
        ...(knowledgePacks.length ? { knowledgePacks } : {}),
        ...(loopBundles.length ? { loopBundles } : {}),
        plugins,
      };

      const invalid = validateMarketplaceIndex(index);
      if (invalid) throw new Error(`invalid org marketplace index: ${invalid}`);

      const marketplaceJson = `${JSON.stringify(index, null, 2)}\n`;
      const marketplaceBytes = new TextEncoder().encode(marketplaceJson);
      const signatureText = signIndex(marketplaceBytes, key.privateKeyPem, key.keyId);

      return {
        orgId: org.id,
        orgSlug: org.slug,
        marketName,
        sequence,
        keyId: key.keyId,
        publicKey: key.publicKey,
        index,
        marketplaceJson,
        marketplaceBytes,
        signatureText,
      };
    },

    close() {
      db.close();
    },
  };
}
