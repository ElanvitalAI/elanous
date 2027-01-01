import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { compare as compareSemver } from 'semver';
import { listWizardDrafts, saveWizardDraft, type WizardResearchDraft } from '../../plugins/maker/wizard-generate.js';
import { dirname, join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { loadPluginManifestFromDir } from '../../plugins/core/manifest.js';
import { knownPackIds } from '../../plugins/core/known-packs.js';
import { isDeclarationOnlyStudio, listStudios } from '../../plugins/core/studio.js';
import { BUILTIN_DIR, USER_DIR } from '../../plugins/core/host.js';
import { mayUseFeature, type FeatureViewer } from '../../members/feature-access.js';
import { createCompanyWorkspaceStore } from '../../members/company-workspace.js';
import { debug } from '../../debug/log.js';
import { OFFICIAL_INDEX_KEYS } from '../../market/official-keys.js';
import { verifyIndex, type MarketplaceIndex } from '../../market/signed-index.js';
import { bringBackPluginFiles, installPlugin, keptFiles, listInstalledPlugins, removePlugin, type InstallEvent } from '../../plugins/install/plugin-install.js';
import { updateMarket, type MarketFetchOptions } from '../../plugins/install/market-fetch.js';
import { userConfigPath } from '../../user-config.js';
import { jsonResponse } from './json-response.js';
import { checkAuth } from './meta-auth.js';
import type { MetaApiOpts } from './meta-api-opts.js';

export type MarketSignature = 'ok' | 'missing' | 'unknown-key' | 'malformed' | 'stale';
export interface MarketPlugin {
  name: string;
  version: string;
  description?: string;
  category?: string;
  capabilities: string[];
  connectors: Array<{ id: string; kind: string; userConfig: Array<{ key: string; label: string; secret: boolean }> }>;
  graphs?: string[];
  pricing: MarketplaceIndex['plugins'][number]['ai.elanous']['pricing'];
  sha256: string;
  featureState?: 'open' | 'preview' | 'hidden' | 'invalid';
}
export interface MarketIndexResponse {
  markets: Array<{ name: string; signature: MarketSignature; detail?: string; plugins: MarketPlugin[] }>;
}

// These are built-in jobs, while their installed packages remain available to the runtime.
const INTERNAL_JOBS = new Set(['plugin-gap', 'market-chain-steward', 'weekly-rnd-rollup']);

function projectPlugins(index: unknown, market: string, viewer?: FeatureViewer): MarketPlugin[] {
  if (!index || typeof index !== 'object') return [];
  const value = index as Partial<MarketplaceIndex>;
  if (value.name !== market || !Array.isArray(value.plugins)) return [];
  return value.plugins.flatMap((plugin): MarketPlugin[] => {
    if (!plugin || typeof plugin.name !== 'string' || typeof plugin.version !== 'string' ||
      typeof plugin.artifact?.sha256 !== 'string' || !plugin['ai.elanous'] ||
      !Array.isArray(plugin['ai.elanous'].capabilities) || !Array.isArray(plugin['ai.elanous'].connectors) ||
      !plugin['ai.elanous'].pricing || typeof plugin['ai.elanous'].pricing.model !== 'string') return [];
    if (INTERNAL_JOBS.has(plugin.name)) return [];
    const decision = mayUseFeature(plugin.name, viewer);
    if (!decision.allowed) return [];
    const ai = plugin['ai.elanous'];
    return [{
      name: plugin.name, version: plugin.version,
      ...(typeof plugin.description === 'string' ? { description: plugin.description } : {}),
      ...(typeof plugin.category === 'string' ? { category: plugin.category } : {}),
      capabilities: ai.capabilities.filter((item): item is string => typeof item === 'string'),
      connectors: ai.connectors.flatMap(connector => {
        if (!connector || typeof connector.id !== 'string' || typeof connector.kind !== 'string' || !Array.isArray(connector.userConfig)) return [];
        return [{ id: connector.id, kind: connector.kind, userConfig: connector.userConfig.flatMap(field =>
          field && typeof field.key === 'string' && typeof field.label === 'string' && typeof field.secret === 'boolean'
            ? [{ key: field.key, label: field.label, secret: field.secret }] : []) }];
      }),
      ...(Array.isArray(ai.graphs) ? { graphs: ai.graphs.filter((item): item is string => typeof item === 'string') } : {}),
      pricing: {
        model: ai.pricing.model,
        ...(typeof ai.pricing.amount === 'number' ? { amount: ai.pricing.amount } : {}),
        ...(typeof ai.pricing.currency === 'string' ? { currency: ai.pricing.currency } : {}),
        ...(typeof ai.pricing.period === 'string' ? { period: ai.pricing.period } : {}),
      },
      sha256: plugin.artifact.sha256, featureState: decision.state,
    }];
  });
}

export function readMarketIndex(root = elanousStateRoot(), trustedKeys: ReadonlyArray<{ keyId: string; publicKey: string }> = [], viewer?: FeatureViewer): MarketIndexResponse {
  const base = join(root, 'markets');
  const markets: MarketIndexResponse['markets'] = [];
  if (existsSync(base)) for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(base, entry.name);
    const indexPath = [join(dir, 'marketplace.json'), join(dir, '.agents', 'plugins', 'marketplace.json')].find(existsSync);
    if (!indexPath) {
      markets.push({ name: entry.name, signature: 'malformed', detail: '마켓 인덱스를 찾지 못했습니다.', plugins: [] });
      continue;
    }
    let signature: MarketSignature = 'missing';
    let detail: string | undefined;
    let index: unknown;
    try {
      const bytes = readFileSync(indexPath);
      const signaturePath = join(dirname(indexPath), 'index.sig');
      if (existsSync(signaturePath)) {
        const checked = verifyIndex({ marketplaceBytes: bytes, signatureText: readFileSync(signaturePath, 'utf8'), trustedKeys: [...OFFICIAL_INDEX_KEYS, ...trustedKeys] });
        if (checked.ok) { signature = 'ok'; index = checked.index; }
        else {
          signature = checked.reason === 'unknown-key' ? 'unknown-key' : checked.reason === 'malformed' ? 'malformed' : 'stale';
          detail = checked.detail;
        }
      }
      if (!index) index = JSON.parse(bytes.toString('utf8')) as unknown;
    } catch {
      signature = 'malformed';
      detail = 'marketplace.json or index.sig could not be read';
    }
    const plugins = projectPlugins(index, entry.name, viewer);
    if (!index || !Array.isArray((index as MarketplaceIndex).plugins) || (index as MarketplaceIndex).name !== entry.name) {
      signature = 'malformed';
      detail = 'marketplace.json: invalid market index';
    }
    markets.push({ name: entry.name, signature, ...(detail ? { detail: '마켓 인덱스를 확인하지 못했습니다.' } : {}), plugins });
  }
  markets.sort((a, b) => a.name.localeCompare(b.name));
  debug.log('nexus.plugins-market', 'index', { markets: markets.length, ok: markets.filter(m => m.signature === 'ok').length, notOk: markets.filter(m => m.signature !== 'ok').length });
  return { markets };
}

