import { createHash } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { gt, lt, prerelease, valid } from 'semver';
import { readWindowsFeedSecrets, validateWindowsFeed, verifyInstaller, windowsChannels, windowsPolicy, type Verifier } from './desktop-win-feed-stage.js';
import { parse } from 'yaml';
import { gitAt, type GitRun } from '../../src/git-fs/smart-run.js';
import { commitMayNotLeave } from '../../src/kit/customer-name-guard/commit.js';
import { customerNamesPath } from '../public-export.js';
import { bucketRun } from './bucket-run.js';
import { finishNode, runCommand, type CommandRunner } from './node-verdict.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../../src/kit/resource-facts/defaults.js';
import { userConfigPath } from '../../src/user-config/path.js';
import { checkoutNotes, parseNotesIndex, planUserNotes, type LiveNotes } from './desktop-user-notes.js';

export interface FeedPolicy {
  mac: { path: string; manifest: string; first_stable: string };
  promised_platforms: string[];
  /** Platform → the release step that publishes it (the resume target when its feed check is RED). */
  resume_steps: Record<string, string>;
  notes: { publish_index_path: string; publish_version_path: string; publish_staged_dir: string; publish_index_limit: number };
  windows_authenticode: {
    osslsigncode: string; powershell: string; verify_script: string;
    trust_bundle: { system: string | string[]; root_pem: string; sha256: string };
  };
  windows_stable_path: string;
  scopedApp?: 'atelier';
  windows_manifest: string;
  windows_first_stable: string;
  windows_receipts: Record<'elanous' | 'atelier', string>;
  atelier_signing: { product_policy: string; verified_event: string };
  atelier_paths: { win32: string };
  standing_approvals: Array<{ id: string; scope: string; apps: string[]; platforms: string[];
    require: { authenticode: string; timestamped: boolean; publisher_cn_from: string } }>;
  bucket: string;
  feed_prefix: string;
  public_feed_base: string;
  releases_prefix: string;
  /** Names (never values) of the upload principal: config ledger paths and per-run env overrides. */
  upload_identity?: {
    service_account_config: string; account_config: string;
    service_account_env: string; account_env: string;
    /** The operating account: the file that names it (under the seat state folder) and the two names in that file. */
    automation?: { file: string; account_key: string; folder_key: string };
    rights?: { api: string; needed: string[] };
  };
  cache_control: { metadata: string; artifact: string };
  keep_versions: number;
  rollout_percent: number;
  verify: { request_timeout_ms: number; timeout_ms: number; retry_interval_ms: number };
}

interface Pointer {
  v: 1;
  channels: Record<string, {
    version: string;
    darwin?: { version?: string };
    linux?: { version?: string };
    win32?: {
      version?: string;
      signature: string; timestamped: boolean; sha256: string; publisherName?: string; app: string; url: string;
    };
  }>;
  published_at: string;
  kid?: string;
  signature?: string;
}

export interface Upload {
  file: string;
  object: string;
  cacheControl: string;
  immutable?: boolean;
  notes?: true;
  generation?: string;
}

interface Manifest {
  path: string;
  version: string;
  zip: string;
  sha512?: string;
  fullInstaller?: boolean;
}

interface ExpectedFeed {
  pointer: Pointer;
  manifests: Manifest[];
}

type LivePointer = { pointer: Pointer; generation?: string };

export interface PublishPlan extends ExpectedFeed {
  uploads: Upload[];
  notesErrors?: string[];
  rollback: boolean;
  stable: boolean;
  approvalId?: string;
}

class FeedFailure extends Error {
  constructor(readonly reason: string, detail: string) {
    super(`${reason}: ${detail}`);
  }
}

export function loadFeedPolicy(): FeedPolicy {
  return parse(readFileSync(new URL('../../graphs/policies/desktop-update-feed.yaml', import.meta.url), 'utf8')) as FeedPolicy;
}

/** Rehearsal / dry-run feed policy: writes only under `rehearsal/` prefixes so nothing is reachable from customer update addresses. */
export function dryRunFeedPolicy(policy: FeedPolicy): FeedPolicy {
  const origin = new URL(policy.public_feed_base).origin;
  const dryPrefix = 'rehearsal/';
  const feedPrefix = policy.feed_prefix.startsWith(dryPrefix) ? policy.feed_prefix : `${dryPrefix}${policy.feed_prefix}`;
  const releasesPrefix = policy.releases_prefix.startsWith(dryPrefix) ? policy.releases_prefix : `${dryPrefix}${policy.releases_prefix}`;
  return {
    ...policy,
    feed_prefix: feedPrefix,
    releases_prefix: releasesPrefix,
    public_feed_base: new URL(feedPrefix, origin).href,
  };
}

