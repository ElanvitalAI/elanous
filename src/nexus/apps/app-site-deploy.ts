import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, relative, resolve, sep, join } from 'node:path';
import { publicAppAddress } from './console-address.js';
import { resolveAppDeploymentOwner, type AppMemberOwnerReceipt } from './app-deployment-owner.js';
import { parseAppManifest } from './app-contract.js';
import { planAppApiRoleChecks } from './app-api-contract-check.js';
import { loadNexusAppHost } from './app-host.js';
import { DEFAULT_APP_PROMOTE_RECEIPT_TTL_MS } from './app-promote.js';
import { verifiedAppDeploymentUrl } from './app-publish.js';
import type { AppSimulationStore } from './app-simulation-db.js';
import { parsePublicAppHost } from '../../relay/relay-server.js';
import type { AppDeployPublishHook } from '../../agent/app-deploy-plugin.js';
import { terminateTree } from '../../shell-primitive/terminate-tree.js';

const APP_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TEMPLATE_ID = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const SIMULATION_RECEIPT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_BODY_BYTES = 4_096;
const LECTURE_TEMPLATE_ID = 'next-app-lecture-scrap';
const LECTURE_APP_SLUG = 'lecture-scrap';
const LECTURE_VERIFY_TEXT = '분산 시스템 특강';
const APP_SESSION_COOKIE = '__Host-app-session';
const APP_SESSION_TOKEN = /^aps_[A-Za-z0-9_-]{32,4092}$/;

export interface AppSiteDeploymentSource {
  readonly appRoot: string;
  readonly appSlug?: string;
}

export interface AppSiteDeploymentBuild {
  readonly appRoot: string;
  /** Non-empty text that must be visible in the published document. */
  readonly verifyText: string;
}

export interface AppSiteDeploymentOwner extends AppMemberOwnerReceipt {}

export interface AppSiteDeploymentRuntime {
  /** Resolves the authenticated member through GET /v1/members/owner; simulations inject that response. */
  readonly resolveOwner: (request: Request, appSlug: string) => Promise<AppSiteDeploymentOwner | null>;
  readonly configuredPublicUserId?: string;
  readonly createFromTemplate: (input: { appSlug: string; templateId: string; userSlug: string; owner: AppSiteDeploymentOwner }) => Promise<AppSiteDeploymentSource>;
  /** Resolves an existing generated static app source directory validated against app.yaml (APP-DEPLOY-GENERAL). */
  readonly resolveExistingSource?: (input: { appSlug: string; userSlug: string; owner: AppSiteDeploymentOwner }) => Promise<AppSiteDeploymentSource>;
  /** Optional UX SELF-PROOF simulation receipt verifier; when wired, deploy requires a valid simulationReceipt. */
  readonly verifySimulationReceipt?: (input: { appSlug: string; receiptId: string; owner: AppSiteDeploymentOwner }) => Promise<boolean>;
  /** Trusted server-side real-host contract verification for this exact source and build. */
  readonly verifyRealHostContract?: (input: { appSlug: string; source: AppSiteDeploymentSource; build: AppSiteDeploymentBuild; owner: AppSiteDeploymentOwner }) => Promise<boolean>;
  /** Optional default template id for verified publisher hook when deploying via template mode. */
  readonly defaultTemplateId?: string;
  /** Removes only a source directory created by this deployment attempt. */
  readonly discard?: (source: AppSiteDeploymentSource) => Promise<void>;
  readonly build: (input: { appSlug: string; source: AppSiteDeploymentSource }) => Promise<AppSiteDeploymentBuild>;
  readonly publish: (input: { appSlug: string; userSlug: string; publicUrl: string; build: AppSiteDeploymentBuild; owner: AppSiteDeploymentOwner }) => Promise<void>;
  /** Removes the mounted public address for an authenticated owner. */
  readonly takeDown?: (input: { appSlug: string; publicUrl: string; owner: AppSiteDeploymentOwner }) => Promise<void>;
  readonly verify: (input: { publicUrl: string; verifyText: string }) => Promise<{ status: number; body: string }>;
  /** Persist the member board result only after the deployed content has been verified. */
  readonly recordPublished?: (input: { appSlug: string; owner: AppSiteDeploymentOwner; publicUrl: string; runId: string }) => Promise<void>;
  readonly recordTakenDown?: (input: { appSlug: string; owner: AppSiteDeploymentOwner; publicUrl: string }) => Promise<void>;
  /** Optional shared lock that serializes source publication with receipt-gated promotion. */
  readonly withSourceLock?: <T>(appSlug: string, run: (assertHeld: () => void) => T | Promise<T>) => Promise<T>;
}

