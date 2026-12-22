// BROWSER-RECIPE-SHARE-BUCKET: owner-managed person/project/enterprise collections.
// API under /v1/members/recipe-buckets (member cookie; writes require the member web Origin):
// GET / lists accessible buckets; POST / {kind,title} creates an owner-managed bucket.
// PUT /:bucket/members/:member {role: reader|writer|null} grants or revokes; owner only.
// PUT/GET /:bucket/recipes/:name writes/reads the existing decide/recipe browser format.
// POST /:bucket/recipes/:name/share {bucketId} copies a snapshot; write access on both required.
// GET /:bucket/recipes lists recipe names. 403 = denied; 409 = destination exists; retry after review.
// Scope labels never grant access: every collection has its own explicit member ACL.
// Observation: bucket decisions in logs; basis: authenticated member + transactional ACL;
// recovery: owner replaces/revokes a grant, then caller retries. No implicit cross-bucket grants.
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Database } from 'bun:sqlite';
import { parseRecipe } from '../../decide/recipe.js';
import { debug } from '../../debug/log.js';

export const RECIPE_BUCKET_PATH = '/v1/members/recipe-buckets';
const id = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]+$/.test(s);
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
});
class Rejected extends Error { constructor(readonly status: number, message: string) { super(message); } }

/** Called only after member session/active-account and origin verification by members-api. */
export function recipeBucketRequest(request: Request, member: string, body: Record<string, unknown>, dbPath: string): Response {
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new Database(dbPath, { create: true });
  chmodSync(dbPath, 0o600);
  try {
    db.run(`CREATE TABLE IF NOT EXISTS recipe_buckets (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, owner TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS recipe_bucket_grants (bucket TEXT, member TEXT, role TEXT NOT NULL, PRIMARY KEY(bucket, member));
      CREATE TABLE IF NOT EXISTS bucket_recipes (bucket TEXT, name TEXT, recipe TEXT NOT NULL, PRIMARY KEY(bucket, name));`);
    return db.transaction(() => {
      const parts = new URL(request.url).pathname.slice(RECIPE_BUCKET_PATH.length).split('/').filter(Boolean);
      const [bucket, section, name, action] = parts;
      const method = request.method;
      const reject = (status: number, message: string): never => { throw new Rejected(status, message); };
      const role = (key: string): string | undefined => {
        const b = db.query<{ owner: string }, [string]>('SELECT owner FROM recipe_buckets WHERE id=?').get(key);
        if (b?.owner === member) return 'owner';
        return db.query<{ role: string }, [string, string]>('SELECT role FROM recipe_bucket_grants WHERE bucket=? AND member=?').get(key, member)?.role;
      };
      const allow = (key: string, write = false) => {
        const r = role(key);
        if (!r || (write && r !== 'owner' && r !== 'writer')) reject(403, 'Bucket access denied');
      };
      if (!bucket && method === 'GET') return json(200, db.query(`SELECT id, kind, title FROM recipe_buckets
        WHERE owner=? OR id IN (SELECT bucket FROM recipe_bucket_grants WHERE member=?) ORDER BY id`).all(member, member));
      if (!bucket && method === 'POST') {
        if (!['person', 'project', 'enterprise'].includes(String(body.kind)) || typeof body.title !== 'string' || !body.title.trim())
          return reject(400, 'Choose a bucket kind and title');
        const key = randomUUID();
        db.query('INSERT INTO recipe_buckets VALUES (?, ?, ?, ?)').run(key, String(body.kind), body.title.trim(), member);
        return json(201, { id: key, kind: body.kind, title: body.title.trim() });
      }
      if (!id(bucket) || parts.length > 4) return reject(400, 'Invalid bucket path');
      allow(bucket);
      if (section === 'members' && id(name) && !action && method === 'PUT') {
        if (role(bucket) !== 'owner') return reject(403, 'Only the bucket owner may change permissions');
        if (body.role === null) db.query('DELETE FROM recipe_bucket_grants WHERE bucket=? AND member=?').run(bucket, name);
        else {
          if (body.role !== 'reader' && body.role !== 'writer') return reject(400, 'Choose reader, writer or null to revoke');
          db.query('INSERT OR REPLACE INTO recipe_bucket_grants VALUES (?, ?, ?)').run(bucket, name, body.role);
        }
        return json(200, { updated: true });
      }
      if (section !== 'recipes') return reject(404, 'Route not found');
      if (!name && method === 'GET') return json(200, db.query('SELECT name FROM bucket_recipes WHERE bucket=? ORDER BY name').all(bucket));
      if (!id(name)) return reject(400, 'Invalid recipe name');
      if (!action && method === 'PUT') {
        allow(bucket, true);
        let recipe;
        try { recipe = parseRecipe(JSON.stringify(body)); } catch { return reject(400, 'Invalid browser recipe'); }
        if (recipe.name !== name || !recipe.steps?.length) return reject(400, 'Recipe name and browser steps required');
        db.query('INSERT OR REPLACE INTO bucket_recipes VALUES (?, ?, ?)').run(bucket, name, JSON.stringify(recipe));
        return json(200, { saved: true });
      }
      const stored = db.query<{ recipe: string }, [string, string]>('SELECT recipe FROM bucket_recipes WHERE bucket=? AND name=?').get(bucket, name);
      if (!stored) return reject(404, 'Recipe not found');
      if (!action && method === 'GET') return json(200, JSON.parse(stored.recipe));
      if (action === 'share' && method === 'POST' && id(body.bucketId)) {
        allow(bucket, true);
        allow(body.bucketId, true);
        // Copy an immutable snapshot. Never overwrite an existing destination or copy its ACL.
        const result = db.query('INSERT OR IGNORE INTO bucket_recipes VALUES (?, ?, ?)').run(body.bucketId, name, stored.recipe);
        if (!result.changes) return reject(409, 'Destination recipe exists');
        return json(201, { shared: true, bucketId: body.bucketId, name });
      }
      return reject(405, 'Method not allowed');
    }).immediate();
  } catch (error) {
    if (!(error instanceof Rejected)) throw error;
    debug.log('browser.recipe-bucket', 'rejected', { status: error.status, reason: error.message });
    return json(error.status, { error: error.message });
  } finally { db.close(); }
}