function parsePointer(raw: string): Pointer {
  const pointer = JSON.parse(raw) as Pointer;
  if (pointer?.v !== 1 || !pointer.channels || !Object.keys(pointer.channels).length ||
    typeof pointer.published_at !== 'string' || !Number.isFinite(Date.parse(pointer.published_at)) ||
    Object.entries(pointer.channels).some(([channel, entry]) =>
      !['dev', 'stable'].includes(channel) || typeof entry?.version !== 'string' || !valid(entry.version))) {
    throw new FeedFailure('invalid-pointer', 'Expected a versioned dev or stable pointer');
  }
  return pointer;
}

function signed(pointer: Pointer): boolean {
  return typeof pointer.signature === 'string' && Boolean(pointer.signature.trim()) &&
    typeof pointer.kid === 'string' && Boolean(pointer.kid.trim());
}

function manifest(raw: string, path: string): Manifest {
  const value = parse(raw) as { version?: unknown; path?: unknown; sha512?: unknown } | null;
  if (typeof value?.version !== 'string' || !valid(value.version) || typeof value.path !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._+ -]*\.(?:zip|exe)$/.test(value.path) ||
    (value.sha512 !== undefined && (typeof value.sha512 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(value.sha512)))) {
    throw new FeedFailure('invalid-manifest', path);
  }
  return { path, version: value.version, zip: value.path, ...(value.sha512 === undefined ? {} : { sha512: value.sha512 as string }) };
}

function requireFile(path: string, reason: string): void {
  if (!existsSync(path) || !lstatSync(path).isFile()) throw new FeedFailure(reason, path);
}

export function planFeedPublish(stagedDir: string, policy: FeedPolicy, live?: LivePointer,
  env: Record<string, string | undefined> = {}, app: 'elanous' | 'atelier' = 'elanous',
  liveNotes: LiveNotes = { versions: [], generation: '0' }, repoNotes = checkoutNotes): PublishPlan {
  policy = windowsPolicy(policy, app);
  let approvalId: string | undefined;
  if (policy.rollout_percent !== 100) throw new FeedFailure('unsupported-rollout', 'P0 requires 100 percent');
  const pointerPath = resolve(stagedDir, 'pointer.json');
  requireFile(pointerPath, 'pointer-missing');
  const pointer = parsePointer(readFileSync(pointerPath, 'utf8'));
  if (new URL(policy.public_feed_base).protocol === 'https:' && !signed(pointer)) {
    throw new FeedFailure('unsigned-pointer', 'HTTPS feeds require a signature and key ID');
  }

  let rollback = false;
  for (const [channel, entry] of Object.entries(live?.pointer.channels ?? {})) {
    const staged = pointer.channels[channel];
    if (!staged) throw new FeedFailure('channel-removed', channel);
    if (lt(staged.version, entry.version) || (staged.win32 && lt(staged.win32.version ?? staged.version,
      entry.win32?.version ?? entry.version))) rollback = true;
  }
  if (rollback && !signed(pointer)) throw new FeedFailure('unsigned-rollback', 'A rollback requires a signed pointer');

  const artifacts: Upload[] = [];
  const metadata: Upload[] = [];
  const manifests: Manifest[] = [];
  const archivePaths = new Map<string, string>();
  const hasNewVersion = Object.entries(pointer.channels).some(
    ([name, staged]) => live?.pointer.channels[name]?.version !== staged.version ||
      live?.pointer.channels[name]?.win32?.version !== staged.win32?.version,
  );
  let stable = false;
  for (const [channel, entry] of Object.entries(pointer.channels)) {
    const channelDir = resolve(stagedDir, channel);
    let found = false;
    // A staging directory can contain manifests for earlier publishes to other channels.
    const unchanged = isDeepStrictEqual(entry, live?.pointer.channels[channel]);
    stable ||= channel === 'stable' && !unchanged;
    const targets = existsSync(channelDir) ? readdirSync(channelDir, { withFileTypes: true }) : [];
    for (const target of targets) {
      if (!target.isDirectory() || !/^(?:mac|win)-[a-z0-9]+$/.test(target.name)) continue;
      const manifestName = `${channel === 'stable' ? 'latest' : 'dev'}${target.name.startsWith('mac-') ? '-mac' : ''}.yml`;
      const folder = `${channel}/${target.name}/`;
      const path = folder + manifestName;
      const file = resolve(stagedDir, path);
      if (!existsSync(file)) continue;
      requireFile(file, 'invalid-manifest');
      const item = manifest(readFileSync(file, 'utf8'), path);
      const targetVersion = target.name.startsWith('win-') ? entry.win32?.version : entry.darwin?.version;
      if (item.version !== (targetVersion ?? entry.version)) throw new FeedFailure('version-mismatch', path);
      found = true;
      if (hasNewVersion && unchanged) continue;
      stable ||= channel === 'stable';
      manifests.push(item);
      if (folder === policy.windows_stable_path) {
        const installer = resolve(stagedDir, folder, item.zip);
        requireFile(installer, 'artifact-missing');
        if (entry.win32) {
          approvalId = validateWindowsFeed(pointer, policy, app, env, installer, readFileSync(file, 'utf8'));
          item.fullInstaller = true; // signing rail returns the signed NSIS installer only
        }
      }
      for (const name of item.fullInstaller ? [item.zip] : [item.zip, `${item.zip}.blockmap`]) {
        const source = resolve(stagedDir, folder, name);
        requireFile(source, name.endsWith('.blockmap') ? 'blockmap-missing' : 'artifact-missing');
        if (name === item.zip && item.sha512 && createHash('sha512').update(readFileSync(source)).digest('base64') !== item.sha512) {
          throw new FeedFailure('artifact-digest-mismatch', source);
        }
        const object = `${policy.releases_prefix}${item.version}/${name}`;
        const existing = archivePaths.get(object);
        if (existing) throw new FeedFailure('archive-name-collision', object);
        archivePaths.set(object, source);
        artifacts.push({ file: source, object, cacheControl: policy.cache_control.artifact, immutable: true });
        artifacts.push({ file: source, object: policy.feed_prefix + folder + name, cacheControl: policy.cache_control.artifact, immutable: true });
      }
      metadata.push({ file, object: policy.feed_prefix + path, cacheControl: policy.cache_control.metadata });
    }
    if (!found && !unchanged) {
      throw new FeedFailure('manifest-missing', channel);
    }
  }
  if (!manifests.length) throw new FeedFailure('manifest-missing', 'No staged channel manifests');

  const notices = resolve(stagedDir, 'notices.json');
  if (existsSync(notices)) {
    requireFile(notices, 'invalid-notices');
    metadata.push({ file: notices, object: policy.feed_prefix + 'notices.json', cacheControl: policy.cache_control.metadata });
  }
  if (manifests.length === 1 && manifests[0]?.path.startsWith('stable/win-') && !manifests[0].fullInstaller)
    throw new FeedFailure('unsigned-installer', 'Missing trusted Windows signing receipt');
  const prior = live?.pointer.channels.stable?.win32?.version ?? live?.pointer.channels.stable?.version;
  const win32 = pointer.channels.stable?.win32;
  const next = win32?.version;
  if (rollback || !next || prerelease(next) || lt(next, policy.windows_first_stable) || (prior && !gt(next, prior)) ||
      manifests.length !== 1 || existsSync(notices) ||
      !isDeepStrictEqual(pointer.channels, windowsChannels(live?.pointer, { ...win32, version: next }))) approvalId = undefined;
  const notes = planUserNotes(stagedDir, policy, new Set(manifests.map(m => m.version)), liveNotes, repoNotes);
  metadata.push(...notes.uploads);
  return { pointer, manifests, rollback, stable, ...(notes.errors.length ? { notesErrors: notes.errors } : {}), ...(approvalId ? { approvalId } : {}), uploads: [...artifacts, ...metadata, {
    file: pointerPath, object: policy.feed_prefix + 'pointer.json', cacheControl: policy.cache_control.metadata,
    generation: live ? live.generation : '0',
  }] };
}