export type AppSiteDeploymentOperations = Pick<AppSiteDeploymentRuntime,
  'createFromTemplate' | 'build' | 'publish' | 'verify'> & Partial<Pick<AppSiteDeploymentRuntime, 'discard' | 'resolveExistingSource'>>;

/** Calls the NM-1 endpoint and forwards only the app-session credentials supplied by the caller. */
export async function fetchAppMemberOwner(
  request: Request,
  appSlug: string,
  endpointOrigin: string,
  fetcher: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
): Promise<AppSiteDeploymentOwner | null> {
  const rawCookie = request.headers.get('cookie') ?? '';
  const appCookieParts = rawCookie.split(';').map(part => part.trim())
    .filter(part => part.slice(0, part.indexOf('=')).trim() === APP_SESSION_COOKIE);
  if (appCookieParts.length > 1) return null;
  const cookieToken = appCookieParts.length === 1
    ? appCookieParts[0]!.slice(appCookieParts[0]!.indexOf('=') + 1).trim()
    : undefined;
  const rawAuthorization = request.headers.get('authorization') ?? '';
  const bearer = /^Bearer (aps_[A-Za-z0-9_-]{32,4092})$/i.exec(rawAuthorization)?.[1];
  if (cookieToken !== undefined && !APP_SESSION_TOKEN.test(cookieToken)) return null;
  if (cookieToken === undefined && !bearer) return null;
  let endpoint: URL;
  try {
    const base = new URL(endpointOrigin);
    if (base.protocol !== 'http:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash) return null;
    endpoint = new URL('/v1/members/owner', base);
    endpoint.searchParams.set('appSlug', appSlug);
  } catch { return null; }
  let response: Response;
  try {
    response = await fetcher(endpoint, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(5_000),
      headers: {
        ...(cookieToken !== undefined ? { cookie: `${APP_SESSION_COOKIE}=${cookieToken}` } : { authorization: `Bearer ${bearer}` }),
        accept: 'application/json',
      },
    });
  } catch { return null; }
  if (response.status !== 200 || !/^application\/json(?:\s*;|\s*$)/i.test(response.headers.get('content-type') ?? '')) return null;
  let value: unknown;
  try { value = await response.json(); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !['memberId', 'userSlug', 'plan', 'entitlements'].includes(key))
    || typeof record.memberId !== 'string' || !record.memberId.trim()
    || typeof record.userSlug !== 'string' || typeof record.plan !== 'string'
    || !record.entitlements || typeof record.entitlements !== 'object' || Array.isArray(record.entitlements)) return null;
  return {
    memberId: record.memberId,
    userSlug: record.userSlug,
    plan: record.plan,
    entitlements: record.entitlements as Readonly<Record<string, unknown>>,
  };
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function runBuildCommand(args: readonly string[], cwd: string): Promise<void> {
  return new Promise((resolveBuild, rejectBuild) => {
    const child = spawn(process.execPath, args, {
      cwd, env: { ...process.env, CI: '1', NEXT_TELEMETRY_DISABLED: '1' },
      stdio: 'ignore', detached: process.platform !== 'win32',
    });
    let settled = false;
    const timer = setTimeout(() => {
      // KILL-TREE-ONE: SIGTERM the group, SIGKILL after the 5s grace — the shared routine.
      void terminateTree(child, { group: process.platform !== 'win32', graceMs: 5_000, pidFallback: true });
    }, 300_000);
    timer.unref();
    child.once('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectBuild(new Error('app build process failed to start'));
    });
    child.once('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolveBuild();
      else rejectBuild(new Error('app build failed'));
    });
  });
}

