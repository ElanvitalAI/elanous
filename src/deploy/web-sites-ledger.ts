// WEB-DEPLOY-ONE-PLACE (0.4.18):
// Single canonical ledger loader & validator for public Elanous web deployments (`graphs/policies/web-sites.yaml`).
// Ensures all public web sites share a unified structure (sourceDir, hosting, domain, deployCommand, owner)
// and blocks accidental deployment to retired legacy paths.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
// Bun ships a YAML parser; avoid requiring an installed dependency for ledger checks.
const parseYaml = (text: string): unknown => Bun.YAML.parse(text);

export type WebSiteHosting = 'vercel' | 'cloudflare-pages';
export type WebSiteStatus = 'active' | 'retired';

export interface WebSiteEntry {
  readonly id: string;
  readonly sourceDir: string;
  readonly buildDir?: string;
  readonly vercelConfig?: string;
  readonly hosting: WebSiteHosting;
  readonly domain: string;
  readonly deployCommand: string;
  readonly owner: string;
  readonly status: WebSiteStatus;
}

export interface RetiredWebPathEntry {
  readonly target: string;
  readonly replacedBySite: string;
  readonly redirectUrl: string;
  readonly reason: string;
}

export interface WebSitesLedger {
  readonly version: 1;
  readonly sites: readonly WebSiteEntry[];
  readonly retiredPaths: readonly RetiredWebPathEntry[];
}

export const WEB_SITES_LEDGER_REL_PATH = join('graphs', 'policies', 'web-sites.yaml');

const VALID_HOSTING = new Set<WebSiteHosting>(['vercel', 'cloudflare-pages']);
const VALID_STATUS = new Set<WebSiteStatus>(['active', 'retired']);
const SITE_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export function validateWebSitesLedger(raw: unknown): WebSitesLedger {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('web-sites ledger must be a YAML object');
  }
  const doc = raw as Record<string, unknown>;
  if (doc.version !== 1) {
    throw new Error(`unsupported web-sites ledger version: ${String(doc.version)}`);
  }
  if (!Array.isArray(doc.sites) || doc.sites.length === 0) {
    throw new Error('web-sites ledger must declare at least one site');
  }

  const seenIds = new Set<string>();
  const seenDomains = new Set<string>();
  const sites: WebSiteEntry[] = [];

  for (const item of doc.sites) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('site entry must be an object');
    }
    const row = item as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const sourceDir = typeof row.sourceDir === 'string' ? row.sourceDir.trim() : '';
    const buildDir = typeof row.buildDir === 'string' ? row.buildDir.trim() : undefined;
    const vercelConfig = typeof row.vercelConfig === 'string' ? row.vercelConfig.trim() : undefined;
    const hosting = typeof row.hosting === 'string' ? row.hosting.trim() : '';
    const domain = typeof row.domain === 'string' ? row.domain.trim().toLowerCase() : '';
    const deployCommand = typeof row.deployCommand === 'string' ? row.deployCommand.trim() : '';
    const owner = typeof row.owner === 'string' ? row.owner.trim() : '';
    const status = typeof row.status === 'string' ? row.status.trim() : '';

    if (!SITE_ID_RE.test(id)) throw new Error(`invalid site id: ${id}`);
    if (seenIds.has(id)) throw new Error(`duplicate site id: ${id}`);
    seenIds.add(id);

    if (!sourceDir) throw new Error(`site ${id} missing sourceDir`);
    if (!VALID_HOSTING.has(hosting as WebSiteHosting)) throw new Error(`site ${id} invalid hosting: ${hosting}`);
    if (!DOMAIN_RE.test(domain)) throw new Error(`site ${id} invalid domain: ${domain}`);
    if (!deployCommand) throw new Error(`site ${id} missing deployCommand`);
    if (!owner) throw new Error(`site ${id} missing owner`);
    if (!VALID_STATUS.has(status as WebSiteStatus)) throw new Error(`site ${id} invalid status: ${status}`);

    if (status === 'active') {
      if (seenDomains.has(domain)) throw new Error(`duplicate active domain: ${domain}`);
      seenDomains.add(domain);
    }

    sites.push({
      id,
      sourceDir,
      ...(buildDir ? { buildDir } : {}),
      ...(vercelConfig ? { vercelConfig } : {}),
      hosting: hosting as WebSiteHosting,
      domain,
      deployCommand,
      owner,
      status: status as WebSiteStatus,
    });
  }

  const retiredRaw = Array.isArray(doc.retiredPaths) ? doc.retiredPaths : [];
  const retiredPaths: RetiredWebPathEntry[] = [];
  const retiredTargets = new Set<string>();

  for (const item of retiredRaw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('retiredPaths entry must be an object');
    }
    const row = item as Record<string, unknown>;
    const target = typeof row.target === 'string' ? row.target.trim() : '';
    const replacedBySite = typeof row.replacedBySite === 'string' ? row.replacedBySite.trim() : '';
    const redirectUrl = typeof row.redirectUrl === 'string' ? row.redirectUrl.trim() : '';
    const reason = typeof row.reason === 'string' ? row.reason.trim() : '';

    if (!target || !replacedBySite || !redirectUrl || !reason) {
      throw new Error(`incomplete retiredPaths entry: ${target || 'unknown'}`);
    }
    if (!seenIds.has(replacedBySite)) {
      throw new Error(`retired target ${target} references unknown replacedBySite: ${replacedBySite}`);
    }
    retiredTargets.add(target.toLowerCase());
    retiredPaths.push({ target, replacedBySite, redirectUrl, reason });
  }

  // Ensure no active site points to a retired legacy path or domain
  for (const site of sites) {
    if (site.status !== 'active') continue;
    if (
      retiredTargets.has(site.sourceDir.toLowerCase()) ||
      (site.buildDir && retiredTargets.has(site.buildDir.toLowerCase())) ||
      retiredTargets.has(site.domain.toLowerCase())
    ) {
      throw new Error(`active site ${site.id} still references a retired legacy target`);
    }
  }

  return { version: 1, sites, retiredPaths };
}