function configuredTrustedKeys(path = userConfigPath()): Array<{ keyId: string; publicKey: string }> {
  try {
    const config: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) return [];
    const market = (config as Record<string, unknown>).market;
    if (!market || typeof market !== 'object' || Array.isArray(market)) return [];
    const keys = (market as Record<string, unknown>).trustedKeys;
    if (!Array.isArray(keys)) return [];
    return keys.filter((key): key is { keyId: string; publicKey: string } =>
      key !== null && typeof key === 'object' && !Array.isArray(key) &&
      typeof key.keyId === 'string' && typeof key.publicKey === 'string');
  } catch { return []; }
}

export function handlePluginsIndexGet(req: Request, opts: MetaApiOpts, root?: string, configPath?: string): Response {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  return jsonResponse(readMarketIndex(root, configuredTrustedKeys(configPath), opts.featureViewer?.(req)));
}

export function handlePluginWizardList(req: Request, opts: MetaApiOpts, root = elanousStateRoot()): Response {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  return jsonResponse({ plugins: listWizardDrafts(join(root, 'plugins-local')) });
}

export async function handlePluginWizardSave(req: Request, opts: MetaApiOpts, root = elanousStateRoot()): Promise<Response> {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'bad_request' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'bad_request' }, 400);
  const input = body as { name?: unknown; draft?: unknown; regenerate?: unknown };
  if (typeof input.name !== 'string' || !/^[a-z0-9][a-z0-9-]{1,31}$/.test(input.name) ||
    !input.draft || typeof input.draft !== 'object' || Array.isArray(input.draft) ||
    (input.regenerate !== undefined && typeof input.regenerate !== 'boolean')) return jsonResponse({ error: 'bad_request' }, 400);
  try {
    saveWizardDraft(join(root, 'plugins-local'), input.name, input.draft as WizardResearchDraft, input.regenerate === true);
    return jsonResponse({ name: input.name, saved: true });
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'invalid draft';
    return jsonResponse({ error: 'invalid_wizard_draft', reason: /already exists|research draft/.test(reason) ? reason : 'invalid draft' }, 422);
  }
}