/** Default first-publication adapter for the approved KAIST lecture template. */
export function createLectureScrapDeploymentOperations(input: {
  readonly appsRoot: string;
  readonly templatesRoot: string;
  readonly fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  /** Test seam for the build process; production uses the real bounded subprocess runner. */
  readonly runBuild?: (args: readonly string[], cwd: string) => Promise<void>;
}): AppSiteDeploymentOperations {
  const appsRoot = resolve(input.appsRoot);
  const templatesRoot = resolve(input.templatesRoot);
  const fetchPublic = input.fetch ?? fetch;
  const runBuild = input.runBuild ?? runBuildCommand;
  const ownedDirectories = new Map<string, { dev: string; ino: string }>();
  return {
    async createFromTemplate({ appSlug, templateId }) {
      if (appSlug !== LECTURE_APP_SLUG || templateId !== LECTURE_TEMPLATE_ID) {
        throw new Error('template is not in the app deployment allowlist');
      }
      const canonicalTemplatesRoot = realpathSync(templatesRoot);
      const templatePath = join(templatesRoot, templateId);
      const templateRoot = realpathSync(templatePath);
      if (!inside(canonicalTemplatesRoot, templateRoot) || !existsSync(join(templateRoot, 'app.yaml'))) {
        throw new Error('approved app template is unavailable');
      }
      const manifest = parseAppManifest(readFileSync(join(templateRoot, 'app.yaml'), 'utf8'));
      if (!manifest.ok || manifest.manifest.slug !== appSlug) throw new Error('template app contract is invalid');
      const appRoot = join(appsRoot, appSlug);
      mkdirSync(appsRoot, { recursive: true });
      // The exclusive mkdir proves this request owns the directory before cleanup can remove it.
      mkdirSync(appRoot);
      try { cpSync(templateRoot, appRoot, { recursive: true, force: false }); }
      catch (error) { rmSync(appRoot, { recursive: true, force: true }); throw error; }
      const identity = lstatSync(appRoot, { bigint: true });
      ownedDirectories.set(appRoot, { dev: identity.dev.toString(), ino: identity.ino.toString() });
      return { appRoot, appSlug };
    },
    async discard(source) {
      const appRoot = resolve(source.appRoot);
      const owned = ownedDirectories.get(appRoot);
      if (!owned || source.appSlug !== LECTURE_APP_SLUG || !inside(appsRoot, appRoot)) return;
      try {
        const current = lstatSync(appRoot, { bigint: true });
        if (current.isDirectory() && !current.isSymbolicLink()
          && current.dev.toString() === owned.dev && current.ino.toString() === owned.ino) {
          rmSync(appRoot, { recursive: true, force: true });
        }
      } catch { /* absent source is already discarded */ }
      ownedDirectories.delete(appRoot);
    },
    async build({ appSlug, source }) {
      if (appSlug !== LECTURE_APP_SLUG || !inside(appsRoot, resolve(source.appRoot))) throw new Error('app source is outside the app root');
      await runBuild(['install', '--no-progress'], source.appRoot);
      await runBuild(['run', 'build'], source.appRoot);
      const outputRoot = resolve(source.appRoot, 'out');
      if (!inside(source.appRoot, outputRoot)) throw new Error('app build output escapes its root');
      const indexPath = join(outputRoot, 'index.html');
      const html = readFileSync(indexPath, 'utf8');
      if (!html.includes(LECTURE_VERIFY_TEXT)) throw new Error('app build output does not contain the approved template content');
      const verifyText = `elanous-deploy-${randomUUID()}`;
      if (!/<body\b[^>]*>/i.test(html)) throw new Error('app build output has no document body');
      writeFileSync(indexPath, html.replace(/<body\b[^>]*>/i, match => `${match}<span hidden data-elanous-deploy-verification="${verifyText}"></span>`));
      return { appRoot: outputRoot, verifyText };
    },
    async publish({ appSlug, userSlug, publicUrl, build }) {
      const expectedUrl = publicAppAddress({ appSlug, userSlug });
      if (publicUrl !== expectedUrl || !inside(appsRoot, resolve(build.appRoot))) throw new Error('app publish target is invalid');
      // The Nexus wire mounts the validated app root immediately after this stage.
    },
    async verify({ publicUrl, verifyText }) {
      return verifyPublicSiteDocument(fetchPublic, publicUrl, verifyText);
    },
  };
}

