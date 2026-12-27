// RELEASE-OUTSIDE-UPDATE-CHECK — the terminal release check observes only public HTTPS objects.
// It deliberately has no upload credentials: the publication is judged from the outside after it is visible.
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, openSync, readFileSync, closeSync, unlinkSync, statSync, writeSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { valid } from 'semver';
import { verifiedFeedPointer, type FeedFetch, type FeedTrustedKeys } from '../../src/platform/desktop-update-verify.js';
import { parseElectronUpdaterFeed } from '../../src/platform/desktop-update-verify.js';
import { loadFeedPolicy } from './desktop-feed-publish.js';
import { verifyInstaller, type Verifier } from './desktop-win-feed-stage.js';
import type { FeedPolicy } from './desktop-feed-publish.js';
import { DecisionLedger } from '../../src/decisions/decision-ledger.js';
import { releaseLedgerRoot } from '../../src/instance/resolve.js';
import { finishNode, readGraphContext, type GraphContext } from './node-verdict.js';

const TEN_MINUTES = 10 * 60_000;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export interface OutsideUpdateCheckResult {
  outcome: 'ok' | 'fail';
  verdict: 'pass' | 'fail';
  version: string;
  checks: { latest: boolean; artifact: boolean; sha512: boolean; signature: boolean; cliVersion: boolean };
  ledgerPath: string;
  opCard?: string;
  summary: string;
}

export interface OutsideUpdateCheckDeps {
  fetchFeed?: FeedFetch;
  now?: () => Date;
  policy?: FeedPolicy;
  trustedKeys?: FeedTrustedKeys;
  verifier?: Verifier;
  ledgerRoot?: string;
  /** Test seam for the public CLI tarball's package version. Production uses the downloaded tarball. */
  readCliVersion?: (archive: string, version: string) => string;
}

function publicUrl(base: string, path: string): URL {
  const url = new URL(path, base);
  if (url.protocol !== 'https:') throw new Error('Outside release check requires HTTPS public URLs');
  return url;
}

async function getPublic(get: FeedFetch, url: URL, timeoutMs: number): Promise<Response> {
  const response = await get(url, { redirect: 'error', signal: AbortSignal.timeout(Math.max(1, timeoutMs)) });
  if (!response.ok) throw new Error(`${url.pathname} HTTP ${response.status}`);
  return response;
}

async function download(get: FeedFetch, url: URL, target: string, timeoutMs: number): Promise<string> {
  const response = await getPublic(get, url, timeoutMs);
  if (!response.body) throw new Error(`${url.pathname} empty response`);
  const hash = createHash('sha512');
  const writer = createWriteStream(target, { flags: 'wx', mode: 0o600 });
  try {
    const reader = response.body.getReader();
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (!part.value?.byteLength) throw new Error(`${url.pathname} empty chunk`);
      const chunk = Buffer.from(part.value);
      hash.update(chunk);
      if (!writer.write(chunk)) await onceDrain(writer);
    }
    await new Promise<void>((resolve, reject) => { writer.end(() => resolve()); writer.once('error', reject); });
    return hash.digest('base64');
  } catch (error) {
    writer.destroy();
    throw error;
  }
}

function onceDrain(writer: ReturnType<typeof createWriteStream>): Promise<void> {
  return new Promise((resolve, reject) => { writer.once('drain', resolve); writer.once('error', reject); });
}

function readTarPackageVersion(archive: string): string {
  const result = spawnSync('tar', ['-xOf', archive, 'package/package.json'], { encoding: 'utf8', timeout: 30_000, maxBuffer: 256 * 1024 });
  if (result.status !== 0) throw new Error(`CLI archive unreadable: ${result.stderr || 'tar failed'}`);
  const value = JSON.parse(result.stdout) as { version?: unknown };
  if (typeof value.version !== 'string' || !valid(value.version)) throw new Error('CLI archive has no valid package version');
  return value.version;
}

function appendLedgerOnce(path: string, row: Record<string, unknown>): void {
  mkdirSync(join(path, '..'), { recursive: true });
  const lock = `${path}.lock`;
  let fd = -1;
  const deadline = Date.now() + 10_000;
  for (;;) {
    try { fd = openSync(lock, 'wx', 0o600); writeSync(fd, `${process.pid}`); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const pid = Number(readFileSync(lock, 'utf8'));
        if (Date.now() - statSync(lock).mtimeMs > 30_000) { try { process.kill(pid, 0); } catch { unlinkSync(lock); continue; } }
      } catch (inner) { if ((inner as NodeJS.ErrnoException).code === 'ENOENT') continue; }
      if (Date.now() >= deadline) throw new Error('outside-update-check ledger lock timeout');
      // Give the current ledger writer time to release its lock before retrying.
      Bun.sleepSync(20);
    }
  }
  try {
    const existing = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean) : [];
    if (existing.some(line => { try { return (JSON.parse(line) as { version?: unknown }).version === row.version; } catch { return false; } })) return;
    const text = JSON.stringify(row) + '\n';
    const out = openSync(path, 'a', 0o600);
    try { if (writeSync(out, text) !== Buffer.byteLength(text)) throw new Error('short outside-update-check ledger write'); }
    finally { closeSync(out); }
  } finally { closeSync(fd); try { unlinkSync(lock); } catch { /* another cleanup already removed a stale lock */ } }
}

