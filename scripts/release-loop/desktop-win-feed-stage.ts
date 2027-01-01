import { createHash, createPrivateKey, createPublicKey, sign, verify, X509Certificate } from 'node:crypto';
import { accessSync, constants, statSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, win32 } from 'node:path';
import { valid } from 'semver';
import { parse, stringify } from 'yaml';
import { generateElectronUpdaterFeed } from '../../apps/desktop/src/win-sign-update.js';
import { desktopReleaseManifest, desktopReleasePolicy } from './desktop-build-node.js';
import { repairPolicy } from '../../apps/desktop/src/doctor-remedy.js';
import { installerNameRefusal } from '../../src/kit/win-ps/installer-name.js';
import { parseSecretEnvExports, runWinSignCommand, windowsSignPolicy, type WinSignCommandRunner, type DesktopWinSignResult } from './desktop-win-sign-node.js';
import { finishNode, readGraphContext, type GraphContext } from './node-verdict.js';
import type { FeedPolicy, PublishPlan } from './desktop-feed-publish.js';
import type { GraphRunOptions } from '../../src/graph-runner/runner-types.js';

export type WinReceipt = Pick<DesktopWinSignResult, 'outcome' | 'verdict' | 'signed' | 'version' | 'assetsDir' | 'assets' | 'commit' | 'verification'> & { readonly signing?: string };
type App = 'elanous' | 'atelier';

function atelierProduct(policy: FeedPolicy) {
  const path = new URL('../../graphs/policies/' + policy.atelier_signing.product_policy, import.meta.url);
  return parse(readFileSync(path, 'utf8')) as {
    app: { feed_key: string; artifact_base: string };
    packaging: { windows_artifact: string; output: string };
  };
}

function installerName(policy: FeedPolicy, app: App, version: string) {
  const name = app === 'elanous' ? `Elanous-${version}-windows-x64-setup.exe` : (() => {
    const product = atelierProduct(policy);
    return product.packaging.windows_artifact.replace('{base}', product.app.artifact_base)
      .replace('${version}', version).replace('${arch}', 'x64').replace('${ext}', 'exe');
  })();
  // WIN-INSTALLER-NAME-SELF-KILL: the feed never names an installer the product exe (NSIS taskkill /IM self-kill).
  const refusal = installerNameRefusal(name);
  if (refusal) throw new Error(`Windows feed installer name: ${refusal}`);
  return name;
}

export function windowsPolicy(policy: FeedPolicy, app: App): FeedPolicy {
  if (policy.scopedApp && policy.scopedApp !== app) throw new Error('Mismatched Windows feed');
  if (policy.scopedApp === app || app === 'elanous') return policy;
  if (app !== 'atelier') throw new Error('Unknown Windows product');
  const key = atelierProduct(policy).app.feed_key;
  const prefix = key + '/';
  if (!/^[\w-]+$/.test(key) || policy.atelier_paths.win32.replace('{key}', key) !== prefix + policy.windows_stable_path)
    throw new Error('Invalid Atelier feed path');
  return { ...policy, scopedApp: app, public_feed_base: new URL(prefix, policy.public_feed_base).href, feed_prefix: policy.feed_prefix + prefix };
}

function canonical(value: unknown): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return '{' + Object.keys(obj).sort().map(k => JSON.stringify(k) + ':' + canonical(obj[k])).join(',') + '}';
}

function credentialNames(policy: FeedPolicy, app: App) {
  const grant = policy.standing_approvals.find(g => g.scope === 'stable-forward-signed' &&
    g.platforms.includes('win32') && g.apps.includes(app));
  if (!grant?.id || grant.require.authenticode !== 'valid' || grant.require.timestamped !== true)
    throw new Error('No Windows signing grant');
  const source = /^desktop-release-assets\.windows_sign\.secret_names\.(\w+)$/.exec(grant.require.publisher_cn_from)?.[1];
  const release = desktopReleasePolicy() as ReturnType<typeof desktopReleasePolicy> & { windows_sign: { secret_names: string[] } };
  if (!source || !release.windows_sign.secret_names.includes(source)) throw new Error('Unknown publisher policy');
  return { source, kidName: release.feed_signing_kid_env, keyName: release.feed_signing_key_env, approvalId: grant.id };
}