async function verifyPublicSiteDocument(
  fetchPublic: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  publicUrl: string,
  _verifyText: string,
): Promise<{ status: number; body: string }> {
  const parsed = new URL(publicUrl);
  const host = parsePublicAppHost(parsed.host);
  if (parsed.protocol !== 'https:' || !host || parsed.pathname !== '/') throw new Error('app verify URL is invalid');
  const response = await fetchPublic(publicUrl, { redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  const reader = response.body?.getReader();
  if (!reader) return { status: response.status, body: '' };
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 2 * 1024 * 1024) { await reader.cancel().catch(() => undefined); break; }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  return { status: response.status, body: Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('utf8') };
}

/**
 * General static-app deployment operations (APP-DEPLOY-GENERAL): accepts any valid `app.yaml`
 * static app source under `appsRoot` (or any valid template under `templatesRoot`) without
 * `lecture-scrap` hardcoding.
 */
export function createGeneralAppDeploymentOperations(input: {
  readonly appsRoot: string;
  readonly templatesRoot?: string;
  readonly fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  /** Test seam for the build process; production uses the real bounded subprocess runner. */
  readonly runBuild?: (args: readonly string[], cwd: string) => Promise<void>;
}): AppSiteDeploymentOperations {
  const appsRoot = resolve(input.appsRoot);
  const templatesRoot = input.templatesRoot ? resolve(input.templatesRoot) : undefined;
  const fetchPublic = input.fetch ?? fetch;
  const runBuild = input.runBuild ?? runBuildCommand;
  const ownedDirectories = new Map<string, { dev: string; ino: string; appSlug: string }>();

  const canonicalAppsRoot = (): string => {
    mkdirSync(appsRoot, { recursive: true });
    return realpathSync(appsRoot);
  };

  const assertValidAppYaml = (dir: string, expectedSlug?: string): void => {
    const manifestPath = join(dir, 'app.yaml');
    if (!existsSync(manifestPath)) throw new Error('app.yaml is required for general app deployment');
    const parsed = parseAppManifest(readFileSync(manifestPath, 'utf8'));
    if (!parsed.ok) throw new Error('app.yaml contract validation failed');
    if (expectedSlug && parsed.manifest.slug !== expectedSlug) {
      throw new Error('app.yaml slug does not match deployment appSlug');
    }
  };

  return {
    async resolveExistingSource({ appSlug }) {
      if (!APP_SLUG.test(appSlug) || appSlug.length > 24) throw new Error('invalid app slug');
      const root = canonicalAppsRoot();
      const candidate = join(root, appSlug);
      if (!existsSync(candidate)) throw new Error('app source directory does not exist');
      const canonicalAppRoot = realpathSync(candidate);
      if (!inside(root, canonicalAppRoot) || canonicalAppRoot === root) {
        throw new Error('app source escapes apps root');
      }
      assertValidAppYaml(canonicalAppRoot, appSlug);
      return { appRoot: canonicalAppRoot, appSlug };
    },
    async createFromTemplate({ appSlug, templateId }) {
      if (!APP_SLUG.test(appSlug) || appSlug.length > 24) throw new Error('invalid app slug');
      if (!TEMPLATE_ID.test(templateId) || !templatesRoot) throw new Error('app template root is unavailable');
      const canonicalTemplatesRoot = realpathSync(templatesRoot);
      const templateRoot = realpathSync(join(templatesRoot, templateId));
      if (!inside(canonicalTemplatesRoot, templateRoot) || templateRoot === canonicalTemplatesRoot) {
        throw new Error('app template escapes templates root');
      }
      assertValidAppYaml(templateRoot);
      const root = canonicalAppsRoot();
      const appRoot = join(root, appSlug);
      mkdirSync(appRoot);
      try { cpSync(templateRoot, appRoot, { recursive: true, force: false }); }
      catch (error) { rmSync(appRoot, { recursive: true, force: true }); throw error; }
      const identity = lstatSync(appRoot, { bigint: true });
      ownedDirectories.set(appRoot, { dev: identity.dev.toString(), ino: identity.ino.toString(), appSlug });
      return { appRoot, appSlug };
    },
    async discard(source) {
      const appRoot = resolve(source.appRoot);
      const owned = ownedDirectories.get(appRoot);
      if (!owned || !source.appSlug || source.appSlug !== owned.appSlug) return;
      const root = canonicalAppsRoot();
      if (!inside(root, appRoot)) return;
      try {
        const current = lstatSync(appRoot, { bigint: true });
        if (current.isDirectory() && !current.isSymbolicLink()
          && current.dev.toString() === owned.dev && current.ino.toString() === owned.ino) {
          rmSync(appRoot, { recursive: true, force: true });
        }
      } catch { /* absent source is already discarded */ }
      ownedDirectories.delete(appRoot);
    },
    async build({ appSlug, source }) {
      if (!APP_SLUG.test(appSlug) || appSlug.length > 24) throw new Error('invalid app slug');
      const root = canonicalAppsRoot();
      const canonicalSourceRoot = realpathSync(resolve(source.appRoot));
      if (!inside(root, canonicalSourceRoot) || canonicalSourceRoot === root) {
        throw new Error('app source is outside the app root');
      }
      assertValidAppYaml(canonicalSourceRoot, ownedDirectories.has(canonicalSourceRoot) ? undefined : appSlug);
      await runBuild(['install', '--no-progress'], canonicalSourceRoot);
      await runBuild(['run', 'build'], canonicalSourceRoot);
      const outputRoot = realpathSync(resolve(canonicalSourceRoot, 'out'));
      if (!inside(canonicalSourceRoot, outputRoot)) throw new Error('app build output escapes its root');
      const indexPath = join(outputRoot, 'index.html');
      const html = readFileSync(indexPath, 'utf8');
      if (!/<body\b[^>]*>/i.test(html)) throw new Error('app build output has no document body');
      const verifyText = `elanous-deploy-${randomUUID()}`;
      writeFileSync(indexPath, html.replace(/<body\b[^>]*>/i, match => `${match}<span hidden data-elanous-deploy-verification="${verifyText}"></span>`));
      return { appRoot: outputRoot, verifyText };
    },
    async publish({ appSlug, userSlug, publicUrl, build }) {
      verifiedAppDeploymentUrl(appSlug, userSlug, publicUrl);
      const root = canonicalAppsRoot();
      const canonicalBuildRoot = realpathSync(resolve(build.appRoot));
      if (!inside(root, canonicalBuildRoot)) throw new Error('app publish target is invalid');
    },
    async verify({ publicUrl, verifyText }) {
      return verifyPublicSiteDocument(fetchPublic, publicUrl, verifyText);
    },
  };
}

/**
 * UX SELF-PROOF simulation receipt verifier for general app deployment:
 * confirms a fresh, passed, event-backed simulation receipt exists for the exact app (and fingerprint if supplied).
 */
export function createSimulationReceiptVerifier(deps: {
  readonly simulations: Pick<AppSimulationStore, 'snapshot'>;
  readonly currentFingerprint?: (appSlug: string) => string | null;
  readonly ttlMs?: number;
  readonly now?: () => Date;
}): NonNullable<AppSiteDeploymentRuntime['verifySimulationReceipt']> {
  const ttlMs = deps.ttlMs ?? DEFAULT_APP_PROMOTE_RECEIPT_TTL_MS;
  return async ({ appSlug, receiptId }) => {
    if (!APP_SLUG.test(appSlug) || !SIMULATION_RECEIPT_ID.test(receiptId)) return false;
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) return false;
    const snapshot = deps.simulations.snapshot(appSlug);
    const receipt = snapshot.receipts.find(row => row.id === receiptId && row.appId === appSlug);
    if (!receipt || receipt.outcome !== 'passed') return false;
    if (deps.currentFingerprint) {
      const current = deps.currentFingerprint(appSlug);
      if (!current || !receipt.appFingerprint || receipt.appFingerprint !== current) return false;
    }
    const createdAt = Date.parse(receipt.createdAt);
    const now = (deps.now ?? (() => new Date()))().getTime();
    if (!Number.isFinite(createdAt) || createdAt > now || now - createdAt >= ttlMs) return false;
    return snapshot.events.some(
      event => event.appId === appSlug && event.runId === receipt.runId && event.data.receiptId === receipt.id,
    );
  };
}

