// File resolution, YAML validation and the shared stat-keyed pack cache.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseDocument } from 'yaml';
import { opsValuesSig, withOpsValues } from '../ops-values/live.js';
import { CatalogError, catalogDeprecatedAliases, catalogRoute, llmCatalogFile, loadLlmCatalog, type LlmCatalog } from './llm-catalog.js';

export const LLM_PACK_FILES = ['accounts', 'uses', 'hands'] as const;
export type LlmPackFile = typeof LLM_PACK_FILES[number];
type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
/** roles = graphs/policies/llm/roles.yaml (ROLE-MODEL-TIERS-MIX · optional file: absent = the hand tiers and the review mix are
 *  read as written in hands.yaml / uses.yaml; present = they are derived from it for the phase). */
export interface LlmPackRaw { readonly accounts: Obj; readonly uses: Obj; readonly hands: Obj; readonly roles?: Obj }
/** The optional fourth file. */
export const LLM_PACK_ROLES_FILE = 'roles';
const REVIEW_POLICY_FILE = 'review.yaml';
// Only direct section leaves are allowed. The same set drives both cache invalidation and loading.
const reviewSections = ['reviewers', 'adaptive', 'independence'] as const;
const sectionFile = (key: string) => `review-${key}.yaml`;
const packPolicyFiles = [...LLM_PACK_FILES.map(f => `${f}.yaml`), `${LLM_PACK_ROLES_FILE}.yaml`, REVIEW_POLICY_FILE, ...reviewSections.map(sectionFile)];

const REPO = resolve(import.meta.dir, '../../..');
/** The pack directory. Env LLM_POLICY_PACK_DIR overrides it (tests and sims point it at a scratch copy). */
export const llmPackDir = (): string => process.env.LLM_POLICY_PACK_DIR?.trim() || join(REPO, 'graphs', 'policies', 'llm');
export const llmPackFile = (f: LlmPackFile, dir = llmPackDir()): string => join(dir, `${f}.yaml`);

export function readOne(path: string): { present: boolean; raw: Obj | null; error: string | null } {
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { present: false, raw: null, error: null } : { present: true, raw: null, error: `${path} unreadable (${code ?? String(e).slice(0, 60)})` };
  }
  try {
    const doc = parseDocument(text, { uniqueKeys: true });
    if (doc.errors.length) return { present: true, raw: null, error: `${path}: ${doc.errors.map(x => x.message).join('; ').slice(0, 200)}` };
    const js = doc.toJS() ?? {};
    return isObj(js) ? { present: true, raw: js, error: null } : { present: true, raw: null, error: `${path}: not a mapping` };
  } catch (e) { return { present: true, raw: null, error: `${path}: ${String(e).slice(0, 200)}` }; }
}

function readReviewUse(uses: Obj, dir: string, errors: string[]): Obj {
  const rows = uses.uses;
  if (!isObj(rows) || !isObj(rows.review)) return uses;
  let review = rows.review;
  if ('policy_file' in rows.review) {
    const path = join(dir, REVIEW_POLICY_FILE);
    if (rows.review.policy_file !== REVIEW_POLICY_FILE || Object.keys(rows.review).length !== 1) {
      errors.push(`${llmPackFile('uses', dir)}: uses.review must reference only ${REVIEW_POLICY_FILE}`);
      return uses;
    }
    const file = readOne(path);
    if (file.raw?.version !== 1 || !isObj(file.raw.review)) {
      errors.push(file.error ?? (file.present ? `${path}: expected version 1 and a review mapping` : `${path} missing`));
      return uses;
    }
    review = file.raw.review;
  }
  for (const key of reviewSections) {
    const ref = review[key];
    if (!isObj(ref) || !('policy_file' in ref)) continue;
    if (ref.policy_file !== sectionFile(key) || Object.keys(ref).length !== 1) {
      errors.push(`review.${key} must reference only ${sectionFile(key)}`);
      continue;
    }
    const path = join(dir, ref.policy_file);
    const file = readOne(path);
    const section = file.raw?.[key];
    if (file.raw?.version !== 1 || !isObj(section) || 'policy_file' in section || Object.keys(file.raw).length !== 2) {
      errors.push(file.error ?? (file.present ? `${path}: expected version 1 and a ${key} mapping without references` : `${path} missing`));
      continue;
    }
    review[key] = section;
  }
  return { ...uses, uses: { ...rows, review } };
}