/** The pointer key is not issued yet: the stage defers the feed and asks once for issuance. Never fatal to the release. */
export class FeedKeyMissing extends Error { constructor() { super('Desktop feed signing key is not issued'); } }
/** The vault key is not one the shipped client trusts: an update signed with it would be refused on every device. */
export class FeedKeyMismatch extends Error { constructor() { super('Desktop feed signing key kid is not trusted by the client'); } }

/** Only readWindowsFeedKey mints a FeedKey: a signer that passed the vault receipt check and the client-trust gate. */
const vaultChecked: unique symbol = Symbol('vault-checked feed key');
export interface FeedKey {
  readonly [vaultChecked]: true;
  readonly kid: string;
  readonly publicKey: string;
  /** Signs inside the vault via `eln secret desktop-update-key --sign`; the private key is never read here. */
  sign(bytes: Buffer): string;
}

type TrustedKeys = ReadonlyArray<{ kid: string; spki: string }>;

/** The vault receipt (public half) of the issued pointer key: `eln secret desktop-update-key --lookup` (never issues).
 *  With a trusted set, that set's slots are tried first (a rotated vault holds several keys). No trust decision here. */
function lookupFeedKey(run: WinSignCommandRunner, trusted: TrustedKeys | null) {
  const limits = windowsSignPolicy();
  const lookup = (id?: string) => run('eln', ['secret', 'desktop-update-key', '--lookup', ...(id ? ['--existing', id] : [])],
    undefined, limits.command_timeout_ms, undefined, limits.child_max_output_bytes);
  // A vault may hold several issued keys (rotation): pick the slot the client trusts, not the first one by name.
  let found: ReturnType<WinSignCommandRunner> | undefined;
  for (const k of trusted ?? []) {
    const r = lookup('desktop-update-signing-' + k.kid);
    if (r.status === 0) { found = r; break; }
    if (r.status !== 3) throw new Error('Windows feed key lookup failed');
  }
  found ??= lookup();
  if (found.status === 3) throw new FeedKeyMissing();
  if (found.status !== 0) throw new Error('Windows feed key lookup failed');
  const receipt = JSON.parse(found.stdout) as { secretId?: string; publicKey?: string; manifest?: { kid?: string }; verified?: boolean };
  const { secretId, publicKey } = receipt;
  const kid = receipt.manifest?.kid;
  if (receipt.verified !== true || !secretId || !publicKey || !kid || secretId !== 'desktop-update-signing-' + kid)
    throw new Error('Windows feed key receipt invalid');
  const spki = createPublicKey(publicKey).export({ type: 'spki', format: 'der' });
  if (createHash('sha256').update(spki).digest('hex') !== kid) throw new Error('Windows feed key receipt invalid');
  return { kid, publicKey, secretId, spki: spki.toString('base64') };
}

/** Publish-side re-verification only: kid and public key, no signer (a FeedKey is minted only behind the trust gate). */
export function readWindowsFeedPublicKey(run: WinSignCommandRunner = runWinSignCommand): { kid: string; publicKey: string } {
  const { kid, publicKey } = lookupFeedKey(run, null);
  return { kid, publicKey };
}

/** Windows stage pointer key: only `eln secret desktop-update-key`, and only a key the shipped client trusts (always
 *  checked — an empty or missing trusted set refuses). */
