import { createHmac, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, linkSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readRecipe } from '../browser-shared/recipe.js';
import { webOrigin } from '../browser-shared/page-trust.js';
import { maxSteps } from '../browser-shared/web-demo.js';
import { debug } from '../debug/log.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { recipeSigningKey } from '../graph-runner/capability-providers/computer-use-recipe.js';
import { acquireLockSync } from '../storage/file-lock.js';
import { generateIndexKeyPair, signIndex, verifyIndex } from './signed-index.js';
import type { DemoDeps } from '../cli/browser-demo.js';

type Step = { verb: 'click' | 'type'; target: string };
type Recipe = { schema: 'recipe@1'; kind: 'web'; name: string; source: 'person'; origin: string; revision: number; steps: Step[] };
export type RecipeMarketOptions = { marketDir: string; revision: string; trust?: string };
const check = (ok: unknown, message: string): void => { if (!ok) throw new Error(message); };
const signLocal = (body: unknown, key: string) => createHmac('sha256', key).update('web-recipe/v1\0' + JSON.stringify(body)).digest('hex');

function read(path: string): unknown {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    check(fstatSync(fd).isFile(), 'Expected a regular recipe file.');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally { closeSync(fd); }
}

// Publish complete files atomically and never replace another writer's recipe or release.
function create(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    linkSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
}

function recipe(value: unknown, name: string, revision: number): Recipe {
  const r = readRecipe(value, 'web');
  check(r.name === name && r.revision === revision && r.source === 'person', 'Recipe identity mismatch. Re-record the recipe.');
  check(typeof r.origin === 'string' && webOrigin(r.origin) === r.origin, 'Expected a canonical web origin.');
  check(Array.isArray(r.steps) && r.steps.length > 0 && r.steps.length <= maxSteps, 'Record a nonempty recipe within the step limit.');
  const steps = (r.steps as Step[]).map(s => {
    check(s && (s.verb === 'click' || s.verb === 'type') && typeof s.target === 'string' && /^[A-Za-z][\w.-]*$/.test(s.target), 'Invalid recipe step. Re-record it.');
    check(Object.keys(s).every(k => k === 'verb' || k === 'target'), 'Recipe steps must not contain field values.');
    return { verb: s.verb, target: s.target };
  });
  // No captured values, correction history, credentials or local signatures enter the market.
  return { schema: 'recipe@1', kind: 'web', name, source: 'person', origin: r.origin as string, revision, steps };
}

/** Internal directory market only: explicit publisher trust, immutable revisions, no automatic execution. */
export async function browserRecipeMarket(action: string, name: string, options: RecipeMarketOptions, deps?: DemoDeps) {
  check(action === 'publish' || action === 'install', 'Choose publish or install.');
  check(/^[A-Za-z][\w-]*$/.test(name), 'Choose a valid recipe name.');
  const revision = Number(options.revision);
  check(Number.isSafeInteger(revision) && revision > 0, 'Choose a positive recipe revision.');
  const root = deps?.root ?? getElanousConfigDir();
  const artifact = join(options.marketDir, `${name}-r${revision}.json`);
  const local = join(root, 'recipes', 'web', name + '.json');
  try {
    if (action === 'publish') {
      const key = deps?.signingKey ?? await recipeSigningKey(false);
      check(key, 'Recipe signing key unavailable. Record the recipe first.');
      const history = read(local) as { body: Recipe; sig: string }[];
      check(Array.isArray(history) && history.length >= revision && history.every((entry, i) =>
        entry?.body?.name === name && entry.body.revision === i + 1 && entry.sig === signLocal(entry.body, key!)),
      'Invalid recipe history. Record or correct the recipe again.');
      const body = recipe(history[revision - 1]!.body, name, revision);
      const keyFile = join(root, 'market', 'browser-recipe-signing-key.json');
      let publisher: ReturnType<typeof generateIndexKeyPair>;
      try { publisher = read(keyFile) as typeof publisher; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        publisher = generateIndexKeyPair();
        create(keyFile, publisher);
      }
      const index = JSON.stringify({ name, interface: { displayName: name }, sequence: revision, plugins: [],
        visibility: 'internal', recipe: body });
      create(artifact, { index, signature: signIndex(Buffer.from(index), publisher.privateKeyPem, publisher.keyId) });
      debug.log('market.browser-recipe', 'published', { name, revision });
      return { event: 'published', name, revision, visibility: 'internal', trust: `${publisher.keyId}:${publisher.publicKey}` };
    }
    check(options.trust, 'Supply --trust keyId:publicKey from your reviewed internal publisher.');
    const [keyId, publicKey, extra] = options.trust!.split(':');
    check(keyId && publicKey && extra === undefined, 'Expected --trust keyId:publicKey.');
    const envelope = read(artifact) as { index: string; signature: string };
    check(typeof envelope?.index === 'string' && typeof envelope.signature === 'string', 'Invalid recipe release. Ask the publisher to republish.');
    const verified = verifyIndex({ marketplaceBytes: Buffer.from(envelope.index), signatureText: envelope.signature,
      trustedKeys: [{ keyId: keyId!, publicKey: publicKey! }] });
    check(verified.ok, 'Untrusted recipe release. Review the publisher key before retrying.');
    const index = JSON.parse(envelope.index);
    check(index.name === name && index.sequence === revision && index.visibility === 'internal', 'Recipe release identity mismatch.');
    const source = recipe(index.recipe, name, revision);
    const key = deps?.signingKey ?? await recipeSigningKey();
    check(key, 'Local recipe signing key unavailable. Retry after restoring the vault.');
    // A reviewed import starts a local history; the publication revision remains in the receipt.
    const body = { ...source, revision: 1 };
    mkdirSync(dirname(local), { recursive: true, mode: 0o700 });
    const release = acquireLockSync(local + '.lock', { breakDeadHolder: true });
    try { create(local, [{ body, sig: signLocal(body, key!) }]); }
    finally { release(); }
    debug.log('market.browser-recipe', 'installed', { name, sourceRevision: revision, revision: 1 });
    return { event: 'installed', name, sourceRevision: revision, revision: 1, visibility: 'internal' };
  } catch (error) {
    debug.log('market.browser-recipe', 'blocked', { action, name, revision, recovery: 'Review the release, trust key and existing recipe before retrying.' });
    throw error;
  }
}