export function handlePluginsGet(req: Request, opts: MetaApiOpts, root?: string): Response {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  return jsonResponse(listInstalledPlugins(root).filter(plugin => !INTERNAL_JOBS.has(plugin.name)).map(plugin => {
    // This is a declaration check only: never import a market studio to decide whether it can open.
    try {
      const loaded = loadPluginManifestFromDir(plugin.path, { id: plugin.name, main: './plugin.ts', allowClaudeManifest: true });
      if (!loaded.manifest.studio) return plugin;
      const present = (path: string) => {
        try { lstatSync(path); return true; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
      };
      if (!statSync(plugin.path).isDirectory()) throw new Error('studio directory unavailable');
      const declarationOnly = loaded.manifest.id === plugin.name && isDeclarationOnlyStudio(loaded, present(join(plugin.path, 'plugin.ts')))
        && !present(join(plugin.path, loaded.manifest.main));
      return { ...plugin, studioBoundary: declarationOnly ? 'declaration-only' : 'unavailable' };
    } catch {
      return { ...plugin, studioBoundary: 'unknown' };
    }
  }));
}

export async function handleStudiosGet(req: Request, opts: MetaApiOpts, root?: string, pluginDirs: readonly string[] = [BUILTIN_DIR, USER_DIR]): Promise<Response> {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  try {
    const stateRoot = root ?? elanousStateRoot();
    const ledgerPath = join(stateRoot, 'plugins', 'installed.json');
    let ledger: unknown = [];
    try { ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (!Array.isArray(ledger) || !ledger.every(row => row && typeof row.market === 'string' && typeof row.name === 'string' && typeof row.version === 'string')) throw new Error('invalid plugin ledger');
    const registered = new Set(ledger.map(row => `${row.market}/${row.name}/${row.version}`));
    const manifests = new Map<string, ReturnType<typeof loadPluginManifestFromDir>['manifest']>();
    const editions = new Map<string, string>();
    const scan = (path: string, id: string, installed = false) => {
      try {
        if (!statSync(path).isDirectory()) return;
        const loaded = loadPluginManifestFromDir(path, { id, main: './plugin.ts', allowClaudeManifest: installed });
        if (!loaded.manifest.studio || (installed && loaded.manifest.id !== id)) return;
        if (!existsSync(join(path, loaded.manifest.main)) && !isDeclarationOnlyStudio(loaded, existsSync(join(path, 'plugin.ts')))) return;
        const held = editions.get(loaded.manifest.id);
        // An update installs the new edition beside the old one. The screen opens the newest, as the host does.
        let newer = false;
        if (installed && held !== undefined) { try { newer = compareSemver(loaded.manifest.version, held) > 0; } catch { newer = false; } }
        if (!installed || held === undefined || newer) {
          manifests.set(loaded.manifest.id, loaded.manifest);
          editions.set(loaded.manifest.id, loaded.manifest.version);
        }
      } catch { /* invalid declarations are not offered */ }
    };
    for (const dir of pluginDirs) {
      let entries: string[];
      try { entries = readdirSync(dir); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue; throw error; }
      // Keep discovery order stable across filesystems while retaining directory precedence.
      for (const entry of entries.sort().reverse()) scan(join(dir, entry), entry);
    }
    for (const item of listInstalledPlugins(stateRoot)) {
      if (registered.has(`${item.market}/${item.name}/${item.version}`)) scan(item.path, item.name, true);
    }
    const known = new Set(knownPackIds(undefined, root));
    const studios = listStudios(manifests.values()).map(studio => {
      const accessDecision = mayUseFeature(studio.id, { ...opts.featureViewer?.(req), studio: studio.access, studioId: studio.id,
        workspaceStore: createCompanyWorkspaceStore({ path: join(stateRoot, 'company-workspace.json') }) });
      return { ...studio, accessDecision, missingPacks: studio.packs.filter(pack => !known.has(pack)) };
    }).filter(studio => studio.accessDecision.state !== 'invalid' && (studio.accessDecision.state !== 'hidden' || studio.accessDecision.allowed)
      // a studio that declares itself hidden is not named to anyone it is not open for
      && (studio.access.mode !== 'hidden' || studio.accessDecision.allowed));
    return jsonResponse({ studios });
  } catch {
    return jsonResponse({ error: 'studio discovery failed' }, 500);
  }
}

const MARKET_NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;
const MARKET_SPEC = /^[a-z0-9][a-z0-9-]{1,39}@[a-z0-9][a-z0-9-]{1,39}$/;

/** 실패 원인 한 줄 — 사용자가 «왜» 를 볼 수 있게(2026-09-29 실물: «설치 중 오류가 발생했습니다» 만 보여 아티팩트 누락을 못 봤다). 홈 경로는 `~` 로 · 200자 · 한 줄. */
export function safeDetail(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : undefined;
  if (!message) return undefined;
  return message.replace(/\/(?:Users|home)\/[^/\s]+/g, '~').replace(/\s+/g, ' ').trim().slice(0, 200) || undefined;
}

function safeReason(error: unknown): string {
  const reason = error && typeof error === 'object' && 'reason' in error ? error.reason : undefined;
  return typeof reason === 'string' && ['signature', 'scan', 'consent-denied', 'credentials', 'conflict', 'io'].includes(reason)
    ? reason : 'io';
}

export async function handlePluginsMarketRefresh(req: Request, name: string, opts: MetaApiOpts, fetchOptions: MarketFetchOptions = {}): Promise<Response> {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  if (!MARKET_NAME.test(name)) return jsonResponse({ ok: false, reason: 'invalid-market' }, 400);
  try {
    const result = await updateMarket(name, fetchOptions);
    const plugins = projectPlugins(result.index, name, opts.featureViewer?.(req));
    debug.log('nexus.plugins-market', 'refresh', { name, ok: true, count: plugins.length });
    return jsonResponse({ ok: true, plugins });
  } catch (error) {
    const reason = safeReason(error);
    debug.log('nexus.plugins-market', 'refresh', { name, ok: false, reason });
    return jsonResponse({ ok: false, reason });
  }
}

export async function handlePluginsInstall(req: Request, opts: MetaApiOpts, root?: string, configPath?: string): Promise<Response> {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'bad_request' }, 400); }
  const input = body as { spec?: unknown; acceptedCapabilities?: unknown } | null;
  if (!input || typeof input.spec !== 'string' || !MARKET_SPEC.test(input.spec) ||
    !Array.isArray(input.acceptedCapabilities) || !input.acceptedCapabilities.every(cap => typeof cap === 'string')) {
    return jsonResponse({ error: 'bad_request' }, 400);
  }
  const spec = input.spec;
  if (!mayUseFeature(spec.split('@')[0]!, opts.featureViewer?.(req)).allowed) return jsonResponse({ error: '기능을 사용할 수 없습니다. / Feature unavailable.' }, 404); // 출처: marketplace spec is name@market; 404 means unavailable.
  const accepted = new Set(input.acceptedCapabilities as string[]);
  const trustedKeys = configuredTrustedKeys(configPath);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      const send = (value: Record<string, unknown>) => controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
      const onEvent = (event: InstallEvent) => {
        if (event.event === 'consent') send({ event: 'consent', capabilities: event.capabilities, required: event.required });
        else if (event.event === 'credentials') send({ event: 'credentials', required: event.connectors.some(c => c.fields.length > 0) });
        // The screen that takes a studio needs the edition that landed: a bare «done» cannot tell an update from a repeat.
        else if (event.event === 'done') send({ event: 'done', plugin: event.plugin, version: event.version });
        else send({ event: event.event });
      };
      try {
        await installPlugin(spec, {
          ...(root ? { root } : {}), trustedKeys: [...OFFICIAL_INDEX_KEYS, ...trustedKeys],
          onEvent, consent: capabilities => capabilities.every(cap => accepted.has(cap)),
        });
        debug.log('nexus.plugins-market', 'install', { spec, ok: true });
      } catch (error) {
        const reason = safeReason(error);
        const detail = safeDetail(error);
        debug.log('nexus.plugins-market', 'install', { spec, ok: false, reason, ...(detail ? { detail } : {}) });
        send({ event: 'failed', reason, ...(detail ? { detail } : {}) });
      } finally { controller.close(); }
    },
  });
  return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
}