function raiseOpCard(root: string, version: string, detail: string, at: Date): string {
  const ledger = new DecisionLedger({ stateDir: root, now: () => at, resolveVersion: () => ({ released: version, dev: null, codename: null }) });
  const card = ledger.raiseOnce({
    title: `Public release verification failed for ${version}`,
    category: 'publish',
    scqa: { s: `Public release ${version} was published.`, c: detail, q: 'Can the release be repaired or republished?', a: 'Hold the release and repair the failed public check.' },
    options: [{ key: 'a', label: 'Repair and rerun', consequence: 'The public check is rerun.' }, { key: 'b', label: 'Hold', consequence: 'The release remains held.' }],
    recommendation: { option: 'a', why: 'A failed outside check must not be treated as success.' },
    raisedBy: { agent: 'release-outside-update-check', track: 'OP' },
    refs: [`release-outside-update-check:${version}`],
  }, `release-outside-update-check:${version}`);
  return card.id;
}

export async function checkOutsideUpdate(version: string, deps: OutsideUpdateCheckDeps = {}): Promise<OutsideUpdateCheckResult> {
  if (!VERSION_RE.test(version)) throw new Error(`invalid release version: ${version}`);
  const policy = deps.policy ?? loadFeedPolicy();
  const get = deps.fetchFeed ?? fetch;
  const now = deps.now ?? (() => new Date());
  const root = deps.ledgerRoot ?? releaseLedgerRoot();
  const ledgerPath = join(root, 'release', 'outside-update-check.jsonl');
  const checks = { latest: false, artifact: false, sha512: false, signature: false, cliVersion: false };
  let detail = '';
  let publishedAt = NaN;
  const scratch = join(root, 'release', `.outside-update-check-${version}-${process.pid}`);
  mkdirSync(scratch, { recursive: true });
  try {
    const pointerResponse = await getPublic(get, publicUrl(policy.public_feed_base, 'pointer.json'), policy.verify.request_timeout_ms);
    const pointer = verifiedFeedPointer(await pointerResponse.json(), deps.trustedKeys);
    publishedAt = Date.parse(pointer.published_at);
    if (!Number.isFinite(publishedAt) || now().getTime() - publishedAt > TEN_MINUTES || now().getTime() < publishedAt)
      throw new Error('publication was not checked within 10 minutes');
    const stable = pointer.channels?.stable;
    if (stable?.version !== version || stable.win32?.version !== version) throw new Error(`latest pointer does not name ${version}`);
    checks.latest = true;
    const manifestPath = policy.windows_stable_path + policy.windows_manifest;
    const manifestText = await (await getPublic(get, publicUrl(policy.public_feed_base, manifestPath), policy.verify.request_timeout_ms)).text();
    const feed = parseElectronUpdaterFeed(manifestText);
    if (!feed || feed.version !== version || !feed.path || !feed.sha512) throw new Error('latest.yml does not name the shipped version');
    const artifactPath = policy.windows_stable_path + encodeURIComponent(feed.path);
    const artifact = join(scratch, feed.path.replace(/[^A-Za-z0-9._-]/g, '_'));
    const digest = await download(get, publicUrl(policy.public_feed_base, artifactPath), artifact, policy.verify.timeout_ms);
    checks.artifact = true;
    if (digest !== feed.sha512) throw new Error('artifact SHA-512 mismatch');
    checks.sha512 = true;
    if (!stable.win32?.publisherName || !stable.win32.sha256) throw new Error('latest pointer has no public signature receipt');
    verifyInstaller(artifact, stable.win32.publisherName, stable.win32.sha256, policy, deps.verifier);
    checks.signature = true;
    const cliArchive = join(scratch, 'elanous.tgz');
    await download(get, publicUrl(policy.public_feed_base, `${policy.releases_prefix}${version}/elanous.tgz`), cliArchive, policy.verify.timeout_ms);
    const cliVersion = (deps.readCliVersion ?? readTarPackageVersion)(cliArchive, version);
    if (cliVersion !== version) throw new Error(`bundled CLI version ${cliVersion} does not match app version ${version}`);
    checks.cliVersion = true;
  } catch (error) { detail = error instanceof Error ? error.message : String(error); }
  finally { rmSync(scratch, { recursive: true, force: true }); }
  const at = now();
  if (!detail && (!Number.isFinite(publishedAt) || at.getTime() - publishedAt > TEN_MINUTES || at.getTime() < publishedAt))
    detail = 'publication was not checked within 10 minutes';
  const ok = !detail && Object.values(checks).every(Boolean);
  const opCard = ok ? undefined : raiseOpCard(root, version, detail || 'outside update check incomplete', at);
  appendLedgerOnce(ledgerPath, { version, checkedAt: at.toISOString(), outcome: ok ? 'OK' : 'FAIL', checks, ...(detail ? { error: detail } : {}), ...(opCard ? { opCard } : {}) });
  return { outcome: ok ? 'ok' : 'fail', verdict: ok ? 'pass' : 'fail', version, checks, ledgerPath, ...(opCard ? { opCard } : {}), summary: ok ? `Public release ${version} verified` : `Public release ${version} failed: ${detail}` };
}

export async function runOutsideUpdateCheck(context: GraphContext = readGraphContext(), deps: OutsideUpdateCheckDeps = {}) {
  const result = await checkOutsideUpdate(context.input.version, deps);
  return finishNode('release-outside-update-check', context.input.version, { ...result } as Record<string, unknown> & { outcome: 'ok' | 'fail'; verdict: 'pass' | 'fail'; summary: string });
}

if (import.meta.main) {
  try { process.exitCode = await runOutsideUpdateCheck(); }
  catch (error) { const context = (() => { try { return readGraphContext(); } catch { return undefined; } })(); process.exitCode = finishNode('release-outside-update-check', context?.input.version ?? '', { outcome: 'fail', verdict: 'fail', summary: error instanceof Error ? error.message : String(error) }); }
}