/** Read the base files and resolve any referenced policy. present false = no pack at all (every file missing) · errors = a file missing, unreadable or not YAML. */
export function readLlmPackRaw(dir = llmPackDir(), opts: { stateRoot?: string; now?: Date } = {}): { present: boolean; raw: LlmPackRaw | null; errors: string[] } {
  const got = LLM_PACK_FILES.map(f => [f, readOne(llmPackFile(f, dir))] as const);
  if (got.every(([, r]) => !r.present)) return { present: false, raw: null, errors: [`llm policy pack missing (${dir})`] };
  const errors: string[] = [];
  for (const [f, r] of got) {
    if (!r.present) errors.push(`${llmPackFile(f, dir)} missing`);
    else if (r.error) errors.push(r.error);
    else if (r.raw?.version !== 1) errors.push(`${llmPackFile(f, dir)}: version must be 1`);
  }
  const roles = readOne(join(dir, `${LLM_PACK_ROLES_FILE}.yaml`));
  if (roles.present && roles.error) errors.push(roles.error);
  else if (roles.present && roles.raw?.version !== 1) errors.push(`${join(dir, `${LLM_PACK_ROLES_FILE}.yaml`)}: version must be 1`);
  if (errors.length) return { present: true, raw: null, errors };
  const by = Object.fromEntries(got.map(([f, r]) => [f, r.raw!])) as Record<string, Obj>;
  const accounts = withOpsValues('llm/accounts.yaml', by.accounts!, opts) as Obj;
  const uses = readReviewUse(by.uses!, dir, errors);
  // Overlay the review-specific limit before combining it with the account limit.
  const reviewDoc = withOpsValues('llm/review.yaml', { review: (uses.uses as any)?.review }, opts) as any;
  if ((uses.uses as any)?.review) (uses.uses as any).review = reviewDoc.review;
  // The account ceiling also controls the default subscription window.
  const providers = accounts.providers as any;
  if (providers?.grok?.accounts?.default && typeof providers.grok.weekly_cap_percent === 'number') {
    providers.grok.accounts.default.subscription_cap_percent = providers.grok.weekly_cap_percent;
  }
  const review = (uses.uses as any)?.review;
  if (review?.blocked?.grok && typeof providers?.grok?.weekly_cap_percent === 'number' && typeof review.blocked.grok.weekly_cap_percent === 'number') {
    review.blocked.grok.weekly_cap_percent = Math.min(review.blocked.grok.weekly_cap_percent, providers.grok.weekly_cap_percent);
  }
  // OPS-VALUES-LEDGER-DOORS: hands.yaml active_pool.size · models read the ledger overlay (`eln ops-value set llm/hands.yaml#…`).
  const handsDoc = withOpsValues('llm/hands.yaml', by.hands!, opts) as Obj;   // never throws (no ledger = the YAML as written)
  const hands = expandCatalogRoutes(handsDoc, llmPackFile('hands', dir), () => loadLlmCatalog(packCatalogFile(dir)), errors);
  if (errors.length) return { present: true, raw: null, errors };
  // OP-SEAT-BRAIN-CHAIN: roles.yaml tiers.top (the eln OP seat's brain order) reads the ledger overlay too.
  const rolesDoc = roles.raw ? withOpsValues('llm/roles.yaml', roles.raw, opts) as Obj : null;
  return { present: true, raw: { accounts, uses, hands, ...(rolesDoc ? { roles: rolesDoc } : {}) }, errors: [] };
}