export interface AppSiteDeployRawOutput {
  readonly kind: 'site-deploy';
  readonly status: 'success' | 'failed';
  readonly publicUrl?: string;
}

export interface AppSiteTakeDownRawOutput {
  readonly kind: 'site-take-down';
  readonly status: 'success' | 'failed';
  readonly publicUrl?: string;
}

function jsonError(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });
}

interface ParsedDeployRequest {
  readonly templateId?: string;
  readonly sourceMode?: 'template' | 'existing';
  readonly simulationReceipt?: string;
}

const ALLOWED_DEPLOY_REQUEST_KEYS = new Set(['templateId', 'sourceMode', 'simulationReceipt']);

async function readDeployRequest(request: Request): Promise<ParsedDeployRequest | undefined> {
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) return undefined;
  if (!request.body) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(part.value);
    }
  } catch { return undefined; }
  finally { reader.releaseLock(); }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (Object.keys(record).some(key => !ALLOWED_DEPLOY_REQUEST_KEYS.has(key))) return undefined;
    const templateId = record.templateId;
    if (templateId !== undefined && (typeof templateId !== 'string' || !TEMPLATE_ID.test(templateId))) return undefined;
    const sourceMode = record.sourceMode;
    if (sourceMode !== undefined && sourceMode !== 'template' && sourceMode !== 'existing') return undefined;
    const simulationReceipt = record.simulationReceipt;
    if (simulationReceipt !== undefined && (typeof simulationReceipt !== 'string' || !SIMULATION_RECEIPT_ID.test(simulationReceipt))) return undefined;
    if (sourceMode === 'existing' && templateId !== undefined) return undefined;
    if (sourceMode === 'template' && templateId === undefined) return undefined;
    return {
      ...(templateId !== undefined ? { templateId } : {}),
      ...(sourceMode !== undefined ? { sourceMode } : {}),
      ...(simulationReceipt !== undefined ? { simulationReceipt } : {}),
    };
  } catch { return undefined; }
}

