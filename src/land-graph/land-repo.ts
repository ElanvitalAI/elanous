// The land graph's repository (root ⊕ owner/name slug) — light on purpose: the landing-heal recipes (scripts/landing-heal) run as
// plain `bun` children and must not load the whole land CLI (typescript · autofix) just to learn which repo to ask gh about.
// LANDING-HEAL-LOOP-DEAD-SELF-ESCALATE (12-04): landing-heal's collect died «set GH_REPO» for two days while its repair node
// (eln land repair → this same resolver) worked — one source for both now.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride } from '../elanous-config-dir.js';
import { readRemoteUrl } from '../git-fs/origin-url.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { userConfigPath } from '../user-config.js';
import { liveRepoRoot } from '../steward/space/writer-resolver-live.js';

/** owner/name from an origin URL (https or scp form) — same pattern as hq/repo-maintenance originRepoSlug. */
export function repoSlugFromUrl(url: string): string | null {
  const m = /(?:github\.com[:/])([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m?.[1] ?? null;
}

export interface LandRepo { root: string | null; slug: string | null }
/** Where the land graph's gh/git calls point — never the process cwd (the trigger runs from the installed package dir, not a git repo).
 *  root = config land.graph.repo, else the HQ repo clone when present. slug = GH_REPO, else root's origin URL. */
export function resolveLandRepo(o: { env?: NodeJS.ProcessEnv; cfgRepo?: unknown; defaultRoot?: string } = {}): LandRepo {
  const env = o.env ?? process.env;
  const cands = [typeof o.cfgRepo === 'string' ? o.cfgRepo : null, o.defaultRoot ?? null].filter((x): x is string => !!x);
  const root = cands.find(c => existsSync(c)) ?? null;
  const fromEnv = (env.GH_REPO ?? '').trim();
  if (fromEnv) return { root, slug: fromEnv };
  if (!root) return { root, slug: null };
  const url = readRemoteUrl(root); // GH-MIRROR-ORIGIN-URL-SAFE: raw configured URL, never the insteadOf mirror path
  return { root, slug: url ? repoSlugFromUrl(url) : null };
}

/** `land.graph.repo` from the live config (the test universe's config.json when --config-dir is set). */
export function configuredLandRepo(): unknown {
  const path = getElanousConfigDirOverride() ? join(effectiveInstanceRoot(), 'config.json') : userConfigPath();
  try { return (JSON.parse(readFileSync(path, 'utf8')) as { land?: { graph?: { repo?: unknown } } }).land?.graph?.repo; } catch { return undefined; }
}

/** The land graph's repository as the live loop sees it (config land.graph.repo ⊕ the HQ clone · steward liveRepoRoot). */
export const liveLandRepo = (): LandRepo => resolveLandRepo({ cfgRepo: configuredLandRepo(), defaultRoot: liveRepoRoot() });