export function loadWebSitesLedger(repoRoot: string): WebSitesLedger {
  const fullPath = join(repoRoot, WEB_SITES_LEDGER_REL_PATH);
  if (!existsSync(fullPath)) {
    throw new Error(`web-sites ledger missing at ${fullPath}`);
  }
  const parsed: unknown = parseYaml(readFileSync(fullPath, 'utf8'));
  return validateWebSitesLedger(parsed);
}

export function resolveSiteDeployPlan(ledger: WebSitesLedger, siteId: string): WebSiteEntry {
  const found = ledger.sites.find((s) => s.id === siteId);
  if (!found) {
    throw new Error(`unknown web site id: ${siteId}`);
  }
  if (found.status !== 'active') {
    throw new Error(`web site ${siteId} is retired and cannot be deployed`);
  }
  return found;
}

export function checkRetiredWebTarget(
  ledger: WebSitesLedger,
  targetPathOrUrl: string,
): { readonly retired: false } | { readonly retired: true; readonly entry: RetiredWebPathEntry } {
  const normalized = targetPathOrUrl.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
  const match = ledger.retiredPaths.find((r) => {
    const retiredNorm = r.target.replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
    return normalized === retiredNorm || normalized.startsWith(`${retiredNorm}/`);
  });
  return match ? { retired: true, entry: match } : { retired: false };
}

/** Compare independently discovered public deployment domains against the ledger.
 * Unknown public deployments are warnings, not permission to deploy them.
 * Failure to read or validate the ledger is deliberately propagated to the caller.
 */
export function lintPublicDeployments(repoRoot: string, observedDomains: readonly string[]): string[] {
  const ledger = loadWebSitesLedger(repoRoot);
  const raw = parseYaml(readFileSync(join(repoRoot, WEB_SITES_LEDGER_REL_PATH), 'utf8')) as {
    externalInventory?: { domain?: string }[];
  };
  const known = new Set([
    ...ledger.sites.map(site => site.domain),
    ...(raw.externalInventory ?? []).map(site => site.domain?.toLowerCase()),
    ...ledger.retiredPaths.map(path => path.target.toLowerCase()),
  ]);
  return observedDomains.filter(domain => !known.has(domain.trim().toLowerCase()))
    .map(domain => `unregistered public deployment: ${domain}`);
}