/** The catalog the pack resolves through: env LLM_CATALOG_FILE · else a catalog.yaml beside the pack (a scratch copy) · else the repo's. */
export const packCatalogFile = (dir = llmPackDir()): string | undefined => {
  if (process.env.LLM_CATALOG_FILE?.trim()) return undefined;
  const beside = join(dir, 'catalog.yaml');
  try { statSync(beside); return beside; } catch { return undefined; }
};

/** LLM-CATALOG-ONE (CEO 12-03 05:5x): a hands.yaml model row names a catalog route (`{ route: or-glm }`) — the provider and the model
 *  id come from graphs/policies/llm/catalog.yaml, never from a string in this pack. Rows still written as { provider, model } pass
 *  as they are. A row or tier keyed by a deprecated route alias (an old overlay) is renamed to the current route. Pure over `hands`. */
export function expandCatalogRoutes(hands: Obj, file: string, catalog: () => LlmCatalog, errors: string[]): Obj {
  if (!isObj(hands.models)) return hands;
  let cat: LlmCatalog;
  try { cat = catalog(); } catch (e) {
    const needs = Object.values(hands.models).some(r => isObj(r) && r.route !== undefined);
    if (needs) errors.push(e instanceof CatalogError ? e.message : `${file}: catalog unreadable (${String(e).slice(0, 160)})`);
    return hands;
  }
  const renamed = catalogDeprecatedAliases(cat);
  const name = (id: string): string => renamed[id] ?? id;
  const models: Obj = {};
  for (const [id, row] of Object.entries(hands.models)) {
    if (!isObj(row) || row.route === undefined) { models[name(id)] = row; continue; }
    const { route, ...rest } = row;
    try {
      const r = catalogRoute(String(route), cat);
      models[name(id)] = { provider: r.provider, model: r.modelId, ...rest };
    } catch (e) { errors.push(`${file} models.${id}.route: ${e instanceof CatalogError ? e.problems.join('; ') : String(e).slice(0, 160)}`); }
  }
  const renameList = (v: unknown): unknown => (Array.isArray(v) ? v.map(x => (typeof x === 'string' ? name(x) : x)) : v);
  const tiers = isObj(hands.tiers) ? Object.fromEntries(Object.entries(hands.tiers).map(([t, v]) => [t, renameList(v)])) : hands.tiers;
  return { ...hands, models, ...(tiers !== undefined ? { tiers } : {}) };
}

const statSig = (p: string): string => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}:${s.ino}`; } catch { return '-'; } };
/** The stat signature of the pack's files (a cache key: an edit is seen on the next read). */
export const llmPackSig = (dir = llmPackDir()): string => [...packPolicyFiles.map(f => join(dir, f)),
  packCatalogFile(dir) ?? llmCatalogFile()].map(statSig).join('|');   // the catalog the hands rows resolve through (LLM-CATALOG-ONE)
/** Latest mtime of the pack's files (0 = none). */
export const llmPackMtime = (dir = llmPackDir()): number => Math.max(0, ...packPolicyFiles.map(f => { try { return statSync(join(dir, f)).mtimeMs; } catch { return 0; } }));

// ── the cached pack ─────────────────────────────────────────────────────────────────────────────────────────────────

let cache: { key: string; raw: LlmPackRaw | null; errors: string[] } | null = null;
/** The pack now (cached by the files' stat signature — an edit is seen on the next read). Never throws. */
export function loadLlmPack(dir = llmPackDir()): { raw: LlmPackRaw | null; errors: string[]; dir: string } {
  const key = `${dir}|${llmPackSig(dir)}|${opsValuesSig()}`;
  if (cache?.key !== key) { const r = readLlmPackRaw(dir); cache = { key, raw: r.raw, errors: r.errors }; }
  return { raw: cache.raw, errors: cache.errors, dir };
}
export function resetLlmPackCache(): void { cache = null; }