type FetchFeed = (url: URL, init?: RequestInit) => Promise<Response>;

function get(policy: FeedPolicy, fetchFeed: FetchFeed, path: string, headers?: HeadersInit) {
  return fetchFeed(new URL(path, policy.public_feed_base), {
    headers, redirect: 'error', signal: AbortSignal.timeout(policy.verify.request_timeout_ms),
  });
}

function requireStatus(response: Response, status: number, path: string) {
  if (response.status === 404) throw new FeedFailure('feed-missing', path);
  if (response.status !== status) throw new FeedFailure('feed-status', `${path} returned HTTP ${response.status}, expected ${status}`);
}

export async function verifyLiveFeed(policy: FeedPolicy, expected: ExpectedFeed, fetchFeed: FetchFeed = fetch): Promise<void> {
  const response = await get(policy, fetchFeed, 'pointer.json');
  requireStatus(response, 200, 'pointer.json');
  if (!isDeepStrictEqual(parsePointer(await response.text()), expected.pointer)) {
    throw new FeedFailure('pointer-mismatch', 'CDN pointer differs from the staged pointer');
  }
  const etag = response.headers.get('etag');
  if (!etag) throw new FeedFailure('etag-missing', 'pointer.json');
  requireStatus(await get(policy, fetchFeed, 'pointer.json', { 'If-None-Match': etag }), 304, 'pointer.json');

  for (const item of expected.manifests) {
    const yml = await get(policy, fetchFeed, item.path);
    requireStatus(yml, 200, item.path);
    const actual = manifest(await yml.text(), item.path);
    if (actual.version !== item.version || actual.zip !== item.zip) throw new FeedFailure('version-mismatch', item.path);
    if (item.fullInstaller) {
      if (actual.sha512 !== item.sha512) throw new FeedFailure('artifact-digest-mismatch', item.path);
      const artifact = item.path.replace(/[^/]+$/, encodeURIComponent(item.zip));
      const installer = await get(policy, fetchFeed, artifact);
      await installer.body?.cancel();
      requireStatus(installer, 200, artifact);
      continue;
    }
    const blockmap = item.path.replace(/[^/]+$/, encodeURIComponent(item.zip) + '.blockmap');
    const response = await get(policy, fetchFeed, blockmap);
    await response.body?.cancel();
    requireStatus(response, 200, blockmap);
  }
}