export function readWindowsFeedKey(run: WinSignCommandRunner = runWinSignCommand,
  trusted: TrustedKeys = repairPolicy().trustedKeys): FeedKey {
  if (!Array.isArray(trusted) || !trusted.length) throw new FeedKeyMismatch();
  const { kid, publicKey, secretId, spki } = lookupFeedKey(run, trusted);
  const limits = windowsSignPolicy();
  // Client trust: the shipped client pins kid and SPKI. A vault key outside that set must not sign a feed.
  if (!trusted.some(k => k.kid === kid && k.spki === spki)) throw new FeedKeyMismatch();
  return {
    [vaultChecked]: true, kid, publicKey,
    sign(bytes) {
      const out = run('eln', ['secret', 'desktop-update-key', '--existing', secretId, '--sign'], undefined,
        limits.command_timeout_ms, bytes.toString('utf8'), limits.child_max_output_bytes);
      if (out.status !== 0) throw new Error('Windows feed signing failed');
      const signed = JSON.parse(out.stdout) as { kid?: string; signature?: string };
      if (signed.kid !== kid || !signed.signature || !verify(null, bytes, publicKey, Buffer.from(signed.signature, 'base64')))
        throw new Error('Windows feed signature verification failed');
      return signed.signature;
    },
  };
}

/** `key` undefined → the pointer key comes from the vault receipt (public half only). `'env'` keeps the legacy private-key export for non-stage callers. */
export function readWindowsFeedSecrets(policy: FeedPolicy, run: WinSignCommandRunner = runWinSignCommand, app: App = 'elanous',
  key?: { kid: string; publicKey: string } | 'env') {
  const { source, kidName, keyName } = credentialNames(policy, app);
  if (key !== 'env') {
    // Publish only re-verifies the staged signature with the vault's public half; the client-trust gate is the stage's.
    const feedKey = key ?? readWindowsFeedPublicKey(run);
    const limits = windowsSignPolicy();
    const result = run('eln', ['secret', 'env', '--names', source], undefined,
      limits.command_timeout_ms, undefined, limits.child_max_output_bytes);
    if (result.status !== 0) throw new Error('Windows feed credential lookup failed');
    const values = parseSecretEnvExports(result.stdout, [source]);
    return { ...values, [kidName]: feedKey.kid, [keyName]: feedKey.publicKey };
  }
  const names = [source, kidName, keyName];
  const limits = windowsSignPolicy();
  const result = run('eln', ['secret', 'env', '--names', names.join(',')], undefined,
    limits.command_timeout_ms, undefined, limits.child_max_output_bytes);
  if (result.status !== 0) throw new Error('Windows feed credential lookup failed');
  // The signing parser reads one export per line. Fold only the PEM body before parsing.
  const flat = result.stdout.replace(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----(?:\r?\n)?/g,
    pem => pem.replace(/\r?\n/g, '\\n'));
  const values = parseSecretEnvExports(flat, names);
  values[keyName] = values[keyName]!.replace(/\\n/g, '\n');
  return values;
}

function credentials(policy: FeedPolicy, app: App, env: Record<string, string | undefined>) {
  const { source, kidName, keyName, approvalId } = credentialNames(policy, app);
  const publisher = env[source]?.trim();
  const kid = env[kidName]?.trim();
  const pem = env[keyName];
  if (!publisher || !kid || !pem) throw new Error('Missing publisher or feed signing credentials');
  const key = pem.includes('PRIVATE KEY') ? createPrivateKey(pem) : undefined;
  const publicKey = createPublicKey(pem);
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Expected Ed25519 feed key');
  return { publisher, key, publicKey, kid, approvalId };
}

function readableFile(path: string) {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.R_OK);
    return true;
  } catch { return false; }
}

export function systemCaBundle(system: string | string[], readable = readableFile, platform: NodeJS.Platform = process.platform) {
  if (platform === 'win32') throw new Error('No system CA bundle on Windows: staging runs on the release host');
  const candidates = Array.isArray(system) ? system : [system];
  const bundle = candidates.find(readable);
  if (!bundle) throw new Error(`No system CA bundle found. Checked ${candidates.join(', ')}`);
  return bundle;
}

export interface Verifier { platform?: NodeJS.Platform; caBundle?: string; run?: WinSignCommandRunner }