/** Folders of removed studios that hold files the person made. */
export function handlePluginsKeptGet(req: Request, opts: MetaApiOpts, root?: string): Response {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  return jsonResponse(keptFiles(root ?? elanousStateRoot()));
}

export function handlePluginsBringBack(req: Request, name: string, opts: MetaApiOpts, root?: string): Response {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  if (!MARKET_NAME.test(name)) return jsonResponse({ error: 'bad_request' }, 400);
  try {
    const result = bringBackPluginFiles(name, root);
    debug.log('nexus.plugins-market', 'bring-back', { name, ...result });
    return jsonResponse(result);
  } catch (error) {
    const reason = safeReason(error);
    debug.log('nexus.plugins-market', 'bring-back', { name, reason });
    return jsonResponse({ error: reason }, 500);
  }
}

export function handlePluginsRemove(req: Request, name: string, opts: MetaApiOpts, root?: string): Response {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  if (!MARKET_NAME.test(name)) return jsonResponse({ error: 'bad_request' }, 400);
  try {
    const removed = removePlugin(name, root);
    debug.log('nexus.plugins-market', 'remove', { name, removed });
    return jsonResponse({ removed });
  } catch (error) {
    const reason = safeReason(error);
    debug.log('nexus.plugins-market', 'remove', { name, reason });
    return jsonResponse({ error: reason }, 500);
  }
}