/** Owner-only Nexus hook. Every stage is injected so simulation can exercise the same API without a real publish. */
/**
 * Server-side real-host contract verification for a built app before public publish:
 * validates the manifest and, when API endpoints are declared, mounts the app on an
 * isolated `NexusAppHost` instance to verify real host loading and contract compilation.
 */
export async function verifyBuiltAppRealHostContract(input: {
  readonly appSlug: string;
  readonly source: AppSiteDeploymentSource;
  readonly owner: AppSiteDeploymentOwner;
  readonly publicUserSlug?: string;
}): Promise<boolean> {
  const manifestPath = join(input.source.appRoot, 'app.yaml');
  if (!existsSync(manifestPath)) return false;
  let parsed: ReturnType<typeof parseAppManifest>;
  try {
    parsed = parseAppManifest(readFileSync(manifestPath, 'utf8'));
  } catch {
    return false;
  }
  if (!parsed.ok || parsed.manifest.slug !== input.appSlug) return false;
  if (planAppApiRoleChecks(parsed.manifest).length === 0) return true;
  const sourceRoot = resolve(input.source.appRoot);
  if (basename(sourceRoot) !== input.appSlug) return false;
  const tempRoot = mkdtempSync(join(tmpdir(), 'nexus-real-host-contract-'));
  let loaded: ReturnType<typeof loadNexusAppHost> | undefined;
  try {
    loaded = loadNexusAppHost(dirname(sourceRoot), undefined, {
      dir: join(tempRoot, 'auth'),
      key: randomBytes(32).toString('hex'),
      protectionDirectory: join(tempRoot, 'protection'),
      databaseDirectory: join(tempRoot, 'db'),
    }, input.publicUserSlug);
    return loaded.appHost.slugs.includes(input.appSlug);
  } catch {
    return false;
  } finally {
    loaded?.appHost.close();
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

export function createAppSiteDeployRoute(runtime?: AppSiteDeploymentRuntime) {
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    const match = /^\/v1\/apps\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/deploy$/.exec(url.pathname);
    if (!match) return undefined;
    if (request.method.toUpperCase() !== 'POST') return jsonError('method-not-allowed', 405);
    const appSlug = match[1]!;
    if (!APP_SLUG.test(appSlug) || appSlug.length > 24) return jsonError('invalid-app-slug', 400);
    if (!runtime) return jsonError('app-site-deploy-not-wired', 503);
    let owner: AppSiteDeploymentOwner | null = null;
    try { owner = await runtime.resolveOwner(request, appSlug); } catch { /* fail closed */ }
    if (!owner) return jsonError('unauthorized', 401);
    let userSlug: string;
    try { userSlug = resolveAppDeploymentOwner('member', runtime.configuredPublicUserId, owner); }
    catch { return jsonError('unauthorized', 401); }
    if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get('content-type') ?? '')) return jsonError('json-required', 415);
    const parsedRequest = await readDeployRequest(request);
    if (!parsedRequest) return jsonError('invalid-deploy-request', 400);
    const useExistingSource = parsedRequest.sourceMode === 'existing'
      || (parsedRequest.templateId === undefined && runtime.resolveExistingSource !== undefined);
    if (useExistingSource && !runtime.resolveExistingSource) return jsonError('invalid-deploy-request', 400);
    if (!useExistingSource && !parsedRequest.templateId) return jsonError('invalid-deploy-request', 400);
    if (runtime.verifySimulationReceipt) {
      if (!parsedRequest.simulationReceipt) return jsonError('simulation-receipt-required', 403);
      let receiptOk = false;
      try {
        receiptOk = await runtime.verifySimulationReceipt({ appSlug, receiptId: parsedRequest.simulationReceipt, owner });
      } catch { /* fail closed */ }
      if (!receiptOk) return jsonError('simulation-receipt-invalid', 403);
    }
    const runId = randomUUID();
    const deploy = async (assertLockHeld: () => void = () => undefined): Promise<Response> => {
      let publicUrl: string | undefined;
      let source: AppSiteDeploymentSource | undefined;
      try {
        publicUrl = publicAppAddress({ appSlug, userSlug });
        verifiedAppDeploymentUrl(appSlug, userSlug, publicUrl);
        source = useExistingSource
          ? await runtime.resolveExistingSource!({ appSlug, userSlug, owner })
          : await runtime.createFromTemplate({ appSlug, templateId: parsedRequest.templateId!, userSlug, owner });
        const build = await runtime.build({ appSlug, source });
        if (!build.verifyText.trim()) throw new Error('build verification text is required');
        assertLockHeld();
        const verifyRealHostContract = runtime.verifyRealHostContract
          ?? (runtime.verifySimulationReceipt || existsSync(join(source.appRoot, 'app.yaml'))
            ? ({ appSlug: slug, source: src, owner: appOwner }) =>
                verifyBuiltAppRealHostContract({ appSlug: slug, source: src, owner: appOwner, publicUserSlug: runtime.configuredPublicUserId })
            : undefined);
        if (verifyRealHostContract && await verifyRealHostContract({ appSlug, source, build, owner }) !== true) {
          await runtime.discard?.(source);
          return jsonError('real-host-contract-failed', 403);
        }
        // The source lock's live-holder policy keeps it owned across this awaited publish call.
        assertLockHeld();
        await runtime.publish({ appSlug, userSlug, publicUrl, build, owner });
        assertLockHeld();
        const verified = await runtime.verify({ publicUrl, verifyText: build.verifyText });
        if (verified.status !== 200 || !verified.body.includes(build.verifyText)) throw new Error('published app verification failed');
        await runtime.recordPublished?.({ appSlug, owner, publicUrl, runId });
        const rawOutput: AppSiteDeployRawOutput = { kind: 'site-deploy', status: 'success', publicUrl };
        return Response.json({ rawOutput }, { status: 200, headers: { 'cache-control': 'no-store' } });
      } catch {
        if (source) {
          try { await runtime.discard?.(source); } catch { /* preserve the deployment failure response */ }
        }
        const rawOutput: AppSiteDeployRawOutput = { kind: 'site-deploy', status: 'failed' };
        return Response.json({ rawOutput }, { status: 502, headers: { 'cache-control': 'no-store' } });
      }
    };
    try { return runtime.withSourceLock ? await runtime.withSourceLock(appSlug, assertHeld => deploy(assertHeld)) : await deploy(); }
    catch { return jsonError('app-source-lock-unavailable', 503); }
  };
}