const NOT_LOOKED_THROUGH = 'An approved rollback without its commit: not looked through for customer names';
/** Which commit an app was built from. `git` and `listPath`: this checkout and this install's list of customer names, unless a proof brings its own. */
export interface BuiltFrom { readonly commit?: string; readonly git?: GitRun; readonly listPath?: string;
  /** An approved plan that only takes versions back: it is needed most when something is wrong, so it goes on without a commit, and says so. */
  readonly takenBack?: boolean }

/** True when no part of the staged feed is newer than what is live, so nothing new goes out beside the version that is taken back. */
export function onlyTakesBack(staged: Pointer, live: Pointer | undefined): boolean {
  return Boolean(live) && Object.entries(staged.channels).every(([channel, entry]) => {
    const now = live!.channels[channel];
    if (!now) return false;
    return !gt(entry.version, now.version) && (['darwin', 'linux', 'win32'] as const).every(os => {
      const is = entry[os], was = now[os];
      return !is || isDeepStrictEqual(is, was) || lt(is.version ?? entry.version, was?.version ?? now.version);
    });
  });
}

/** The one door to the public store for every desktop app. The names are looked for before the first upload, so a refusal leaves the published feed as it was. */
export async function executeFeedPublish(plan: PublishPlan, upload: (object: Upload) => Promise<void>, from: BuiltFrom = {}): Promise<{ notLookedThrough: boolean }> {
  const named = commitMayNotLeave(from.git ?? gitAt(resolve(import.meta.dir, '../..')), from.commit, from.listPath ?? customerNamesPath());
  const notLookedThrough = Boolean(named && plan.rollback && from.takenBack && from.commit === undefined);
  if (named && !notLookedThrough) throw new FeedFailure('customer-names', `Nothing goes public: ${named}${from.commit === undefined ? '. Give the commit as «commit» in the input of the graph desktop-feed-publish, beside «stagedDir» and «app»' : ''}`);
  if (notLookedThrough) console.error(`⚠ ${NOT_LOOKED_THROUGH}`);
  let notesFailed = false;
  for (const object of plan.uploads) {
    if (notesFailed && object.notes) continue;
    try {
      await upload(object);
    } catch (error) {
      if (object.notes) {
        notesFailed = true;
        (plan.notesErrors ??= []).push('Notes upload failed: ' + object.object);
        continue;
      }
      if (error instanceof FeedFailure) throw error;
      throw new FeedFailure('upload-failed', `${object.object}: ${String(error)}`);
    }
  }
  return { notLookedThrough };
}

/** UNSIGNED-WINDOWS-NEVER-OUT: the last look at a Windows installer, on the file that is about to be uploaded: its own signature, the publisher and the
 *  digest that the signed pointer names. Not a receipt of an earlier step. A refusal ends the step before anything of this version is public. */