export function verifyInstaller(file: string, publisher: string, sha256: string, policy: FeedPolicy, verifier: Verifier = {}) {
  const tools = policy.windows_authenticode;
  const limits = windowsSignPolicy();
  const run = (command: string, args: string[], input?: string) => {
    const result = (verifier.run ?? runWinSignCommand)(command, args, undefined, limits.command_timeout_ms,
      input, limits.child_max_output_bytes);
    if (result.status !== 0) throw new Error('Installer verification unavailable or failed');
    return result.stdout.trim();
  };
  if ((verifier.platform ?? process.platform) === 'win32') {
    // Pass values as data on stdin, never as PowerShell source or command arguments.
    const systemRoot = process.env.SystemRoot;
    if (!systemRoot || !win32.isAbsolute(systemRoot)) throw new Error('Missing Windows system directory');
    const stdout = run(win32.join(systemRoot, tools.powershell), ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; [Console]::InputEncoding=[Text.Encoding]::UTF8; $p=[Console]::In.ReadToEnd() | ConvertFrom-Json; . $p.script -Installer $p.file -Publisher $p.publisher; if ($signature.SignerCertificate.Subject -notmatch '(^|, )CN=') { throw 'Missing publisher CN' }"],
      JSON.stringify({ file, publisher, script: join(import.meta.dir, '../..', tools.verify_script) }));
    const proof = JSON.parse(stdout);
    if (proof.signature !== 'valid' || proof.timestamped !== true || proof.sha256?.toLowerCase() !== sha256)
      throw new Error('Invalid Authenticode proof');
  } else {
    const trust = tools.trust_bundle;
    const root = new X509Certificate(trust.root_pem);
    if (root.fingerprint256 !== trust.sha256) throw new Error('Root certificate fingerprint mismatch');
    const dir = mkdtempSync(join(tmpdir(), 'win-feed-ca-'));
    let stdout: string;
    try {
      const bundle = join(dir, 'bundle.pem');
      // Serialize only the pinned certificate, never extra PEM blocks from the policy.
      writeFileSync(bundle, readFileSync(verifier.caBundle ?? systemCaBundle(trust.system), 'utf8') + '\n' + root.toString() + '\n');
      stdout = run(tools.osslsigncode, ['verify', '-in', file, '-CAfile', bundle, '-TSA-CAfile', bundle]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // Only the primary certificate block owns the publisher. TSA and chain listings repeat Signer #0.
    const blocks = stdout.split(/^Signer's certificate:[ \t]*\r?\n/m);
    const signer = blocks[1]?.split(/\r?\n(?=\S)/, 1)[0] ?? '';
    const subjects = [...signer.matchAll(/^[ \t]*Subject:[ \t]*([^\r\n]+)/gm)];
    const subject = subjects[0]?.[1]?.trim() ?? '';
    const fields = subject.split(subject.startsWith('/') ? '/' : /(?<!\\),/);
    const names = fields.filter(field => field.startsWith('CN='));
    if (blocks.length !== 2 || !/^(?:[ \t]*-+[ \t]*\r?\n)?[ \t]*Signer #0:[ \t]*\r?\n[ \t]*Subject:/.test(signer) ||
        signer.match(/^[ \t]*Signer #/gm)?.length !== 1 || subjects.length !== 1 || stdout.match(/^Signature Index:/gm)?.length !== 1 ||
        names.length !== 1 || names[0]!.slice(3).replace(/\\,/g, ',') !== publisher ||
        !/^Timestamp Server Signature verification: ok\r?$/m.test(stdout) ||
        !/^Signature verification: ok\r?$/m.test(stdout) || !/^Number of verified signatures: 1\r?$/m.test(stdout) ||
        !/^Succeeded$/m.test(stdout)) throw new Error('Invalid installer signature, publisher or timestamp');
  }
  if (createHash('sha256').update(readFileSync(file)).digest('hex') !== sha256)
    throw new Error('Signed installer SHA-256 mismatch');
}

type InstallerLocation = Pick<WinReceipt, 'version' | 'commit' | 'assetsDir' | 'assets'>;

/** Signs with a FeedKey that already passed the vault receipt check and the client-trust gate. Tests and the release
 *  graph pass that key in; a direct caller of the public entry cannot, because stageWindowsFeed never forwards one. */
export function stageWindowsFeedWithKey(receipt: WinReceipt, policy: FeedPolicy, app: App, env: Record<string, string | undefined>,
  signer: FeedKey, live?: PublishPlan['pointer'], now = new Date(), verifier: Verifier = {}) {
  return stageInstaller(receipt, policy, app, env, live, now, verifier, receipt, signer);
}

/** Public stage entry. No signer, runner, or trust list is accepted: the pointer is signed only by readWindowsFeedKey
 *  against the shipped client's trusted keys (repairPolicy). A caller that passes any of those is refused. */
export function stageWindowsFeed(receipt: WinReceipt, policy: FeedPolicy, app: App, env: Record<string, string | undefined>,
  signer?: FeedKey, live?: PublishPlan['pointer'], now = new Date(), verifier: Verifier = {},
  vault?: { run?: WinSignCommandRunner; trusted?: TrustedKeys }) {
  if (signer || vault) throw new Error('Feed signing uses the shipped client trust policy');
  const key = readWindowsFeedKey(runWinSignCommand, repairPolicy().trustedKeys);
  return stageInstaller(receipt, policy, app, env, live, now, verifier, receipt, key);
}

function stageInstaller(receipt: InstallerLocation, policy: FeedPolicy, app: App, env: Record<string, string | undefined>,
  live: PublishPlan['pointer'] | undefined, now: Date, verifier: Verifier, rail: WinReceipt | undefined, signer: FeedKey) {
  policy = windowsPolicy(policy, app);
  const { publisher, kid } = credentials(policy, app, env);
  if (signer?.[vaultChecked] !== true) throw new Error('Feed signing needs the vault key');
  if (signer.kid !== kid) throw new FeedKeyMismatch();
  const evidence = rail?.verification;
  const { version, assetsDir } = receipt;
  const installers = receipt.assets.filter(a => a.name.endsWith('.exe'));
  const asset = installers[0];
  if (rail && 'signing' in rail && rail.signing !== undefined && (typeof rail.signing !== 'string' || !/(?:^|\/)windows-signed$/.test(rail.signing.trim()))) {
    throw new Error('Invalid Windows signing receipt: unsigned builder path');
  }
  if ((rail && (rail.outcome !== 'ok' || rail.verdict !== 'pass' || rail.signed !== true ||
      evidence?.signature !== 'valid' || evidence.timestamped !== true || evidence.publisherCn !== publisher || asset?.sha256 !== evidence.sha256)) ||
      !isAbsolute(assetsDir) || installers.length !== 1 || !asset || !valid(version) ||
      asset.name.toLowerCase() !== installerName(policy, app, version).toLowerCase() ||
      !/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error('Invalid Windows signing receipt');
  const file = join(assetsDir, asset.name);
  if (!lstatSync(file).isFile() || createHash('sha256').update(readFileSync(file)).digest('hex') !== asset.sha256)
    throw new Error('Signed installer SHA-256 mismatch');
  const stagedDir = mkdtempSync(join(assetsDir, '../win-feed-'));
  const folder = join(stagedDir, policy.windows_stable_path);
  mkdirSync(folder, { recursive: true });
  const artifactPath = join(folder, asset.name);
  try {
    copyFileSync(file, artifactPath);
    verifyInstaller(artifactPath, publisher, asset.sha256, policy, verifier);
  } catch (error) {
    rmSync(stagedDir, { recursive: true, force: true });
    throw error;
  }
  const published_at = now.toISOString();
  const { feed } = generateElectronUpdaterFeed({ version, artifactPath, releaseDate: published_at });
  writeFileSync(join(folder, policy.windows_manifest), stringify({ ...feed, publisherName: publisher }));
  // Bind the signing rail evidence to the feed key. Untrusted staging JSON alone never grants approval.
  const win32 = { version, signature: 'valid', timestamped: true, sha256: asset.sha256, publisherName: publisher, app, url: new URL(policy.windows_stable_path + asset.name, policy.public_feed_base).href };
  const channels = windowsChannels(live, win32);
  const unsigned = { v: 1, channels, published_at, kid };
  const bytes = Buffer.from(canonical(unsigned));
  const signature = signer.sign(bytes);
  writeFileSync(join(stagedDir, 'pointer.json'), JSON.stringify({ ...unsigned, signature }));
  return stagedDir;
}

type FeedPointer = PublishPlan['pointer'];

/** Rebuild the only channel change covered by the Windows grant against the latest live pointer. */
export function windowsChannels(live: FeedPointer | undefined,
  win32: NonNullable<FeedPointer['channels'][string]['win32']> & { version: string }) {
  const prior = live?.channels.stable;
  const stable = { ...prior, version: prior?.version ?? win32.version, win32 };
  for (const platform of ['darwin', 'linux'] as const) {
    const entry = prior?.[platform];
    if (entry && !entry.version) stable[platform] = { ...entry, version: stable.version };
  }
  return { ...live?.channels, stable };
}

export function validateWindowsFeed(pointer: PublishPlan['pointer'], policy: FeedPolicy, app: App,
  env: Record<string, string | undefined>, file: string, yml: string) {
  policy = windowsPolicy(policy, app);
  const { publicKey, kid, publisher, approvalId } = credentials(policy, app, env);
  const { signature, ...unsigned } = pointer;
  const stable = pointer.channels.stable!;
  const evidence = stable.win32;
  if (!signature || kid !== pointer.kid || !verify(null, Buffer.from(canonical(unsigned)), publicKey, Buffer.from(signature, 'base64')) ||
      evidence?.app !== app || evidence.signature !== 'valid' || evidence.timestamped !== true ||
      evidence.publisherName !== publisher || evidence.sha256 !== createHash('sha256').update(readFileSync(file)).digest('hex'))
    throw new Error('Invalid signed Windows feed evidence');
  const { feed } = generateElectronUpdaterFeed({ version: evidence.version ?? stable.version, artifactPath: file, releaseDate: pointer.published_at });
  if (evidence.url !== new URL(policy.windows_stable_path + feed.path, policy.public_feed_base).href ||
      yml !== stringify({ ...feed, publisherName: publisher })) throw new Error('Windows manifest differs from signed installer');
  return approvalId;
}

function atelierEventPath(policy: FeedPolicy, out: string) {
  return join(out, atelierProduct(policy).packaging.output, policy.atelier_signing.verified_event);
}

function signingReceipt(context: GraphContext, policy: FeedPolicy, app: App, out: string): WinReceipt | InstallerLocation {
  const receipt = context.outputs[policy.windows_receipts[app]];
  if (receipt) return receipt as unknown as WinReceipt;
  // Only locate the artifact and bind its digest to the release. JSON cannot attest signature validity.
  const path = atelierEventPath(policy, out);
  if (app === 'atelier' && existsSync(path)) {
    const assetsDir = dirname(path);
    const raw = readFileSync(path, 'utf8');
    const event = JSON.parse(raw);
    const { version, commit } = event;
    if (event.event !== 'windows.installer.verified') throw new Error('Invalid Atelier signing event');
    const name = win32.basename(event.installer);
    const sha256 = event.sha256.toLowerCase();
    return { version, commit, assetsDir, assets: [{ name, sha256 }] };
  }
  // A single-product run can also supply the common signing node's normalized receipt.
  return context.outputs[policy.windows_receipts.elanous] as unknown as WinReceipt;
}

export async function runWindowsFeedNode(context: GraphContext, deps: {
  verifier?: Verifier;
  log?: (line: string) => void;
  run?: WinSignCommandRunner;
  /** The client's pinned signer set (default: the shipped repair policy). Scenes pass their synthetic one. */
  trustedKeys?: ReadonlyArray<{ kid: string; spki: string }>;
  fetchFeed?: (url: URL, init?: RequestInit) => Promise<Response>;
  finish?: typeof finishNode;
  /** Deps for the child publish graph (graphs/release/desktop-feed-publish.yaml · always the real runGraph and its route node).
   *  Scenes pass only the run root and the cmd-node port (runBash) that binds the cloud edge (gcloud · CDN · secret store) to memory. */
  publishGraphDeps?: Pick<NonNullable<GraphRunOptions['deps']>, 'root' | 'runBash'>;
} = {}) {
  const finish = deps.finish ?? finishNode;
  const node = context.nodeId ?? '';
  try {
    if (node !== 'desktop-win-feed-stage' && node !== 'desktop-feed-publish') throw new Error('Wrong release node');
    const manifest = desktopReleaseManifest(context, desktopReleasePolicy());
    const requested = context.input.app;
    if (requested !== undefined && requested !== 'elanous' && requested !== 'atelier') throw new Error('Unknown Windows product');
    if (node === 'desktop-feed-publish') {
      const stage = context.outputs['desktop-win-feed-stage'];
      if (stage?.outcome !== 'ok' || stage.version !== manifest.version || stage.commit !== manifest.sourceCommit ||
          !Array.isArray(stage.feeds) || !stage.feeds.length) throw new Error('Missing Windows staging receipt');
      const { runGraph } = await import('../../src/graph-runner/runner.js');
      const runs: Array<{ app: App; feedRunId: string; feedStatus: string }> = [];
      for (const { app, stagedDir } of stage.feeds) {
        if ((app !== 'elanous' && app !== 'atelier') || (requested && app !== requested) ||
            typeof stagedDir !== 'string' || !isAbsolute(stagedDir)) throw new Error('Invalid staged feed');
        const child = await runGraph(join(import.meta.dir, '../../graphs/release/desktop-feed-publish.yaml'), {
          input: { stagedDir, app, commit: manifest.sourceCommit }, quiet: true, ...(deps.publishGraphDeps ? { deps: deps.publishGraphDeps } : {}),
        });
        runs.push({ app, feedRunId: child.runId, feedStatus: child.status });
      }
      const ok = !stage.warning && runs.every(run => run.feedStatus === 'done');
      return finish(node, manifest.version, {
        outcome: ok ? 'ok' : 'partial', verdict: ok ? 'pass' : 'flaky', warning: !ok,
        ...runs[0], runs, summary: ok ? 'Windows feed published' : 'Check Windows feed run for failure or pending approval',
      });
    }
    const { loadFeedPolicy, readLivePointer } = await import('./desktop-feed-publish.js');
    const policy = loadFeedPolicy();
    const out = dirname(manifest.distDir);
    const apps: App[] = [requested ?? 'elanous'];
    const notes: string[] = [];
    if (!requested) {
      if (context.outputs[policy.windows_receipts.atelier] || existsSync(atelierEventPath(policy, out))) {
        apps.push('atelier');
      } else {
        const note = 'atelier skipped: no receipt';
        notes.push(note);
        (deps.log ?? console.warn)(note);
      }
    }
    const feeds = [];
    const refused: App[] = [];
    const deferred: Array<{ app: App; reason: 'feed-key-missing' }> = [];
    const decisions: Array<{ app?: App; action: string; raised: boolean }> = [];
    let feedKey: FeedKey | undefined;
    try {
      feedKey = readWindowsFeedKey(deps.run, deps.trustedKeys);
    } catch (error) {
      if (error instanceof FeedKeyMissing) {
        // Only the feed waits. One deduplicated issuance request; nothing is issued here.
        deferred.push(...apps.map(app => ({ app, reason: 'feed-key-missing' as const })));
        let raised = false;
        try {
          const limits = windowsSignPolicy();
          const result = (deps.run ?? runWinSignCommand)('eln', ['decisions', 'raise',
            '--title', '서명 키 없음 · 발급 문 = 👑 결정 카드', '--category', 'publish',
            '--s', `발행 커밋 ${manifest.sourceCommit}`, '--c', 'Windows 피드 포인터를 서명할 키가 금고에 없습니다.',
            '--pending-question', '근거: eln secret desktop-update-key 에 발급된 키 없음\n무엇이 바뀌나: 키 발급 후 다음 발행부터 Windows 피드를 서명합니다.\n기본값 시 결과: Windows 피드 게시만 보류합니다.',
            '--option', 'a=발급:사람이 키를 발급합니다.', '--option', 'b=보류:Windows 피드를 계속 보류합니다.', '--recommend', 'a',
            '--why', '키 없이는 피드를 서명할 수 없습니다. 에이전트는 키를 발급하지 않습니다.', '--no-xcheck', '키 부재 자동 인계',
            '--agent', 'desktop-win-feed-stage', '--once-ref', 'windows-feed-key-issuance', '--json'],
            undefined, limits.command_timeout_ms, undefined, limits.child_max_output_bytes);
          raised = result.status === 0 && Boolean(JSON.parse(result.stdout).id);
        } catch { /* Keep the deferral and surface the failed handoff. */ }
        decisions.push({ action: 'issue-key', raised });
      } else {
        // Wrong or unreadable key: refuse every Windows feed. No signing, no decision can waive it.
        refused.push(...apps);
      }
    }
    for (const app of feedKey ? apps : []) {
      try {
        const secrets = readWindowsFeedSecrets(policy, deps.run, app, feedKey!);
        const receipt = signingReceipt(context, policy, app, out);
        if (receipt.version !== manifest.version || receipt.commit !== manifest.sourceCommit) throw new Error('Wrong signed release');
        const live = await readLivePointer(windowsPolicy(policy, app), deps.fetchFeed ?? fetch);
        const stagedDir = 'outcome' in receipt
          ? stageInstaller(receipt, policy, app, secrets, live?.pointer, new Date(), deps.verifier ?? {}, receipt, feedKey!)
          : stageInstaller(receipt, policy, app, secrets, live?.pointer, new Date(), deps.verifier ?? {}, undefined, feedKey!);
        feeds.push({ app, stagedDir });
      } catch {
        refused.push(app);
        // A decision can request a fresh run, never waive the file checks.
        let raised = false;
        try {
          const limits = windowsSignPolicy();
          const result = (deps.run ?? runWinSignCommand)('eln', ['decisions', 'raise',
            '--title', `Windows 피드 게시 보류 · ${app} ${manifest.version}`, '--category', 'publish',
            '--s', `발행 커밋 ${manifest.sourceCommit}`, '--c', '설치본 서명 또는 스테이징 근거를 확인하지 못했습니다.',
            '--pending-question', '근거: 서명 검증 또는 스테이징 실패\n무엇이 바뀌나: 원인 수리 후 새 검증을 요청합니다.\n기본값 시 결과: 기존 피드를 유지합니다.',
            '--option', 'a=재검증:서명과 도구를 점검하고 새로 스테이징합니다.',
            '--option', 'b=보류:기존 피드를 유지합니다.', '--recommend', 'b',
            '--why', '상시 승인에는 설치본 서명 재검증이 필요합니다.', '--no-xcheck', '검증 실패 자동 인계',
            '--agent', 'desktop-win-feed-stage', '--once-ref', `windows-feed:${app}:${manifest.sourceCommit}`, '--json'],
            undefined, limits.command_timeout_ms, undefined, limits.child_max_output_bytes);
          raised = result.status === 0 && Boolean(JSON.parse(result.stdout).id);
        } catch { /* Keep the refusal and surface the failed handoff. */ }
        decisions.push({ app, action: 'reverify', raised });
      }
    }
    return finish(node, manifest.version, {
      outcome: feeds.length ? 'ok' : 'partial', verdict: refused.length || deferred.length ? 'flaky' : 'pass',
      version: manifest.version, commit: manifest.sourceCommit, ...feeds[0], feeds, refused, deferred, warning: Boolean(refused.length || deferred.length),
      decisions, notes,
      summary: [refused.length ? 'Check refused Windows signing receipts and feed credentials' : deferred.length ? 'Windows feed deferred: desktop feed signing key not issued' : 'Windows feed staged',
        ...notes].join(' · '),
    });
  } catch {
    return finish(node, context.input.version, { outcome: 'partial', verdict: 'flaky', warning: true,
      summary: 'Windows feed incomplete. Check signed release identity, publisher and feed credentials.' });
  }
}

if (import.meta.main) process.exitCode = await runWindowsFeedNode(readGraphContext());