/** Owner-only removal route for a deployed app address. It uses the same owner resolver as deployment. */
export function createAppSiteTakeDownRoute(runtime?: AppSiteDeploymentRuntime) {
  return async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    const match = /^\/v1\/apps\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/deploy$/.exec(url.pathname);
    if (!match) return undefined;
    if (request.method.toUpperCase() !== 'DELETE') return undefined;
    const appSlug = match[1]!;
    if (!runtime) return jsonError('app-site-deploy-not-wired', 503);
    let owner: AppSiteDeploymentOwner | null = null;
    try { owner = await runtime.resolveOwner(request, appSlug); } catch { /* fail closed */ }
    if (!owner) return jsonError('unauthorized', 401);
    let userSlug: string;
    try { userSlug = resolveAppDeploymentOwner('member', runtime.configuredPublicUserId, owner); }
    catch { return jsonError('unauthorized', 401); }
    const publicUrl = publicAppAddress({ appSlug, userSlug });
    if (!runtime.takeDown) return jsonError('app-site-take-down-not-wired', 503);
    try {
      await runtime.takeDown({ appSlug, publicUrl, owner });
      await runtime.recordTakenDown?.({ appSlug, publicUrl, owner });
      const rawOutput: AppSiteTakeDownRawOutput = { kind: 'site-take-down', status: 'success', publicUrl };
      return Response.json({ rawOutput }, { status: 200, headers: { 'cache-control': 'no-store' } });
    } catch {
      const rawOutput: AppSiteTakeDownRawOutput = { kind: 'site-take-down', status: 'failed' };
      return Response.json({ rawOutput }, { status: 502, headers: { 'cache-control': 'no-store' } });
    }
  };
}