export function refuseUnsignedInstaller(object: Upload, plan: PublishPlan, policy: FeedPolicy, verifier: Verifier = {}): void {
  if (!/\.exe(?:\.|$)/i.test(object.file) && !/\.exe(?:\.|$)/i.test(object.object)) return;
  const win32 = plan.pointer.channels.stable?.win32;
  try {
    if (!/\.exe$/i.test(object.file) || !win32?.publisherName || !win32.sha256) throw new Error('no signed Windows entry names this file');
    verifyInstaller(object.file, win32.publisherName, win32.sha256, policy, verifier);
  } catch (error) {
    throw new FeedFailure('unsigned-installer', `${object.object}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** The principal every feed gcloud call runs as (DESKTOP-FEED-UPLOAD-SA). */
export interface UploadIdentity {
  /** The gcloud account that makes the call (`--account`). */
  account?: string;
  /** The service account the call impersonates (`--impersonate-service-account`). */
  serviceAccount?: string;
  /** Where each value came from, for the receipt. */
  source: { account: 'env' | 'automation' | 'config' | 'none'; serviceAccount: 'env' | 'config' | 'none' };
  /** Non-empty when the call falls back to the active gcloud account. */
  warnings: string[];
  /** Environment changes for every gcloud call (the operating account has a gcloud folder of its own). */
  env?: Record<string, string | undefined>;
}

const SERVICE_ACCOUNT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/;
const ACCOUNT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Reads one dotted path from the active elanous config (`eln config get <path>`). Absent or unreadable = undefined. */
export function readConfigPath(path: string, configPath: string = userConfigPath()): unknown {
  try {
    if (!existsSync(configPath)) return undefined;
    let value: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
    for (const key of path.split('.')) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  } catch {
    return undefined;
  }
}

/** The operating account and its gcloud folder, or why they are not here. Null = this policy or this shell knows none. */
function automationIdentity(policy: FeedPolicy, env: Record<string, string | undefined>): { account: string; folder: string } | { why: string } | null {
  const names = policy.upload_identity?.automation, home = env.HOME;
  if (!names || !home) return null;
  const file = join(env.ELANOUS_SEAT_STATE ?? join(home, ...DEFAULT_SEAT_STATE_SEGMENTS), names.file);
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { return { why: `${names.file} cannot be read` }; }
  const value = (key: string) => text.split('\n').find(line => line.startsWith(`${key}=`))?.slice(key.length + 1).replace(/\s+#.*$/, '').trim();
  const account = value(names.account_key), dir = value(names.folder_key);
  if (!account || !SERVICE_ACCOUNT.test(account) || !dir) return { why: `${names.file} names no operating account` };
  const folder = join(home, dir);
  return existsSync(join(folder, 'credentials.db')) ? { account, folder } : { why: `the gcloud folder ~/${dir} is not here` };
}

/** One gcloud folder and nothing left of another identity in the shell. */
const onlyFolder = (folder: string): Record<string, string | undefined> => ({ CLOUDSDK_CONFIG: folder, CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
  CLOUDSDK_CORE_ACCOUNT: undefined, CLOUDSDK_ACTIVE_CONFIG_NAME: undefined, CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT: undefined,
  CLOUDSDK_AUTH_ACCESS_TOKEN_FILE: undefined, CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE: undefined });

/**
 * Resolves the upload principal. The policy names where the values live (config ledger path ⊕ env override);
 * the values themselves are operational. A missing value keeps the active gcloud account and reports a warning.
 */
export function resolveUploadIdentity(policy: FeedPolicy, env: Record<string, string | undefined> = process.env,
  readConfig: (path: string) => unknown = readConfigPath): UploadIdentity {
  const names = policy.upload_identity;
  if (!names) {
    return { source: { account: 'none', serviceAccount: 'none' },
      warnings: ['upload_identity is missing from the feed policy; gcloud uses its active account'] };
  }
  const pick = (envName: string, configName: string) => {
    const fromEnv = env[envName]?.trim();
    if (fromEnv) return { value: fromEnv, source: 'env' as const };
    const fromConfig = readConfig(configName);
    if (typeof fromConfig === 'string' && fromConfig.trim()) return { value: fromConfig.trim(), source: 'config' as const };
    return { value: undefined, source: 'none' as const };
  };
  const serviceAccount = pick(names.service_account_env, names.service_account_config);
  const automation = env[names.account_env]?.trim() ? null : automationIdentity(policy, env);
  const operating = automation && 'account' in automation ? automation : null;
  const account = operating ? { value: operating.account, source: 'automation' as const } : pick(names.account_env, names.account_config);
  if (serviceAccount.value && !SERVICE_ACCOUNT.test(serviceAccount.value)) {
    throw new FeedFailure('invalid-upload-identity', `${names.service_account_config} is not a service account email`);
  }
  if (account.value && !ACCOUNT.test(account.value)) {
    throw new FeedFailure('invalid-upload-identity', `${names.account_config} is not an account email`);
  }
  const warnings: string[] = [];
  if (automation && 'why' in automation) {
    warnings.push(`Not the operating account: ${automation.why}. The upload goes by ${account.value ? `the account in ${names.account_config}` : 'the account gcloud has active, which may be a person'}`);
  }
  if (!serviceAccount.value) {
    warnings.push(`No upload service account (${names.service_account_config}); gcloud uses its active account`);
  }
  if (!account.value) {
    warnings.push(`No caller account (${names.account_config}); gcloud uses its active account`);
  }
  return { account: account.value, serviceAccount: serviceAccount.value,
    source: { account: account.source, serviceAccount: serviceAccount.source }, warnings,
    ...(operating ? { env: onlyFolder(operating.folder) } : {}) };
}

export function gcloudIdentityArgs(identity: UploadIdentity): string[] {
  return [
    ...(identity.account ? [`--account=${identity.account}`] : []),
    ...(identity.serviceAccount ? [`--impersonate-service-account=${identity.serviceAccount}`] : []),
  ];
}

/**
 * «May I write?», asked of the bucket by the very road an upload takes. Nothing is written and no token leaves this process.
 * `missing` = rights the bucket says this identity lacks. A bucket that cannot be reached says nothing: `unsure`.
 */
export async function missingRights(policy: FeedPolicy, identity: UploadIdentity, run: CommandRunner = runCommand,
  ask: FetchFeed = fetch): Promise<{ missing: string[]; unsure?: string }> {
  const rights = policy.upload_identity?.rights;
  if (!rights) return { missing: [], unsure: 'the feed policy names no rights to ask for' };
  const token = run('gcloud', ['auth', 'print-access-token', ...gcloudIdentityArgs(identity)], undefined, policy.verify.timeout_ms, identity.env);
  if (token.status !== 0 || !token.stdout.trim()) {
    throw new FeedFailure('upload-identity-refused', token.stderr.trim().split('\n')[0]?.slice(0, 200) || `gcloud exited with status ${token.status}`);
  }
  try {
    const url = `${rights.api}${policy.bucket.replace(/^gs:\/\//, '').replace(/\/$/, '')}/iam/testPermissions?${rights.needed.map(r => `permissions=${r}`).join('&')}`;
    const response = await ask(new URL(url), { headers: { Authorization: `Bearer ${token.stdout.trim()}` }, signal: AbortSignal.timeout(policy.verify.request_timeout_ms) });
    if (response.status !== 200) return { missing: [], unsure: `the bucket answered HTTP ${response.status}` };
    const held = ((await response.json()) as { permissions?: string[] }).permissions ?? [];
    return { missing: rights.needed.filter(right => !held.includes(right)) };
  } catch (error) {
    return { missing: [], unsure: error instanceof Error ? error.message : String(error) };
  }
}

/** Stops before long work when the bucket will refuse its result. */
export async function requireRights(policy: FeedPolicy, identity: UploadIdentity, run?: CommandRunner, ask?: FetchFeed,
  write: (line: string) => void = line => process.stderr.write(line)): Promise<void> {
  const { missing, unsure } = await missingRights(policy, identity, run, ask);
  if (missing.length) throw new FeedFailure('upload-not-allowed', `the bucket does not allow this identity ${missing.join(' and ')}`);
  if (unsure) write(`[desktop-feed] warning: rights not known (${unsure}); going on\n`);
}

/** Writes fallback warnings where operators read them: stderr of the node run. */
export function reportUploadIdentity(identity: UploadIdentity, write: (line: string) => void = line => process.stderr.write(line)): void {
  for (const warning of identity.warnings) write(`[desktop-feed] warning: ${warning}\n`);
}

export async function gcloudUpload(policy: FeedPolicy, object: Upload, run: CommandRunner = runCommand,
  identity: UploadIdentity = resolveUploadIdentity(policy)): Promise<void> {
  const destination = `${policy.bucket}/${object.object}`;
  const generation = object.immutable ? '0' : object.generation;
  const principal = gcloudIdentityArgs(identity);
  const result = run('gcloud', ['storage', 'cp', ...principal, '--cache-control', object.cacheControl,
    ...(generation === undefined ? [] : [`--if-generation-match=${generation}`]),
    object.file, destination], undefined, undefined, identity.env);
  if (result.status === 0) return;

  // An interrupted run may already have written an immutable object. Accept a
  // retry only after checking its bytes and cache policy against the staged file.
  if (object.immutable) {
    const existing = run('gcloud', ['storage', 'objects', 'describe', ...principal, destination, '--format=json'], undefined, undefined, identity.env);
    if (existing.status === 0) {
      const metadata = JSON.parse(existing.stdout) as { md5_hash?: string; cache_control?: string };
      const hash = createHash('md5');
      for await (const chunk of createReadStream(object.file)) hash.update(chunk);
      if (metadata.md5_hash === hash.digest('base64') && metadata.cache_control === object.cacheControl) return;
      throw new FeedFailure('immutable-object-conflict', object.object);
    }
  }
  throw new Error(result.stderr.trim() || `gcloud exited with status ${result.status}`);
}

export async function readLivePointer(policy: FeedPolicy, fetchFeed: FetchFeed): Promise<LivePointer | undefined> {
  const response = await get(policy, fetchFeed, 'pointer.json', { 'Cache-Control': 'no-cache' });
  if (response.status === 404) return undefined;
  requireStatus(response, 200, 'pointer.json');
  const generation = response.headers.get('x-goog-generation') ?? '';
  if (!/^\d+$/.test(generation)) throw new FeedFailure('generation-missing', 'The CDN pointer has no GCS generation');
  return { pointer: parsePointer(await response.text()), generation };
}

export async function readLiveNotesIndex(stagedDir: string, policy: FeedPolicy, fetchFeed: FetchFeed, repoNotes = checkoutNotes): Promise<LiveNotes> {
  if (!existsSync(join(stagedDir, policy.notes.publish_staged_dir)) && !existsSync(repoNotes)) return { versions: [], generation: '0' };
  try {
    const response = await get(policy, fetchFeed, policy.notes.publish_index_path, { 'Cache-Control': 'no-cache' });
    if (response.status === 404) return { versions: [], generation: '0' };
    if (response.status === 200) return parseNotesIndex(await response.json(), response.headers.get('x-goog-generation'));
  } catch { /* Keep existing history intact when the CDN is unavailable. */ }
  return { error: 'Cannot read live notes index' };
}

async function planFingerprint(plan: PublishPlan, policy: FeedPolicy, live?: LivePointer, identity?: UploadIdentity): Promise<string> {
  const principal = identity ? gcloudIdentityArgs(identity) : [];
  const fingerprint = createHash('sha256').update(JSON.stringify({ plan, policy, live, principal }));
  for (const file of new Set(plan.uploads.map(upload => upload.file))) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    fingerprint.update(hash.digest());
  }
  return fingerprint.digest('hex');
}

export async function verifyUntilVisible(policy: FeedPolicy, plan: ExpectedFeed, fetchFeed: FetchFeed): Promise<void> {
  const deadline = Date.now() + policy.verify.timeout_ms;
  const timeout = AbortSignal.timeout(policy.verify.timeout_ms);
  let lastFailure: unknown;
  for (;;) {
    try {
      await verifyLiveFeed(policy, plan, (url, init) => fetchFeed(url, {
        ...init, signal: init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout,
      }));
      return;
    } catch (error) {
      const remaining = deadline - Date.now();
      if (timeout.aborted || remaining <= 0) throw lastFailure ?? error;
      lastFailure = error;
      await Bun.sleep(Math.min(policy.verify.retry_interval_ms, remaining));
      if (Date.now() >= deadline) throw error;
    }
  }
}

function identityReceipt(identity: UploadIdentity) {
  return { uploadAccount: identity.account ?? null, uploadServiceAccount: identity.serviceAccount ?? null,
    uploadIdentitySource: identity.source, uploadArgs: gcloudIdentityArgs(identity), identityWarnings: identity.warnings };
}

interface Context {
  graphId: string;
  nodeId: string;
  input: { stagedDir?: unknown; app?: unknown; commit?: unknown; dryRun?: unknown };
  outputs: Record<string, Record<string, unknown>>;
}

export async function runDesktopFeedGraphNode({
  env = process.env, fetchFeed = fetch, run = runCommand, finish = finishNode, runSecret, feedPolicy = loadFeedPolicy, verifier, from,
}: { env?: NodeJS.ProcessEnv; runSecret?: Parameters<typeof readWindowsFeedSecrets>[1]; fetchFeed?: FetchFeed; run?: CommandRunner; finish?: typeof finishNode;
  /** The feed policy reader (default graphs/policies/desktop-update-feed.yaml) — scenes narrow the standing approvals. */
  feedPolicy?: () => FeedPolicy;
  /** The signature check right before an upload (default: the real tool). */
  verifier?: Verifier;
  /** Where the release commit and the list of customer names are read (default: this checkout, this install). */
  from?: Omit<BuiltFrom, 'commit'> } = {}): Promise<number> {
  let node = '';
  let identity: UploadIdentity | undefined;
  try {
    const location = env.ELANOUS_GRAPH_CONTEXT;
    if (!location) throw new Error('Graph context is required');
    const context = JSON.parse(readFileSync(location, 'utf8')) as Context;
    node = context.nodeId;
    if (context.graphId !== 'desktop-feed-publish') throw new Error('Desktop feed graph context is required');
    if (node === 'autopsy') {
      const failed = [context.outputs['verify-cdn'], context.outputs.upload, context.outputs.plan].find(output => output?.failureClass);
      const failureClass = failed?.failureClass ?? 'approval-or-runner-failure';
      return finish(node, '', { outcome: 'ok', verdict: 'pass', failureClass, summary: String(failed?.summary ?? failureClass) });
    }

    const app = context.input?.app ?? 'elanous';
    if (app !== 'atelier' && app !== 'elanous') throw new FeedFailure('invalid-input', 'Unknown desktop product');
    const dryRun = context.input?.dryRun === true || env.ELANOUS_RELEASE_DRY_RUN === '1';
    const basePolicy = dryRun ? dryRunFeedPolicy(feedPolicy()) : feedPolicy();
    const policy = windowsPolicy(basePolicy, app);
    if (node === 'verify-cdn') {
      const expected = context.outputs.upload?.expected as ExpectedFeed | undefined;
      if (!expected) throw new FeedFailure('upload-receipt-missing', 'CDN verification requires an upload receipt');
      await verifyUntilVisible(policy, expected, fetchFeed);
      return finish(node, '', { outcome: 'ok', verdict: 'pass', summary: 'Desktop feed verified through the CDN' });
    }

    const stagedDir = context.input?.stagedDir;
    if (typeof stagedDir !== 'string' || !isAbsolute(stagedDir)) {
      throw new FeedFailure('invalid-input', 'stagedDir must be an absolute path');
    }
    identity = resolveUploadIdentity(policy, env);
    reportUploadIdentity(identity);
    const live = await readLivePointer(policy, fetchFeed);
    const secrets = existsSync(resolve(stagedDir, policy.windows_stable_path, policy.windows_manifest))
      ? readWindowsFeedSecrets(policy, runSecret, app) : undefined;
    const plan = planFeedPublish(stagedDir, policy, live, secrets, app, await readLiveNotesIndex(stagedDir, policy, fetchFeed));
    if (plan.manifests.some(m => m.path.includes('/win-') && !m.fullInstaller))
      throw new FeedFailure('unsigned-installer', 'Missing trusted Windows signing receipt');
    // A transient index error between approval and upload must only disable notes.
    const { notesErrors, uploads, ...base } = plan;
    const fingerprint = await planFingerprint({ ...base, uploads: uploads.filter(u => !u.notes) }, policy, live, identity);
    const notes = uploads.filter(u => u.notes);
    let notesFingerprint: string | undefined;
    if (notes.length) {
      try {
        notesFingerprint = await planFingerprint({ ...base, uploads: notes }, policy);
      } catch {
        (plan.notesErrors ??= []).push('Cannot fingerprint staged notes');
      }
    }
    if (node === 'plan') {
      return finish(node, '', { outcome: 'ok', verdict: 'pass', eligible: true,
        rollback: plan.rollback, stable: plan.stable, standing: Boolean(plan.approvalId), approvalId: plan.approvalId, fingerprint, channels: plan.pointer.channels,
        ...(notesFingerprint ? { notesFingerprint } : {}), ...(plan.notesErrors ? { notesErrors: plan.notesErrors } : {}),
        ...identityReceipt(identity),
        summary: 'Desktop feed upload plan validated' + (identity.warnings.length ? ` · warning: ${identity.warnings.join(' · ')}` : '') });
    }
    if (node !== 'upload') throw new Error(`Unexpected desktop feed node: ${node}`);
    if (context.outputs.plan?.fingerprint !== fingerprint) {
      throw new FeedFailure('plan-changed', 'Staging, policy, or live pointer changed. Start a fresh run.');
    }
    const choice = plan.rollback || (plan.stable && !plan.approvalId) ? 'rollback-approval' : 'publish';
    if (context.outputs.route?.choice !== choice ||
      (choice === 'rollback-approval' && context.outputs['desktop-feed-approval']?.outcome !== 'approved')) {
      throw new FeedFailure('approval-required', 'The upload requires the matching route and approval');
    }
    if (notes.length && (!notesFingerprint || notesFingerprint !== context.outputs.plan?.notesFingerprint)) {
      plan.uploads = uploads.filter(u => !u.notes);
      (plan.notesErrors ??= []).push('Notes changed since approval');
    }
    const principal = identity;
    const coordination = run !== runCommand ? undefined : await (async () => {
      const { createScopeCoordination, gcsLeaseStore, retentionConfig } = await import('./release-retention.js');
      return createScopeCoordination(gcsLeaseStore(policy.bucket, retentionConfig().receiptsPrefix,
        bucketRun({ args: gcloudIdentityArgs(principal), env: principal.env })));
    })();
    const lease = coordination ? await coordination.acquire('feed', 'publish', new Date()) : undefined;
    const { notLookedThrough } = await executeFeedPublish(plan, async upload => {
      refuseUnsignedInstaller(upload, plan, policy, verifier);
      await gcloudUpload(policy, upload, run, principal);
    }, { ...from, ...(context.input.commit === undefined ? {} : { commit: String(context.input.commit) }),
      takenBack: choice === 'rollback-approval' && onlyTakesBack(plan.pointer, live?.pointer) }).finally(async () => {
      if (coordination && lease) await coordination.release('feed', lease).catch(() => {});
    });
    const expected = { pointer: plan.pointer, manifests: plan.manifests };
    return finish(node, '', { outcome: 'ok', verdict: 'pass', expected, approvalId: plan.approvalId,
      ...(plan.notesErrors ? { notesErrors: plan.notesErrors } : {}), ...(notLookedThrough ? { customerNames: 'not looked through' } : {}), summary: ['Desktop feed pointer uploaded', ...(notLookedThrough ? [NOT_LOOKED_THROUGH] : []), ...(plan.notesErrors?.length ? [`Update text: ${plan.notesErrors.join('; ')}`] : [])].join(' · ') });
  } catch (error) {
    const failureClass = error instanceof FeedFailure ? error.reason : 'feed-operation-error';
    return finish(node, '', { outcome: 'fail', verdict: 'fail', failureClass, ...(identity ? identityReceipt(identity) : {}),
      summary: error instanceof Error ? error.message : String(error) });
  }
}

if (import.meta.main) {
  if (process.argv.includes('--may-write')) {
    const policy = loadFeedPolicy(), identity = resolveUploadIdentity(policy);
    const answer = await missingRights(policy, identity);
    console.log(JSON.stringify({ bucket: policy.bucket, identity: identity.source, warnings: identity.warnings, asked: policy.upload_identity?.rights?.needed, ...answer }));
    process.exitCode = answer.missing.length || answer.unsure ? 1 : 0;
  } else process.exitCode = await runDesktopFeedGraphNode();
}