/** The agent tool enters the same bounded build/publish/verify route with a server-verified owner receipt. */
export function createVerifiedAppSiteDeployPublisher(runtime: AppSiteDeploymentRuntime): AppDeployPublishHook {
  return {
    async publish({ appId, ownerUserId, owner, simulationReceipt }) {
      if (!APP_SLUG.test(appId) || appId.length > 24 || owner.appSlug !== appId
        || ownerUserId !== resolveAppDeploymentOwner('member', runtime.configuredPublicUserId, owner)) {
        throw new Error('app deployment owner mismatch');
      }
      const route = createAppSiteDeployRoute({ ...runtime, resolveOwner: async () => owner });
      const payload: Record<string, string> = runtime.resolveExistingSource && !runtime.defaultTemplateId
        ? { sourceMode: 'existing' }
        : { templateId: runtime.defaultTemplateId ?? LECTURE_TEMPLATE_ID };
      if (typeof simulationReceipt === 'string' && simulationReceipt.trim()) {
        payload.simulationReceipt = simulationReceipt.trim();
      }
      const response = await route(new Request(`http://localhost/v1/apps/${appId}/deploy`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }));
      if (!response?.ok) throw new Error('app site deployment failed');
      const result: unknown = await response.json();
      const output = (result as { rawOutput?: AppSiteDeployRawOutput } | null)?.rawOutput;
      if (output?.status !== 'success' || !output.publicUrl) throw new Error('app site deployment returned no public URL');
      return { publicUrl: output.publicUrl };
    },
    async verifyPublicUrl(publicUrl) {
      try {
        const response = await runtime.verify({ publicUrl, verifyText: '' });
        return response.status === 200;
      } catch { return false; }
    },
  };
}
